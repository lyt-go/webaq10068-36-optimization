import { listRows, saveRows } from '@/data/local-store'
import {
  appendReceipt,
  getBinding,
  getReceipts,
  upsertBinding,
} from '@/data/continuation-store'
import type {
  ActionResult,
  EntryRow,
  PolicyBinding,
  PolicyReceipt,
} from '@/data/types'
import { cookieCodeOf } from './cookie-usage'

export { cookieCodeOf } from './cookie-usage'
export type { CookieUsage } from './cookie-usage'

// Cookie 策略撤回后的「依据失效 → 替代登记确认 → 原事项续办」链路。
// 规则全部集中在这一层，共享工作台只负责渲染与转发，不写业务判断。

export type ItemModuleKey = 'form' | 'redirect'

export type ItemLinkageSpec = {
  key: ItemModuleKey
  label: string
  codeField: string
  completionAction: string
  continueAction: string
  entryLabel: string
  receiptKind: PolicyReceipt['kind']
}

export const ITEM_LINKAGE: Record<ItemModuleKey, ItemLinkageSpec> = {
  form: {
    key: 'form',
    label: '表单提交',
    codeField: '表单编号',
    completionAction: '确认提交',
    continueAction: '续办提交',
    entryLabel: '续办提交',
    receiptKind: 'continuation',
  },
  redirect: {
    key: 'redirect',
    label: '重定向链',
    codeField: '起始URL',
    completionAction: '追踪跳转',
    continueAction: '续办追踪',
    entryLabel: '续办追踪',
    receiptKind: 'tracking',
  },
}

export function isItemModule(key: string): key is ItemModuleKey {
  return key === 'form' || key === 'redirect'
}

const COOK_CODE_PATTERN = /COOK-\d{4}/

