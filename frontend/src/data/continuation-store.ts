import { ref } from 'vue'
import type { ContinuationState, PolicyBinding, PolicyReceipt } from './types'

// 撤回后续办链路的独立持久化层：与 entries 分开存放，
// 刷新 / 关闭重开后原确认、续办回执、追踪回执和策略归属都能查回。
const CONTINUATION_KEY = 'script-guard-desk:policy-continuations'

// 任意绑定/回执写入都会递增该版本号；表格里的依据/回执单元格据此重算，
// 避免非响应式存储 + 行对象引用不变导致的界面陈旧。
export const linkageRevision = ref(0)

function emptyState(): ContinuationState {
  return { version: 1, bindings: {}, receipts: {}, seq: 0 }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

let cache: ContinuationState | null = null

function readStorage(): ContinuationState {
  if (typeof window === 'undefined' || !window.localStorage) {
    return emptyState()
  }
  const raw = window.localStorage.getItem(CONTINUATION_KEY)
  if (!raw) {
    const fresh = emptyState()
    window.localStorage.setItem(CONTINUATION_KEY, JSON.stringify(fresh))
    return fresh
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ContinuationState>
    return {
      version: 1,
      bindings: parsed.bindings ?? {},
      receipts: parsed.receipts ?? {},
      seq: typeof parsed.seq === 'number' ? parsed.seq : 0,
    }
  } catch {
    const fresh = emptyState()
    window.localStorage.setItem(CONTINUATION_KEY, JSON.stringify(fresh))
    return fresh
  }
}

export function continuationState(): ContinuationState {
  if (cache === null) cache = readStorage()
  return cache
}

export function saveContinuationState(state: ContinuationState): void {
  cache = state
  linkageRevision.value += 1
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(CONTINUATION_KEY, JSON.stringify(state))
  }
}

export function itemKey(itemModule: string, itemId: number | string): string {
  return `${itemModule}:${Number(itemId)}`
}

export function getBinding(itemModule: string, itemId: number | string): PolicyBinding | undefined {
  return continuationState().bindings[itemKey(itemModule, itemId)]
}

export function upsertBinding(binding: PolicyBinding): PolicyBinding {
  const state = continuationState()
  state.bindings[itemKey(binding.itemModule, binding.itemId)] = binding
  saveContinuationState(state)
  return binding
}

export function getReceipts(itemModule: string, itemId: number | string): PolicyReceipt[] {
  return continuationState().receipts[itemKey(itemModule, itemId)] ?? []
}

export function findReceiptByIdempotencyKey(idempotencyKey: string): PolicyReceipt | undefined {
  const state = continuationState()
  for (const list of Object.values(state.receipts)) {
    const hit = list.find((receipt) => receipt.idempotencyKey === idempotencyKey)
    if (hit) return hit
  }
  return undefined
}

export function appendReceipt(receipt: PolicyReceipt): PolicyReceipt {
  const state = continuationState()
  const key = itemKey(receipt.itemModule, receipt.itemId)
  const list = state.receipts[key] ?? []
  if (list.some((item) => item.idempotencyKey === receipt.idempotencyKey)) {
    return list.find((item) => item.idempotencyKey === receipt.idempotencyKey) as PolicyReceipt
  }
  list.push(receipt)
  state.receipts[key] = list
  state.seq += 1
  saveContinuationState(state)
  return receipt
}

export function nextReceiptSeq(): number {
  return continuationState().seq + 1
}

/** 仅供验证脚本 / 测试重置链路数据。 */
export function resetContinuationStore(): ContinuationState {
  const fresh = emptyState()
  saveContinuationState(fresh)
  return clone(fresh)
}

export function continuationStorageKey(): string {
  return CONTINUATION_KEY
}
