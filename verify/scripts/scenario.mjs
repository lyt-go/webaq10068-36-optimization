// 端到端业务场景核验（生产 gzip 预览 + 关闭 Chromium 缓存 + 持久化浏览器档案）：
//  主场景：已确认 Cookie 策略 P1 被表单 F1 与重定向 R1 共用；
//          F1 先确认（原回执留存 P1），R1 保持待确认；
//          撤回 P1 → 关闭重开 → 凭原策略办理被拒 → 登记确认替代 P2；
//          F1 在同一原事项续办出新房回执（P2），R1 取得替代依据追踪回执（P2）；
//          重开查回全部记录；重复提交/重开幂等（有效回执仅一份）；
//  控制组：未撤回策略 P3 + 控制表单/重定向走原有办理路径正常；
//  第二轮：再做一次完整撤回-重开-续办（P4→P5，F2/R2）并核对两模块结果。
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '../..')
const FRONTEND = path.join(ROOT, 'frontend')
const REPORT_DIR = path.resolve(here, '../reports')
const PROFILE_DIR = path.resolve(here, '../runtime/profile-scenario')
const CHROME = '/opt/s11-playwright-browsers/chromium-1194/chrome-linux/chrome'
const PORT = Number(process.env.SCENARIO_PORT || 4181)
const BASE = `http://127.0.0.1:${PORT}`

fs.mkdirSync(REPORT_DIR, { recursive: true })
fs.rmSync(PROFILE_DIR, { recursive: true, force: true })

const checks = []
function check(name, cond, detail = '') {
  const ok = Boolean(cond)
  checks.push({ name, ok, detail: detail === '' ? '' : String(detail).slice(0, 800) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).slice(0, 220)}` : ''}`)
}

const consoleErrors = []
const pageErrors = []