export function formatDateTime(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 按策略编号（稿件标识 COOK-XXXX）或行 id 查找 Cookie 策略登记。 */
export function resolveCookieBasis(codeOrId: string | number): EntryRow | undefined {
  const cookieRows = listRows('cookie')
  const text = String(codeOrId ?? '').trim()
  if (/^\d+$/.test(text)) {
    const byId = cookieRows.find((row) => Number(row.id) === Number(text))
    if (byId) return byId
  }
  return cookieRows.find((row) => String(row['稿件标识'] ?? '').trim() === text)
    ?? cookieRows.find((row) => String(row['稿件标识'] ?? '').includes(text))
}

/** 有效依据：登记存在且当前状态为已确认（已撤回 / 待确认 / 草稿都不能办新业务）。 */
export function isUsableBasis(cookieRow: EntryRow | undefined): cookieRow is EntryRow {
  return !!cookieRow && cookieRow.status === '已确认'
}

/** 从事项行的任意字段里兜底识别 COOK-XXXX 编号（兼容直接写在备注里的关联）。 */
export function extractBasisCodeFromRow(row: EntryRow): string | undefined {
  for (const value of Object.values(row)) {
    if (typeof value !== 'string') continue
    const match = value.match(COOK_CODE_PATTERN)
    if (match) return match[0]
  }
  return undefined
}

function itemCodeOf(spec: ItemLinkageSpec, row: EntryRow): string {
  return String(row[spec.codeField] ?? '').trim() || `#${row.id}`
}

/** 取得绑定；显式绑定缺失时，按行内 COOK 编号兜底建立（原依据归属就此固定）。 */
export function ensureBinding(key: ItemModuleKey, row: EntryRow): PolicyBinding | undefined {
  const existing = getBinding(key, row.id)
  if (existing) return existing
  const code = extractBasisCodeFromRow(row)
  if (!code) return undefined
  const basis = resolveCookieBasis(code)
  if (!basis) return undefined
  const binding: PolicyBinding = {
    itemModule: key,
    itemId: Number(row.id),
    itemCode: itemCodeOf(ITEM_LINKAGE[key], row),
    originalBasisId: Number(basis.id),
    originalBasisCode: cookieCodeOf(basis),
    boundAt: formatDateTime(),
  }
  return upsertBinding(binding)
}

/** 登记事项时在弹窗里选择关联策略，建立原始归属。已存在绑定则不改原归属。 */
export function attachBinding(
  key: ItemModuleKey,
  itemId: number,
  basisCode: string,
): ActionResult {
  const code = basisCode.trim()
  if (!code) return { ok: false, message: '请选择关联的 Cookie 策略' }
  const basis = resolveCookieBasis(code)
  if (!basis) return { ok: false, message: `没有找到编号为「${code}」的 Cookie 策略登记` }
  const rows = listRows(key)
  const row = rows.find((item) => Number(item.id) === Number(itemId))
  if (!row) return { ok: false, message: `没有找到编号为 ${itemId} 的${ITEM_LINKAGE[key].label}` }
  const existing = getBinding(key, itemId)
  if (existing) {
    return { ok: true, message: '该事项已有原依据归属，保持不变', receiptNo: undefined }
  }
  const binding: PolicyBinding = {
    itemModule: key,
    itemId: Number(itemId),
    itemCode: itemCodeOf(ITEM_LINKAGE[key], row),
    originalBasisId: Number(basis.id),
    originalBasisCode: cookieCodeOf(basis),
    boundAt: formatDateTime(),
  }
  upsertBinding(binding)
  return { ok: true, message: `已关联原依据 ${binding.originalBasisCode}` }
}

function makeReceipt(args: {
  key: ItemModuleKey
  row: EntryRow
  kind: PolicyReceipt['kind']
  action: string
  basis: EntryRow
  idempotencyKey: string
  note: string
}): PolicyReceipt {
  const spec = ITEM_LINKAGE[args.key]
  const list = getReceipts(args.key, args.row.id)
  const seq = list.length + 1
  const idText = String(args.row.id).padStart(4, '0')
  const prefix = args.key === 'form'
    ? (args.kind === 'original' ? 'FORM-RC' : 'FORM-CX')
    : 'REDI-RT'
  const receiptNo = `${prefix}-${idText}-${String(seq).padStart(2, '0')}`
  const now = new Date()
  return {
    receiptNo,
    kind: args.kind,
    action: args.action,
    itemModule: args.key,
    itemId: Number(args.row.id),
    itemCode: itemCodeOf(spec, args.row),
    basisModule: 'cookie',
    basisId: Number(args.basis.id),
    basisCode: cookieCodeOf(args.basis),
    basisStatusAtUse: String(args.basis.status),
    seq,
    idempotencyKey: args.idempotencyKey,
    createdAt: now.toISOString(),
    createdAtLabel: formatDateTime(now),
    note: args.note,
  }
}

export type GuardOutcome = { ok: boolean; message?: string }

/**
 * 通用动作执行前的撤回拦截：
 * 重定向链在原依据已撤回时，不能再靠「追踪跳转」把待办直接改成已确认；
 * 表单首次确认同样不允许使用已撤回依据。已有回执的重复操作走幂等路径。
 */
export function guardCompletion(key: string, row: EntryRow, action: string): GuardOutcome {
  if (!isItemModule(key)) return { ok: true }
  const spec = ITEM_LINKAGE[key]
  if (action !== spec.completionAction) return { ok: true }

  const receipts = getReceipts(key, row.id)
  if (receipts.length > 0) return { ok: true }

  const binding = ensureBinding(key, row)
  if (!binding) return { ok: true }

  const basis = resolveCookieBasis(binding.originalBasisCode)
  if (!basis) {
    return { ok: false, message: `原依据 ${binding.originalBasisCode} 的 Cookie 策略登记不存在，不能办理${spec.label}` }
  }
  if (basis.status !== '已确认') {
    return {
      ok: false,
      message: `原依据 Cookie 策略 ${binding.originalBasisCode} 当前状态为「${basis.status}」，已不能用于新办理。请先登记并确认一份替代策略，再从该${spec.label}的「${spec.entryLabel}」入口选择有效依据续办。`,
    }
  }
  return { ok: true }
}

/**
 * 通用完成动作落盘后的回执留痕。返回需要展示给操作人的结果消息；
 * 重复点击时返回既有回执，绝不重复开单。
 */
export function recordGenericCompletion(
  key: string,
  row: EntryRow,
  action: string,
): ActionResult | null {
  if (!isItemModule(key)) return null
  const spec = ITEM_LINKAGE[key]
  if (action !== spec.completionAction) return null

  const binding = ensureBinding(key, row)
  if (!binding) return null

  const receipts = getReceipts(key, row.id)

  if (key === 'form') {
    const original = receipts.find((item) => item.kind === 'original')
    if (original) {
      return {
        ok: true,
        duplicated: true,
        receiptNo: original.receiptNo,
        message: `原次确认回执 ${original.receiptNo} 已保留（当时采用策略 ${original.basisCode}），重复提交不另开回执；撤回后的新办理请走「${spec.entryLabel}」。`,
      }
    }
    const basis = resolveCookieBasis(binding.originalBasisCode)
    if (!isUsableBasis(basis)) {
      return { ok: false, message: `原依据 ${binding.originalBasisCode} 非已确认状态，不能完成确认提交` }
    }
    const receipt = appendReceipt(makeReceipt({
      key,
      row,
      kind: 'original',
      action: spec.completionAction,
      basis,
      idempotencyKey: `original:form:${row.id}`,
      note: `表单原次确认，采用登记时关联的 Cookie 策略 ${cookieCodeOf(basis)}`,
    }))
    return {
      ok: true,
      receiptNo: receipt.receiptNo,
      message: `表单已确认，原次确认回执 ${receipt.receiptNo} 已留存，采用策略 ${receipt.basisCode}`,
    }
  }

  // redirect：通用「追踪跳转」对应原依据追踪
  const originalTrack = receipts.find((item) => item.idempotencyKey === `tracking:redirect:${row.id}:${binding.originalBasisCode}`)
  if (originalTrack) {
    return {
      ok: true,
      duplicated: true,
      receiptNo: originalTrack.receiptNo,
      message: `追踪回执 ${originalTrack.receiptNo} 已存在（采用策略 ${originalTrack.basisCode}），重复操作不另开回执`,
    }
  }
  if (receipts.some((item) => item.kind === 'tracking')) {
    const latest = receipts[receipts.length - 1]
    return {
      ok: true,
      duplicated: true,
      receiptNo: latest.receiptNo,
      message: `该重定向链已完成追踪，回执 ${latest.receiptNo} 已存在（采用策略 ${latest.basisCode}）`,
    }
  }
  const basis = resolveCookieBasis(binding.originalBasisCode)
  if (!isUsableBasis(basis)) {
    return { ok: false, message: `原依据 ${binding.originalBasisCode} 非已确认状态，不能完成追踪跳转` }
  }
  const receipt = appendReceipt(makeReceipt({
    key,
    row,
    kind: 'tracking',
    action: spec.completionAction,
    basis,
    idempotencyKey: `tracking:redirect:${row.id}:${cookieCodeOf(basis)}`,
    note: `按原关联 Cookie 策略 ${cookieCodeOf(basis)} 完成追踪跳转`,
  }))
  return {
    ok: true,
    receiptNo: receipt.receiptNo,
    message: `追踪跳转已完成，回执 ${receipt.receiptNo} 已留存，采用策略 ${receipt.basisCode}`,
  }
}

export type ContinuationOutcome = ActionResult & { receipt?: PolicyReceipt }

/**
 * 撤回后的实际续办：在同一原事项（同一行编号）上选择一份有效替代策略，
 * 生成新回执。同一次续办（同事项 + 同依据）重复提交或重开后再提交，
 * 都只返回第一笔有效回执。
 */
export function submitContinuation(
  key: string,
  row: EntryRow,
  basisCode: string,
): ContinuationOutcome {
  if (!isItemModule(key)) return { ok: false, message: '该模块不支持 Cookie 依据续办' }
  const spec = ITEM_LINKAGE[key]
  const code = basisCode.trim()
  if (!code) return { ok: false, message: '请选择本次续办采用的 Cookie 策略' }

  const binding = ensureBinding(key, row)
  if (!binding) {
    return { ok: false, message: `该${spec.label}尚未关联 Cookie 策略，请先在「办理记录」中关联原依据` }
  }

  const basis = resolveCookieBasis(code)
  if (!basis) {
    return { ok: false, message: `没有找到编号为「${code}」的 Cookie 策略登记，不能作为续办依据` }
  }
  if (basis.status === '已撤回') {
    return {
      ok: false,
      message: `不能沿用已撤回的依据 ${code} 完成新办理：该 Cookie 策略已撤回。请登记并确认一份替代策略后，在同一原事项上续办。`,
    }
  }
  if (basis.status !== '已确认') {
    return {
      ok: false,
      message: `替代依据 ${code} 当前状态为「${basis.status}」，还不是有效依据；请先在 Cookie策略 页执行「确认策略」完成新的确认。`,
    }
  }

  const idempotencyKey = key === 'form'
    ? `continuation:form:${row.id}:${code}`
    : `tracking:redirect:${row.id}:${code}`
  const existing = getReceipts(key, row.id).find((item) => item.idempotencyKey === idempotencyKey)
  if (existing) {
    return {
      ok: true,
      duplicated: true,
      receiptNo: existing.receiptNo,
      receipt: existing,
      message: `同一次续办的有效回执 ${existing.receiptNo} 已保留（采用替代策略 ${existing.basisCode}），本次重复提交未重复开单。`,
    }
  }

  if (key === 'form') {
    const original = getReceipts(key, row.id).find((item) => item.kind === 'original')
    if (!original) {
      return { ok: false, message: '原表单尚未完成「确认提交」并留存原次确认，不能发起撤回后的续办' }
    }
  }

  const isReplacement = code !== binding.originalBasisCode
  const receipt = appendReceipt(makeReceipt({
    key,
    row,
    kind: spec.receiptKind,
    action: spec.continueAction,
    basis,
    idempotencyKey,
    note: key === 'form'
      ? `撤回后续办：原次确认回执 ${getReceipts(key, row.id).find((i) => i.kind === 'original')?.receiptNo ?? ''} 与原依据 ${binding.originalBasisCode} 保留不变；本次在同一原事项上采用替代策略 ${code} 完成续办`
      : `原待办依据 ${binding.originalBasisCode} 已撤回；本次在同一重定向链上采用替代策略 ${code} 完成实际追踪跳转`,
  }))

  // 归属更新只记录「最近采用」，originalBasis* 永远不改。
  const updatedBinding: PolicyBinding = {
    ...binding,
    currentBasisId: Number(basis.id),
    currentBasisCode: cookieCodeOf(basis),
    updatedAt: formatDateTime(),
  }
  upsertBinding(updatedBinding)

  // 重定向链续办成功后把原待办落成已确认（表单原本已确认，无需改状态）。
  if (key === 'redirect') {
    const rows = listRows(key)
    const index = rows.findIndex((item) => Number(item.id) === Number(row.id))
    if (index >= 0 && rows[index].status !== '已确认') {
      const next = [...rows]
      next[index] = { ...rows[index], status: '已确认', pending: false }
      saveRows(key, next)
    }
  }

  return {
    ok: true,
    receipt,
    receiptNo: receipt.receiptNo,
    message: `${spec.label}${key === 'form' ? '续办' : '追踪'}完成，新回执 ${receipt.receiptNo} 已生成，采用${isReplacement ? '替代' : ''}策略 ${code}`,
  }
}

export type LinkageView = {
  spec: ItemLinkageSpec
  binding?: PolicyBinding
  receipts: PolicyReceipt[]
  originalReceipt?: PolicyReceipt
  latestReceipt?: PolicyReceipt
  originalBasis?: EntryRow
  currentBasis?: EntryRow
  originalBasisStatus: string
  originalBasisUsable: boolean
  withdrawn: boolean
  canContinue: boolean
}

export function linkageView(key: string, row: EntryRow): LinkageView | null {
  if (!isItemModule(key)) return null
  const spec = ITEM_LINKAGE[key]
  const binding = getBinding(key, row.id) ?? (extractBasisCodeFromRow(row) ? ensureBinding(key, row) : undefined)
  const receipts = getReceipts(key, row.id)
  const originalReceipt = receipts.find((item) => item.kind === 'original')
  const latestReceipt = receipts[receipts.length - 1]
  const originalBasis = binding ? resolveCookieBasis(binding.originalBasisCode) : undefined
  const currentBasis = binding?.currentBasisCode ? resolveCookieBasis(binding.currentBasisCode) : undefined
  const originalBasisStatus = originalBasis ? String(originalBasis.status) : (binding ? '登记缺失' : '未关联')
  const originalBasisUsable = isUsableBasis(originalBasis)
  const withdrawn = originalBasisStatus === '已撤回'
  const canContinue = !!binding && withdrawn && (key === 'redirect' || !!originalReceipt)
  return {
    spec,
    binding,
    receipts,
    originalReceipt,
    latestReceipt,
    originalBasis,
    currentBasis,
    originalBasisStatus,
    originalBasisUsable,
    withdrawn,
    canContinue,
  }
}
