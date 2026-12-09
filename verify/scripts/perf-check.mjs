// 首屏性能核验：gzip 生产预览 + 关闭 Chromium 缓存，
// 分别用 3 条与 590 条 Cookie 登记打开 /cookie，
// 在「第一屏记录行 + 确认策略按钮出现」时点汇总已收到的 JS 字节。
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const REPORT_DIR = path.resolve(here, '../reports')
const CHROME = '/opt/s11-playwright-browsers/chromium-1194/chrome-linux/chrome'
const BASE = process.env.PREVIEW_BASE || 'http://127.0.0.1:4180'
const BUDGET = 45000

function pad(n) { return String(n).padStart(4, '0') }

function header(headers, name) {
  const lower = name.toLowerCase()
  const hit = Object.keys(headers).find((key) => key.toLowerCase() === lower)
  return hit ? headers[hit] : undefined
}

export function makeCookieRows(count) {
  const statuses = ['草稿', '待确认', '已确认', '已撤回']
  const scopes = ['domain-level', 'host-only', 'subdomain', 'wildcard']
  const rows = []
  for (let i = 1; i <= count; i += 1) {
    const status = statuses[i % statuses.length]
    rows.push({
      id: i,
      status,
      pending: status === '草稿' || status === '待确认',
      abnormal: status === '已撤回',
      '站点范围': scopes[i % scopes.length],
      '跨站行为': ['lax', 'strict', 'none'][i % 3],
      '安全标记': 'HttpOnly; Secure; SameSite=None; None',
      '稿件标识': `COOK-P${pad(i)}`,
      '经手编辑': `性能登记员${(i % 17) + 1}`,
      '登记日期': `2026-1${(i % 9) + 1}-${pad((i % 27) + 1).slice(2)}`,
      '备注': `首屏性能验证登记第 ${i} 条，用于 590 条规模下的关键 JS 体积核算。`,
    })
  }
  return rows
}