// ---------- 启动 gzip 生产预览（自带服务，独立端口） ----------
const serverLog = path.join(REPORT_DIR, 'server-scenario-js-bytes.jsonl')
fs.writeFileSync(serverLog, '')
const server = spawn(process.execPath, [path.join(here, 'gzip-preview.mjs'), path.join(FRONTEND, 'dist'), String(PORT), serverLog], {
  stdio: ['ignore', 'pipe', 'pipe'],
})
server.stdout.on('data', (d) => process.stdout.write(`[preview] ${d}`))
server.stderr.on('data', (d) => console.error(`[preview-err] ${d}`))

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${BASE}/cookie`)
      if (res.ok) return
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('gzip preview server did not start')
}

// ---------- 浏览器（持久档案，模拟关闭页面/浏览器后再开） ----------
let context = null
let page = null

async function launchBrowser() {
  context = await chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath: CHROME,
    headless: true,
    viewport: { width: 1440, height: 1000 },
    args: ['--no-sandbox', '--disable-http-cache', '--disable-dev-shm-usage', '--disable-gpu'],
  })
  page = context.pages()[0] ?? await context.newPage()
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => pageErrors.push(String(err)))
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
}

async function reopenBrowser() {
  await context.close().catch(() => {})
  await launchBrowser()
}

async function gotoModule(key) {
  await page.goto(`${BASE}/${key}`, { waitUntil: 'networkidle', timeout: 60000 })
  await page.waitForSelector('tbody tr[data-testid^="row-"]', { timeout: 20000 })
}

async function rowIdByText(moduleKey, text) {
  await gotoModule(moduleKey)
  const locator = page.locator('tr[data-testid^="row-"]').filter({ hasText: text }).first()
  await locator.waitFor({ timeout: 15000 })
  const testid = await locator.getAttribute('data-testid')
  return Number(String(testid).replace('row-', ''))
}

async function rowStatus(id) {
  const pill = page.locator(`[data-testid="row-${id}"] .status-pill`).first()
  await pill.waitFor({ timeout: 10000 })
  return (await pill.textContent()).trim()
}

async function fillCreate(fields) {
  for (const [field, value] of Object.entries(fields)) {
    await page.fill(`[data-testid="create-${field}"]`, value)
  }
}

async function createRecord(moduleKey, fields, basisCode) {
  await gotoModule(moduleKey)
  await page.click('[data-testid="open-create"]')
  await page.waitForSelector('[data-testid="create-modal"]')
  await fillCreate(fields)
  if (basisCode) {
    const option = page.locator(`[data-testid="create-basis-option-${basisCode}"]`)
    await option.waitFor({ state: 'attached', timeout: 10000 })
    await page.selectOption('[data-testid="create-basis-select"]', basisCode)
  }
  await page.click('[data-testid="submit-create"]')
  await page.waitForSelector('[data-testid="create-modal"]', { state: 'detached', timeout: 15000 })
  const codeValue = fields['稿件标识'] ?? fields['表单编号'] ?? fields['起始URL'] ?? ''
  return rowIdByText(moduleKey, codeValue)
}

async function clickRowAction(moduleKey, id, action) {
  const btn = page.locator(`[data-testid="action-${id}-${action}"]`)
  await btn.waitFor({ timeout: 10000 })
  await btn.click()
}

async function noticeText() {
  const el = page.locator('[data-testid="action-notice"]').first()
  if (await el.count()) return (await el.textContent()).trim()
  return ''
}

async function pageErrorText() {
  const el = page.locator('[data-testid="page-error"]').first()
  if (await el.count() && await el.isVisible()) return (await el.textContent()).trim()
  return ''
}

async function waitForNoticeMatch(re, timeout = 15000) {
  const deadline = Date.now() + timeout
  let text = ''
  while (Date.now() < deadline) {
    text = await noticeText().catch(() => '')
    if (re.test(text)) return text
    await new Promise((r) => setTimeout(r, 100))
  }
  return text
}

async function waitForPageErrorMatch(re, timeout = 15000) {
  const deadline = Date.now() + timeout
  let text = ''
  while (Date.now() < deadline) {
    text = await pageErrorText().catch(() => '')
    if (re.test(text)) return text
    await new Promise((r) => setTimeout(r, 100))
  }
  return text
}

async function openRecords(moduleKey, id) {
  await page.locator(`[data-testid="records-${moduleKey}-${id}"]`).click()
  await page.waitForSelector('[data-testid="records-modal"]')
}

async function closeModal(testid) {
  const close = page.locator(`[data-testid="${testid}"] [data-testid^="records-close"], [data-testid="${testid}"] [data-testid="continue-cancel"]`).first()
  if (await close.count()) await close.click()
  await page.waitForSelector(`[data-testid="${testid}"]`, { state: 'detached', timeout: 10000 }).catch(() => {})
}

async function receiptCardsInRecords() {
  const modal = page.locator('[data-testid="records-modal"]')
  await modal.waitFor()
  const cards = modal.locator('.receipt-card')
  const count = await cards.count()
  const ids = []
  for (let i = 0; i < count; i += 1) {
    ids.push(await cards.nth(i).getAttribute('data-testid'))
  }
  return { count, ids }
}

async function openContinueDialog(moduleKey, id) {
  await page.locator(`[data-testid="continue-${moduleKey}-${id}"]`).click()
  await page.waitForSelector('[data-testid="continue-modal"]')
}

async function submitContinueWith(code, { expectSuccess = true } = {}) {
  if (code) {
    await page.locator(`[data-testid="continue-basis-option-${code}"]`).waitFor({ state: 'attached', timeout: 15000 })
    await page.selectOption('[data-testid="continue-basis-select"]', code)
  }
  await page.click('[data-testid="continue-submit"]')
  const msg = page.locator('[data-testid="continue-message"]')
  await msg.waitFor({ timeout: 15000 })
  const text = (await msg.textContent()).trim()
  const success = page.locator('[data-testid="continue-success"]')
  let successText = ''
  if (await success.count() && await success.isVisible()) successText = (await success.textContent()).trim()
  if (expectSuccess) {
    await success.waitFor({ state: 'visible', timeout: 15000 })
  }
  return { message: text, successText, okClass: await msg.getAttribute('class') }
}

async function storageSnapshot() {
  return page.evaluate(() => {
    const entries = JSON.parse(localStorage.getItem('script-guard-desk:entries') || '{}')
    const cont = JSON.parse(localStorage.getItem('script-guard-desk:policy-continuations') || '{}')
    return {
      cookie: (entries.cookie ?? []).map((r) => ({ id: r.id, code: r['稿件标识'], status: r.status })),
      form: (entries.form ?? []).map((r) => ({ id: r.id, code: r['表单编号'], status: r.status })),
      redirect: (entries.redirect ?? []).map((r) => ({ id: r.id, code: r['起始URL'], status: r.status })),
      bindings: cont.bindings ?? {},
      receipts: cont.receipts ?? {},
    }
  })
}

const receiptNoFromTestid = (testid) => String(testid || '').replace(/^receipt-/, '')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// =====================================================================
async function main() {
  await waitForServer()
  await launchBrowser()

  // 用一次侧边栏点击验证自研 history 路由的导航
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
  await page.waitForSelector('.nav-item')
  await page.click('a.nav-item[href="/cookie"]')
  await page.waitForSelector('section.page[data-module="cookie"]')
  check('侧边栏导航可进入 Cookie 策略页（history 路由）', page.url().includes('/cookie'), page.url())
  await page.screenshot({ path: path.join(REPORT_DIR, 'scenario-00-cookie-initial.png') })

  // ---------------- 主场景：P1 / F1 / R1 ----------------
  const P1 = 'COOK-2001'
  const P2 = 'COOK-2002'
  const P9 = 'COOK-2009' // 未确认的替代候选（用于验证“还要新的确认”）
  const F1_CODE = 'FORM-2001'
  const R1_URL = 'https://chain-2001.example/start'

  const p1Id = await createRecord('cookie', {
    '站点范围': 'domain-level',
    '跨站行为': 'lax',
    '安全标记': 'HttpOnly; Secure; SameSite=None; None',
    '稿件标识': P1,
    '经手编辑': '演示登记员甲',
    '登记日期': '2026-12-09',
    '备注': '撤回续办主场景原始依据',
  })
  await clickRowAction('cookie', p1Id, '确认策略')
  await page.waitForFunction((id) => {
    const pill = document.querySelector(`[data-testid="row-${id}"] .status-pill`)
    return pill && pill.textContent.trim() === '已确认'
  }, p1Id)
  check('原始 Cookie 策略 P1 已登记并确认', await rowStatus(p1Id) === '已确认', `id=${p1Id}`)

  const f1Id = await createRecord('form', {
    '表单编号': F1_CODE,
    '提交目标': 'https://forms.example.com/submit-2001',
    '字段加密': 'AES-256-GCM',
    '稿件标识': 'FORM-DOC-2001',
    '经手编辑': '演示登记员甲',
    '登记日期': '2026-12-09',
    '备注': '主场景表单事项，共用 P1',
  }, P1)
  check('表单事项 F1 已登记并关联原依据 P1', f1Id > 0, `f1Id=${f1Id}`)

  const r1Id = await createRecord('redirect', {
    '起始URL': R1_URL,
    '跳转次数': '2',
    '最终目标': 'https://chain-2001.example/final',
    '稿件标识': 'REDI-2001',
    '经手编辑': '演示登记员甲',
    '登记日期': '2026-12-09',
    '备注': '主场景重定向事项，共用 P1',
  }, P1)
  check('重定向事项 R1 已登记并关联原依据 P1', r1Id > 0, `r1Id=${r1Id}`)

  // F1 先执行确认提交 → 原次回执（采用 P1）
  await gotoModule('form')
  await clickRowAction('form', f1Id, '确认提交')
  const f1OriginalNotice = await waitForNoticeMatch(/原次确认回执/)
  check('F1 执行确认提交成功并提示原次回执', /原次确认回执/.test(f1OriginalNotice), f1OriginalNotice)
  await page.waitForFunction((id) => {
    const pill = document.querySelector(`[data-testid="row-${id}"] .status-pill`)
    return pill && pill.textContent.trim() === '已确认'
  }, f1Id)
  check('F1 状态为已确认（原次确认保留）', await rowStatus(f1Id) === '已确认')

  await openRecords('form', f1Id)
  let cards = await receiptCardsInRecords()
  check('F1 办理记录中恰有 1 笔原次确认回执', cards.count === 1, JSON.stringify(cards.ids))
  const f1OrigNo = receiptNoFromTestid(cards.ids[0])
  const f1OrigBasis = (await page.locator('[data-testid="records-original-receipt-basis"]').textContent()).trim()
  check('F1 原次回执记录了当时采用的策略 P1', f1OrigBasis === P1, `${f1OrigNo} basis=${f1OrigBasis}`)
  await page.screenshot({ path: path.join(REPORT_DIR, 'scenario-01-form-original-receipt.png') })
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })

  // R1 提交确认 → 待确认（不执行追踪跳转）
  await gotoModule('redirect')
  await clickRowAction('redirect', r1Id, '提交确认')
  await page.waitForFunction((id) => {
    const pill = document.querySelector(`[data-testid="row-${id}"] .status-pill`)
    return pill && pill.textContent.trim() === '待确认'
  }, r1Id)
  check('R1 保持待确认（尚未追踪）', await rowStatus(r1Id) === '待确认')

  // ---------------- 撤回 P1 ----------------
  await gotoModule('cookie')
  await clickRowAction('cookie', p1Id, '撤回记录')
  await page.waitForFunction((id) => {
    const pill = document.querySelector(`[data-testid="row-${id}"] .status-pill`)
    return pill && pill.textContent.trim() === '已撤回'
  }, p1Id)
  check('Cookie 策略 P1 已撤回', await rowStatus(p1Id) === '已撤回')
  // Cookie 页关联事项列应能看到两个使用事项
  await page.waitForSelector(`[data-testid="usage-chip-form-${f1Id}"]`, { timeout: 15000 })
  await page.waitForSelector(`[data-testid="usage-chip-redirect-${r1Id}"]`, { timeout: 15000 })
  const usageForm = (await page.locator(`[data-testid="usage-chip-form-${f1Id}"]`).textContent()).trim()
  const usageRedir = (await page.locator(`[data-testid="usage-chip-redirect-${r1Id}"]`).textContent()).trim()
  check('Cookie 页显示 P1 被 F1/R1 两个事项引用', /表单提交#/.test(usageForm) && /重定向链#/.test(usageRedir), `${usageForm} | ${usageRedir}`)
  await page.screenshot({ path: path.join(REPORT_DIR, 'scenario-02-cookie-withdrawn-usage.png') })

  // ---------------- 关闭页面/浏览器后再开（第一次重开） ----------------
  await reopenBrowser()
  check('重开后浏览器与缓存禁用会话就绪', true)

  // 从表单查回原次确认与 P1 撤回状态
  await gotoModule('form')
  check('重开后 F1 仍是已确认（此前确认不变）', await rowStatus(f1Id) === '已确认')
  const basisCell = (await page.locator(`[data-testid="basis-${f1Id}"]`).textContent()).trim()
  check('重开后 F1 原依据归属仍为 P1 且显示已撤回', basisCell.includes(P1) && basisCell.includes('已撤回'), basisCell)
  const origChip = page.locator(`[data-testid="receipt-chip-${f1OrigNo}"]`)
  check('重开后 F1 表格仍能查回原次回执芯片（含 P1）', await origChip.count() === 1 && (await origChip.textContent()).includes(P1))

  // 重复点击通用「确认提交」：幂等保留原回执，不新增
  await clickRowAction('form', f1Id, '确认提交')
  await sleep(300)
  const reconfirmNotice = await noticeText()
  check('已确认表单再次执行确认提交：原回执保留且不重复开单', /原次确认回执/.test(reconfirmNotice) && reconfirmNotice.includes(f1OrigNo), reconfirmNotice)
  await openRecords('form', f1Id)
  cards = await receiptCardsInRecords()
  check('重复确认后 F1 回执仍只有原次 1 笔', cards.count === 1, JSON.stringify(cards.ids))
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })

  // 从原表单进入续办入口，先凭原策略 P1 办理 → 必须被拒
  await openContinueDialog('form', f1Id)
  const oldAttempt = await submitContinueWith(P1, { expectSuccess: false })
  check('表单凭已撤回原策略 P1 续办被拒绝且无新回执', /已撤回/.test(oldAttempt.message) && !oldAttempt.successText, oldAttempt.message)
  check('拒绝提示明确要求登记并确认替代策略', /替代策略|确认/.test(oldAttempt.message), oldAttempt.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })

  // 重定向链：通用追踪按钮在 P1 撤回后必须被拦截（修复核心缺陷）
  await gotoModule('redirect')
  check('重开后 R1 仍是待确认原待办', await rowStatus(r1Id) === '待确认')
  await clickRowAction('redirect', r1Id, '追踪跳转')
  const rBlockError = await waitForPageErrorMatch(new RegExp(P1))
  check('撤回后重定向链直接追踪被拦截（不再把待办改成已确认）', rBlockError.includes(P1) && rBlockError.includes('已撤回'), rBlockError)
  check('被拦截后 R1 状态仍为待确认', await rowStatus(r1Id) === '待确认')

  // 重定向续办对话框里凭 P1 尝试同样被拒
  await openContinueDialog('redirect', r1Id)
  const rOldAttempt = await submitContinueWith(P1, { expectSuccess: false })
  check('重定向凭已撤回 P1 续办被拒绝', /已撤回/.test(rOldAttempt.message) && !rOldAttempt.successText, rOldAttempt.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })

  // ---------------- 登记并确认替代策略 P2（含“未确认不能用”负例 P9） ----------------
  const p9Id = await createRecord('cookie', {
    '站点范围': 'host-only',
    '跨站行为': 'strict',
    '安全标记': 'HttpOnly; Secure; SameSite=None; None',
    '稿件标识': P9,
    '经手编辑': '演示登记员乙',
    '登记日期': '2026-12-09',
    '备注': '尚未确认的替代候选',
  })
  check('候选策略 P9 已登记为草稿（未确认）', await rowStatus(p9Id) === '草稿')

  const p2Id = await createRecord('cookie', {
    '站点范围': 'wildcard',
    '跨站行为': 'strict+secure',
    '安全标记': 'HttpOnly; Secure; SameSite=None; None',
    '稿件标识': P2,
    '经手编辑': '演示登记员乙',
    '登记日期': '2026-12-09',
    '备注': '撤回后的替代依据，已确认',
  })
  await clickRowAction('cookie', p2Id, '确认策略')
  await page.waitForFunction((id) => {
    const pill = document.querySelector(`[data-testid="row-${id}"] .status-pill`)
    return pill && pill.textContent.trim() === '已确认'
  }, p2Id)
  check('替代策略 P2 已登记并确认（新的确认已完成）', await rowStatus(p2Id) === '已确认')

  // 表单续办：先试未确认的 P9 → 拒绝（证明仍需新确认），再用 P2 成功
  await gotoModule('form')
  await openContinueDialog('form', f1Id)
  const p9Attempt = await submitContinueWith(P9, { expectSuccess: false })
  check('选择未确认策略 P9 续办被拒（必须先完成新确认）', /不是有效依据|尚未|确认/.test(p9Attempt.message) && !p9Attempt.successText, p9Attempt.message)
  const fCont = await submitContinueWith(P2, { expectSuccess: true })
  check('F1 用已确认替代策略 P2 完成实际续办并生成新回执', /新回执/.test(fCont.message) && fCont.successText.includes(P2), fCont.message + ' | ' + fCont.successText)
  const fNewNo = (fCont.successText.match(/(?:FORM|REDI)-(?:RC|CX|RT)-\d{4}-\d{2}/) || [])[0] || ''
  check('F1 新回执号可解析', /^FORM-CX-\d{4}-\d{2}$/.test(fNewNo), fNewNo)
  const fBasisShown = (await page.locator('[data-testid="continue-receipt-basis"]').textContent()).trim()
  check('F1 新回执显示采用替代策略编号 P2', fBasisShown === P2, fBasisShown)
  await page.screenshot({ path: path.join(REPORT_DIR, 'scenario-03-form-continuation-p2.png') })

  // 同一次续办重复提交 → 同一有效回执，不新增
  const fRepeat = await submitContinueWith(P2, { expectSuccess: true })
  check('F1 同次续办重复提交幂等（返回同一回执、未重复开单）', fRepeat.successText.includes(fNewNo) && /已保留|未重复|已存在/.test(fRepeat.message), fRepeat.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })

  await openRecords('form', f1Id)
  cards = await receiptCardsInRecords()
  check('F1 记录共 2 笔回执：原次(P1) + 续办(P2)', cards.count === 2, JSON.stringify(cards.ids))
  const fReceiptBases = await page.locator('[data-testid="records-modal"] .receipt-card').locator('[data-testid="receipt-basis-code"], [data-testid="records-original-receipt-basis"]').allTextContents()
  check('F1 两笔回执分别采用 P1 与 P2', fReceiptBases.includes(P1) && fReceiptBases.includes(P2), JSON.stringify(fReceiptBases))
  const fNewCard = page.locator(`[data-testid="receipt-${fNewNo}"]`)
  check('F1 新回执卡片可按回执号查回且含 P2', await fNewCard.count() === 1 && (await fNewCard.textContent()).includes(P2))
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })
  const currentBasisCell = (await page.locator(`[data-testid="current-basis-${f1Id}"]`).textContent()).trim()
  check('F1 表格显示最近续办依据 P2（原归属 P1 不变）', currentBasisCell.includes(P2) && currentBasisCell.includes('已确认'), currentBasisCell)

  // ---------------- 重定向 R1 用 P2 完成实际追踪 ----------------
  await gotoModule('redirect')
  await openContinueDialog('redirect', r1Id)
  const rCont = await submitContinueWith(P2, { expectSuccess: true })
  check('R1 取得有效替代依据 P2 后完成追踪跳转并生成回执', /回执/.test(rCont.message) && rCont.successText.includes(P2), rCont.message + ' | ' + rCont.successText)
  const rNewNo = (rCont.successText.match(/REDI-RT-\d{4}-\d{2}/) || [])[0] || ''
  check('R1 追踪回执号可解析', /^REDI-RT-\d{4}-\d{2}$/.test(rNewNo), rNewNo)
  const rBasisShown = (await page.locator('[data-testid="continue-receipt-basis"]').textContent()).trim()
  check('R1 追踪回执显示采用替代策略编号 P2', rBasisShown === P2, rBasisShown)
  await page.screenshot({ path: path.join(REPORT_DIR, 'scenario-04-redirect-tracking-p2.png') })
  const rRepeatDialog = await submitContinueWith(P2, { expectSuccess: true })
  check('R1 对话框重复提交幂等（同一追踪回执）', rRepeatDialog.successText.includes(rNewNo) && /已保留|未重复|已存在/.test(rRepeatDialog.message), rRepeatDialog.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })

  await page.waitForFunction((id) => {
    const pill = document.querySelector(`[data-testid="row-${id}"] .status-pill`)
    return pill && pill.textContent.trim() === '已确认'
  }, r1Id)
  check('R1 续办后状态落为已确认', await rowStatus(r1Id) === '已确认')

  // 通用追踪按钮再次点击 → 幂等返回既有回执
  await clickRowAction('redirect', r1Id, '追踪跳转')
  await sleep(300)
  const rNotice = await noticeText()
  check('R1 再次点追踪跳转返回既有回执不重复', rNotice.includes(rNewNo), rNotice)

  await openRecords('redirect', r1Id)
  cards = await receiptCardsInRecords()
  check('R1 记录中恰有 1 笔追踪回执（P2）', cards.count === 1 && receiptNoFromTestid(cards.ids[0]) === rNewNo, JSON.stringify(cards.ids))
  const rCardText = await page.locator(`[data-testid="receipt-${rNewNo}"]`).textContent()
  check('R1 追踪回执可查回且注明替代策略 P2 与原待办 P1 撤回', rCardText.includes(P2) && rCardText.includes(P1), rCardText.slice(0, 300))
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })

  // ---------------- 第二次重开：查回全部 + 跨重开幂等 ----------------
  await reopenBrowser()
  await gotoModule('form')
  check('二次重开后 F1 仍已确认', await rowStatus(f1Id) === '已确认')
  await openRecords('form', f1Id)
  cards = await receiptCardsInRecords()
  check('重开后 F1 查回原次确认 + 新回执共 2 笔', cards.count === 2, JSON.stringify(cards.ids))
  const reopenedFNos = cards.ids.map(receiptNoFromTestid).sort()
  check('重开后 F1 回执号与此前一致（无重复）', reopenedFNos.includes(f1OrigNo) && reopenedFNos.includes(fNewNo), JSON.stringify(reopenedFNos))
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })
  // 重开后再提交同次续办 → 仍命中同一回执
  await openContinueDialog('form', f1Id)
  const fReopenRepeat = await submitContinueWith(P2, { expectSuccess: true })
  check('重开后重复提交 F1 续办仍只保留同一有效回执', fReopenRepeat.successText.includes(fNewNo), fReopenRepeat.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })

  await gotoModule('redirect')
  check('二次重开后 R1 仍已确认', await rowStatus(r1Id) === '已确认')
  await openRecords('redirect', r1Id)
  cards = await receiptCardsInRecords()
  check('重开后 R1 查回原待办事项与这次追踪回执（1 笔）', cards.count === 1 && receiptNoFromTestid(cards.ids[0]) === rNewNo, JSON.stringify(cards.ids))
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })
  await openContinueDialog('redirect', r1Id)
  const rReopenRepeat = await submitContinueWith(P2, { expectSuccess: true })
  check('重开后重复提交 R1 追踪仍只保留同一回执', rReopenRepeat.successText.includes(rNewNo), rReopenRepeat.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })
  await page.screenshot({ path: path.join(REPORT_DIR, 'scenario-05-reopen-both.png') })

  // ---------------- 控制组：未撤回策略 P3 + 控制记录走原有办理 ----------------
  const P3 = 'COOK-3001'
  const p3Id = await createRecord('cookie', {
    '站点范围': 'host-only', '跨站行为': 'lax',
    '安全标记': 'HttpOnly; Secure; SameSite=None; None',
    '稿件标识': P3, '经手编辑': '控制组编辑', '登记日期': '2026-12-09', '备注': '控制组未撤回策略',
  })
  await clickRowAction('cookie', p3Id, '确认策略')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '已确认', p3Id)
  check('控制组策略 P3 已确认且全程不撤回', await rowStatus(p3Id) === '已确认')

  // CF1 先不关联，再通过行内「关联依据」弹窗绑定 P3（覆盖补关联入口）
  const cfId = await createRecord('form', {
    '表单编号': 'FORM-3001',
    '提交目标': 'https://forms.example.com/submit-3001',
    '字段加密': 'RSA-2048',
    '稿件标识': 'FORM-DOC-3001',
    '经手编辑': '控制组编辑',
    '登记日期': '2026-12-09',
    '备注': '控制组表单：依据未撤回策略',
  })
  await gotoModule('form')
  const cfBindBtn = page.locator(`[data-testid="bind-form-${cfId}"]`)
  await cfBindBtn.waitFor({ timeout: 15000 })
  await cfBindBtn.click()
  await page.waitForSelector('[data-testid="bind-modal"]')
  await page.locator(`[data-testid="bind-basis-option-${P3}"]`).waitFor({ state: 'attached', timeout: 10000 })
  await page.selectOption('[data-testid="bind-basis-select"]', P3)
  await page.click('[data-testid="bind-submit"]')
  await page.waitForSelector('[data-testid="bind-modal"]', { state: 'detached' })
  await page.waitForSelector(`[data-testid="records-form-${cfId}"]`, { timeout: 10000 })
  await clickRowAction('form', cfId, '确认提交')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '已确认', cfId)
  check('控制组表单 CF1 补关联 P3 后走原有确认正常办结', await rowStatus(cfId) === '已确认', await noticeText())
  await openRecords('form', cfId)
  cards = await receiptCardsInRecords()
  const cfNo = receiptNoFromTestid(cards.ids[0])
  const cfBasis = (await page.locator('[data-testid="records-original-receipt-basis"]').textContent()).trim()
  check('控制组表单回执采用 P3', cards.count === 1 && cfBasis === P3, `${cfNo} ${cfBasis}`)
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })

  // CR1 登记时直接关联 P3，走原有 提交确认 → 追踪跳转
  const crId = await createRecord('redirect', {
    '起始URL': 'https://chain-3001.example/start',
    '跳转次数': '1',
    '最终目标': 'https://chain-3001.example/final',
    '稿件标识': 'REDI-3001',
    '经手编辑': '控制组编辑', '登记日期': '2026-12-09', '备注': '控制组重定向：依据未撤回策略',
  }, P3)
  await gotoModule('redirect')
  await clickRowAction('redirect', crId, '提交确认')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '待确认', crId)
  await clickRowAction('redirect', crId, '追踪跳转')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '已确认', crId)
  check('控制组重定向 CR1 凭未撤回 P3 走原有追踪正常办结', await rowStatus(crId) === '已确认', await noticeText())
  await openRecords('redirect', crId)
  cards = await receiptCardsInRecords()
  const crCard = cards.ids[0] ? await page.locator(`[data-testid="${cards.ids[0]}"]`).textContent() : ''
  check('控制组重定向回执采用 P3（原有办理正常）', cards.count === 1 && crCard.includes(P3), JSON.stringify(cards.ids))
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })

  // ---------------- 第二轮：再做一次完整撤回-重开-续办（P4→P5 / F2 / R2） ----------------
  const P4 = 'COOK-4001'
  const P5 = 'COOK-4002'
  const F2_CODE = 'FORM-4001'
  const R2_URL = 'https://chain-4001.example/start'
  const p4Id = await createRecord('cookie', {
    '站点范围': 'subdomain', '跨站行为': 'strict',
    '安全标记': 'HttpOnly; Secure; SameSite=None; None',
    '稿件标识': P4, '经手编辑': '第二轮登记员', '登记日期': '2026-12-09', '备注': '第二轮原始依据',
  })
  await clickRowAction('cookie', p4Id, '确认策略')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '已确认', p4Id)

  const f2Id = await createRecord('form', {
    '表单编号': F2_CODE, '提交目标': 'https://forms.example.com/submit-4001', '字段加密': 'ChaCha20',
    '稿件标识': 'FORM-DOC-4001', '经手编辑': '第二轮接班人', '登记日期': '2026-12-09', '备注': '第二轮表单事项',
  }, P4)
  await gotoModule('form')
  await clickRowAction('form', f2Id, '确认提交')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '已确认', f2Id)
  await openRecords('form', f2Id)
  cards = await receiptCardsInRecords()
  const f2OrigNo = receiptNoFromTestid(cards.ids[0])
  const f2OrigBasis = (await page.locator('[data-testid="records-original-receipt-basis"]').textContent()).trim()
  check('第二轮 F2 原次确认采用 P4', cards.count === 1 && f2OrigBasis === P4, `${f2OrigNo} ${f2OrigBasis}`)
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })

  const r2Id = await createRecord('redirect', {
    '起始URL': R2_URL, '跳转次数': '3', '最终目标': 'https://chain-4001.example/final',
    '稿件标识': 'REDI-4001', '经手编辑': '第二轮接班人', '登记日期': '2026-12-09', '备注': '第二轮重定向事项',
  }, P4)
  await gotoModule('redirect')
  await clickRowAction('redirect', r2Id, '提交确认')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '待确认', r2Id)

  // 撤回 P4 后关闭重开
  await gotoModule('cookie')
  await clickRowAction('cookie', p4Id, '撤回记录')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '已撤回', p4Id)
  await reopenBrowser()
  check('第二轮：撤回 P4 后已关闭并重新打开浏览器', true)

  // 重开后先凭 P4 尝试（表单对话框）被拒；重定向走通用按钮拦截
  await gotoModule('form')
  await openContinueDialog('form', f2Id)
  const f2Old = await submitContinueWith(P4, { expectSuccess: false })
  check('第二轮 F2 凭撤回 P4 办理被拒', /已撤回/.test(f2Old.message), f2Old.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })

  await gotoModule('redirect')
  await clickRowAction('redirect', r2Id, '追踪跳转')
  const r2BlockMsg = await waitForPageErrorMatch(new RegExp(P4))
  check('第二轮 R2 直接追踪被 P4 撤回拦截且仍待确认', r2BlockMsg.includes(P4) && (await rowStatus(r2Id)) === '待确认', r2BlockMsg)

  // 登记确认 P5
  const p5Id = await createRecord('cookie', {
    '站点范围': 'domain-level', '跨站行为': 'none+secure',
    '安全标记': 'HttpOnly; Secure; SameSite=None; None',
    '稿件标识': P5, '经手编辑': '第二轮登记员', '登记日期': '2026-12-09', '备注': '第二轮替代依据',
  })
  await clickRowAction('cookie', p5Id, '确认策略')
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '已确认', p5Id)

  // F2 续办 P5
  await gotoModule('form')
  await openContinueDialog('form', f2Id)
  const f2Cont = await submitContinueWith(P5, { expectSuccess: true })
  const f2NewNo = (f2Cont.successText.match(/FORM-CX-\d{4}-\d{2}/) || [])[0] || ''
  check('第二轮 F2 用 P5 完成续办并留新回执', /新回执/.test(f2Cont.message) && f2Cont.successText.includes(P5) && /^FORM-CX-/.test(f2NewNo), f2Cont.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })

  // R2 续办追踪 P5
  await gotoModule('redirect')
  await openContinueDialog('redirect', r2Id)
  const r2Cont = await submitContinueWith(P5, { expectSuccess: true })
  const r2NewNo = (r2Cont.successText.match(/REDI-RT-\d{4}-\d{2}/) || [])[0] || ''
  check('第二轮 R2 用 P5 完成追踪并留回执', /回执/.test(r2Cont.message) && r2Cont.successText.includes(P5) && /^REDI-RT-/.test(r2NewNo), r2Cont.message)
  await page.locator('[data-testid="continue-cancel"]').click()
  await page.waitForSelector('[data-testid="continue-modal"]', { state: 'detached' })
  await page.waitForFunction((id) => document.querySelector(`[data-testid="row-${id}"] .status-pill`)?.textContent.trim() === '已确认', r2Id)
  await page.screenshot({ path: path.join(REPORT_DIR, 'scenario-06-round2-results.png') })

  // 再次重开核对第二轮两模块结果
  await reopenBrowser()
  await gotoModule('form')
  await openRecords('form', f2Id)
  cards = await receiptCardsInRecords()
  const f2FinalBases = await page.locator('[data-testid="records-modal"] .receipt-card').locator('[data-testid="receipt-basis-code"], [data-testid="records-original-receipt-basis"]').allTextContents()
  check('第二轮重开后 F2 两笔回执齐全（P4 原确认 + P5 续办）', cards.count === 2 && f2FinalBases.includes(P4) && f2FinalBases.includes(P5), JSON.stringify({ ids: cards.ids, bases: f2FinalBases }))
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })

  await gotoModule('redirect')
  await openRecords('redirect', r2Id)
  cards = await receiptCardsInRecords()
  const r2CardText = cards.ids[0] ? await page.locator(`[data-testid="${cards.ids[0]}"]`).textContent() : ''
  check('第二轮重开后 R2 追踪回执为 P5 且注明原 P4 撤回', cards.count === 1 && r2CardText.includes(P5) && r2CardText.includes(P4), r2CardText.slice(0, 300))
  await page.locator('[data-testid="records-close"]').click()
  await page.waitForSelector('[data-testid="records-modal"]', { state: 'detached' })

  // ---------------- 数据层不变量：归属/回执隔离、幂等键、无跨事项借用 ----------------
  const snap = await storageSnapshot()
  const receiptList = Object.entries(snap.receipts).flatMap(([key, list]) => list.map((r) => ({ key, ...r })))
  const byItem = {}
  for (const r of receiptList) {
    const k = `${r.itemModule}:${r.itemId}`
    byItem[k] = byItem[k] || []
    byItem[k].push(r)
  }
  const f1Receipts = byItem[`form:${f1Id}`] ?? []
  const r1Receipts = byItem[`redirect:${r1Id}`] ?? []
  const cfReceipts = byItem[`form:${cfId}`] ?? []
  const crReceipts = byItem[`redirect:${crId}`] ?? []
  const f2Receipts = byItem[`form:${f2Id}`] ?? []
  const r2Receipts = byItem[`redirect:${r2Id}`] ?? []
  check('数据层：F1 回执恰好 2 笔且编号/幂等键唯一', f1Receipts.length === 2 && new Set(f1Receipts.map((r) => r.receiptNo)).size === 2 && new Set(f1Receipts.map((r) => r.idempotencyKey)).size === 2,
    JSON.stringify(f1Receipts.map((r) => [r.receiptNo, r.basisCode, r.idempotencyKey])))
  check('数据层：R1 回执恰好 1 笔且采用 P2', r1Receipts.length === 1 && r1Receipts[0].basisCode === P2, JSON.stringify(r1Receipts.map((r) => [r.receiptNo, r.basisCode])))
  check('数据层：控制组 CF1/CR1 各 1 笔且均为 P3', cfReceipts.length === 1 && cfReceipts[0].basisCode === P3 && crReceipts.length === 1 && crReceipts[0].basisCode === P3,
    JSON.stringify({ cf: cfReceipts.map((r) => r.basisCode), cr: crReceipts.map((r) => r.basisCode) }))
  check('数据层：第二轮 F2=2 笔(P4/P5)、R2=1 笔(P5)', f2Receipts.length === 2 && f2Receipts.some((r) => r.basisCode === P4) && f2Receipts.some((r) => r.basisCode === P5) && r2Receipts.length === 1 && r2Receipts[0].basisCode === P5,
    JSON.stringify({ f2: f2Receipts.map((r) => [r.kind, r.basisCode]), r2: r2Receipts.map((r) => [r.kind, r.basisCode]) }))
  // 每笔回执都严格归属其存储键对应的同一事项，不存在借用其他事项记录办结
  const scoped = receiptList.every((r) => r.key === `${r.itemModule}:${r.itemId}`)
  check('数据层：所有回执均归属本事项键（无跨事项借用记录）', scoped, `total receipts=${receiptList.length}`)
  // 原归属永不被续办改写
  const bF1 = snap.bindings[`form:${f1Id}`]
  const bR1 = snap.bindings[`redirect:${r1Id}`]
  const bF2 = snap.bindings[`form:${f2Id}`]
  const bR2 = snap.bindings[`redirect:${r2Id}`]
  check('数据层：原依据归属固定（F1/R1=P1，F2/R2=P4），最近采用更新为替代',
    bF1?.originalBasisCode === P1 && bF1?.currentBasisCode === P2 &&
    bR1?.originalBasisCode === P1 && bR1?.currentBasisCode === P2 &&
    bF2?.originalBasisCode === P4 && bF2?.currentBasisCode === P5 &&
    bR2?.originalBasisCode === P4 && bR2?.currentBasisCode === P5,
    JSON.stringify({ bF1, bR1, bF2, bR2 }, null, 0).slice(0, 900))
  // 已撤回策略当前状态核对
  const cookieStatus = Object.fromEntries(snap.cookie.map((c) => [c.code, c.status]))
  check('数据层：P1/P4 已撤回，P2/P5/P3 已确认，P9 草稿',
    cookieStatus[P1] === '已撤回' && cookieStatus[P4] === '已撤回' &&
    cookieStatus[P2] === '已确认' && cookieStatus[P5] === '已确认' && cookieStatus[P3] === '已确认' && cookieStatus[P9] === '草稿',
    JSON.stringify(cookieStatus))

  await page.screenshot({ path: path.join(REPORT_DIR, 'scenario-07-final.png'), fullPage: true })

  // 控制台错误检查（忽略 favicon 等无关噪音）
  const relevantPageErrors = pageErrors.filter((e) => !/favicon|Failed to load resource/.test(e))
  check('浏览器无未捕获页面异常', relevantPageErrors.length === 0, relevantPageErrors.join('\n'))
  const relevantConsoleErrors = consoleErrors.filter((e) => !/favicon|Failed to load resource|404/.test(e))
  check('浏览器控制台无脚本错误', relevantConsoleErrors.length === 0, relevantConsoleErrors.slice(0, 5).join('\n'))

  const report = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    profileDir: PROFILE_DIR,
    summary: { total: checks.length, passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length },
    checks,
    consoleErrors,
    pageErrors,
    storageSnapshot: snap,
  }
  fs.writeFileSync(path.join(REPORT_DIR, 'scenario-report.json'), JSON.stringify(report, null, 2))
  const md = [
    '# Cookie 策略撤回续办场景核验报告',
    '',
    `- 时间：${report.generatedAt}`,
    `- 预览：${BASE}（gzip，Cache-Control: no-store，Chromium 缓存关闭）`,
    `- 结果：${report.summary.passed}/${report.summary.total} 通过`,
    '',
    '| 结果 | 检查项 | 详情 |',
    '| --- | --- | --- |',
    ...checks.map((c) => `| ${c.ok ? '✅' : '❌'} | ${c.name} | ${(c.detail || '').replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 300)} |`),
    '',
  ].join('\n')
  fs.writeFileSync(path.join(REPORT_DIR, 'scenario-report.md'), md)
  console.log(`\nSCENARIO SUMMARY: ${report.summary.passed}/${report.summary.total} passed`)
  return report.summary.failed === 0
}

main()
  .then((ok) => {
    server.kill('SIGTERM')
    return context?.close().catch(() => {}).then(() => process.exit(ok ? 0 : 1))
  })
  .catch(async (error) => {
    console.error('SCENARIO FATAL:', error)
    try {
      fs.writeFileSync(path.join(REPORT_DIR, 'scenario-report.json'), JSON.stringify({ fatal: String(error && error.stack || error), checks }, null, 2))
    } catch { /* */ }
    server.kill('SIGTERM')
    await context?.close().catch(() => {})
    process.exit(2)
  })
