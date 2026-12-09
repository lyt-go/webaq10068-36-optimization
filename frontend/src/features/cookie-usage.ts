import { continuationState } from '@/data/continuation-store'
import type { EntryRow } from '@/data/types'

// Cookie 策略页「关联事项」列只需要读取绑定关系，
// 不依赖撤回续办的完整工作流引擎，保证 Cookie 首屏不加载那部分逻辑。

export type CookieUsage = {
  itemModule: 'form' | 'redirect'
  itemId: number
  itemCode: string
  role: '原依据' | '续办依据'
}

export function cookieCodeOf(cookieRow: EntryRow): string {
  return String(cookieRow['稿件标识'] ?? '').trim() || `COOK-ID-${cookieRow.id}`
}

/** Cookie 策略被哪些事项引用（原归属 / 续办采用），供 Cookie 页展示影响面。 */
export function cookieUsage(cookieRow: EntryRow): CookieUsage[] {
  const code = cookieCodeOf(cookieRow)
  const id = Number(cookieRow.id)
  const usage: CookieUsage[] = []
  for (const binding of Object.values(continuationState().bindings)) {
    if (binding.originalBasisCode === code || binding.originalBasisId === id) {
      usage.push({
        itemModule: binding.itemModule,
        itemId: binding.itemId,
        itemCode: binding.itemCode,
        role: '原依据',
      })
    }
    if (binding.currentBasisCode === code || binding.currentBasisId === id) {
      usage.push({
        itemModule: binding.itemModule,
        itemId: binding.itemId,
        itemCode: binding.itemCode,
        role: '续办依据',
      })
    }
  }
  return usage
}