export async function measureCase(label, seedEntries) {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-http-cache', '--disable-dev-shm-usage', '--disable-gpu'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })

  if (seedEntries) {
    await context.addInitScript((data) => {
      try { localStorage.setItem('script-guard-desk:entries', JSON.stringify(data)) } catch { /* */ }
    }, seedEntries)
  }

  const jsRequests = new Map()
  cdp.on('Network.responseReceived', (event) => {
    const url = event.response.url
    let pathname = url
    try { pathname = new URL(url).pathname } catch { /* */ }
    const isJs = event.type === 'Script' || /\.m?js(\?|$)/.test(pathname)
    if (!isJs) return
    const headers = event.response.headers || {}
    jsRequests.set(event.requestId, {
      url,
      file: pathname.split('/').pop(),
      status: event.response.status,
      contentLength: Number(header(headers, 'content-length') || 0),
      contentEncoding: header(headers, 'content-encoding') || 'identity',
      responseAt: Date.now(),
      encodedDataLength: 0,
      finishedAt: 0,
    })
  })
  cdp.on('Network.loadingFinished', (event) => {
    const rec = jsRequests.get(event.requestId)
    if (rec) {
      rec.encodedDataLength = Number(event.encodedDataLength || 0)
      rec.finishedAt = Date.now()
    }
  })

  const navStart = Date.now()
  await page.goto(`${BASE}/cookie`, { waitUntil: 'domcontentloaded', timeout: 60000 })

  // 里程碑：第一屏记录行与「确认策略」按钮都出现
  const rowSelector = seedEntries ? `[data-testid="row-${seedEntries.cookie.length}"]` : '[data-testid="row-3"]'
  await page.waitForSelector(rowSelector, { timeout: 30000 })
  await page.waitForSelector('[data-testid="action-1-确认策略"]', { timeout: 15000 })
  const milestoneAt = Date.now()
  const milestoneMs = milestoneAt - navStart

  // 收敛到网络空闲，统计页面最终加载的全部 JS（含延迟加载的增强块）
  await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {})
  await page.waitForTimeout(400)
  const settledAt = Date.now()

  const all = [...jsRequests.values()]
  const atMilestone = all.filter((r) => r.responseAt <= milestoneAt + 2)
  const bodyAtMilestone = atMilestone.reduce((sum, r) => sum + r.contentLength, 0)
  const cdpAtMilestone = atMilestone
    .filter((r) => r.finishedAt && r.finishedAt <= milestoneAt + 2)
    .reduce((sum, r) => sum + (r.encodedDataLength || r.contentLength), 0)
  const bodyAll = all.reduce((sum, r) => sum + r.contentLength, 0)
  const cdpAll = all.reduce((sum, r) => sum + (r.encodedDataLength || r.contentLength), 0)

  const rowCount = await page.locator('tbody tr[data-testid^="row-"]').count()
  const confirmButtons = await page.locator('[data-testid$="-确认策略"]').count()
  const cacheState = await cdp.send('Network.getCacheDisabled').catch(() => ({ cacheDisabled: true }))

  const result = {
    label,
    rowsExpected: seedEntries ? seedEntries.cookie.length : 3,
    rowsRendered: rowCount,
    confirmButtonsOnPage: confirmButtons,
    milestoneMs,
    cacheDisabled: cacheState.cacheDisabled,
    budget: BUDGET,
    jsCountAtMilestone: atMilestone.length,
    jsBytesBodyAtMilestone: bodyAtMilestone,
    jsBytesCdpAtMilestone: cdpAtMilestone,
    jsBytesBodyAllSettled: bodyAll,
    jsBytesCdpAllSettled: cdpAll,
    passBodyBudget: bodyAtMilestone < BUDGET,
    passCdpBudget: cdpAtMilestone < BUDGET,
    pass: bodyAtMilestone < BUDGET && cdpAtMilestone < BUDGET,
    requestsAtMilestone: atMilestone.map((r) => ({
      file: r.file,
      bodyBytes: r.contentLength,
      cdpEncoded: r.encodedDataLength,
      encoding: r.contentEncoding,
    })).sort((a, b) => b.bodyBytes - a.bodyBytes),
    requestsAll: all.map((r) => ({
      file: r.file,
      bodyBytes: r.contentLength,
      cdpEncoded: r.encodedDataLength,
      encoding: r.contentEncoding,
      loadedAfterMilestone: r.responseAt > milestoneAt + 2,
    })).sort((a, b) => b.bodyBytes - a.bodyBytes),
  }

  await page.screenshot({ path: path.join(REPORT_DIR, `perf-${label}.png`), fullPage: false }).catch(() => {})
  await browser.close()
  return result
}

async function main() {
  fs.mkdirSync(REPORT_DIR, { recursive: true })
  const case3 = await measureCase('3-records', null)
  const case590 = await measureCase('590-records', { cookie: makeCookieRows(590) })
  const report = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    chrome: CHROME,
    criterion: '590 条登记：记录行与确认按钮出现时点，已收到 JS（gzip 响应体字节 / CDP 线上字节）合计 < 45000 B',
    case3,
    case590,
    pass: case3.rowsRendered === 3 && case590.rowsRendered === 590 && case590.pass,
  }
  fs.writeFileSync(path.join(REPORT_DIR, 'perf.json'), JSON.stringify(report, null, 2))
  for (const c of [case3, case590]) {
    console.log(`\n=== ${c.label} === rows=${c.rowsRendered} buttons=${c.confirmButtonsOnPage} milestone=${c.milestoneMs}ms cacheDisabled=${c.cacheDisabled}`)
    console.log(`milestone JS: ${c.jsCountAtMilestone} files | body ${c.jsBytesBodyAtMilestone} B | CDP ${c.jsBytesCdpAtMilestone} B | pass=${c.pass}`)
    console.log(`settled all JS: body ${c.jsBytesBodyAllSettled} B | CDP ${c.jsBytesCdpAllSettled} B`)
    for (const r of c.requestsAtMilestone) console.log(`  ${r.file}  body=${r.bodyBytes} cdp=${r.cdpEncoded} enc=${r.encoding}`)
  }
  console.log(`\nOVERALL PERF PASS: ${report.pass}`)
  if (!report.pass) process.exitCode = 1
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error(error); process.exit(1) })
}
