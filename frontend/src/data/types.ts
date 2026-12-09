/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

/** Cookie 策略与表单提交 / 重定向链之间的办理依据关联配置。 */
export type LinkageMeta = {
  /** basis = Cookie 策略（依据方）；item = 使用依据的事项方 */
  role: 'basis' | 'item'
  /** 依据方模块 key（固定 cookie） */
  basisModule?: string
  /** 依据方上作为策略编号的字段（稿件标识，COOK-XXXX） */
  basisCodeField?: string
  /** 事项方上作为事项编号的字段 */
  itemCodeField?: string
  /** 事项方的原办理动作（表单=确认提交，重定向=追踪跳转） */
  completionAction?: string
  /** 撤回后续办入口动作名（仅用于界面文案与 testid） */
  continueLabel?: string
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  linkage?: LinkageMeta | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
  /** 新建记录的编号（登记动作返回） */
  id?: number
  /** 幂等命中已有回执时携带的回执号 */
  receiptNo?: string
  /** 是否为重复提交命中的既有有效回执 */
  duplicated?: boolean
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** 一笔办理回执：原次确认、撤回后的续办、替代依据追踪都各留一笔。 */
export type PolicyReceipt = {
  receiptNo: string
  /** original=表单原次确认；continuation=撤回后用替代依据续办；tracking=重定向追踪 */
  kind: 'original' | 'continuation' | 'tracking'
  action: string
  itemModule: 'form' | 'redirect'
  itemId: number
  itemCode: string
  basisModule: 'cookie'
  basisId: number
  basisCode: string
  /** 办理当时依据策略的状态（必须为已确认） */
  basisStatusAtUse: string
  /** 同一事项内的回执序号，从 1 开始 */
  seq: number
  /** 幂等键：同事项 + 同续办类型 + 同依据编号，重复提交只保留一笔 */
  idempotencyKey: string
  createdAt: string
  createdAtLabel: string
  note: string
}

/** 事项与 Cookie 依据之间的归属绑定；原依据归属永久保留。 */
export type PolicyBinding = {
  itemModule: 'form' | 'redirect'
  itemId: number
  itemCode: string
  /** 最初采用的策略（撤回后仍保留，不改归属） */
  originalBasisId: number
  originalBasisCode: string
  boundAt: string
  /** 最近一次续办采用的替代依据 */
  currentBasisId?: number
  currentBasisCode?: string
  updatedAt?: string
}

export type ContinuationState = {
  version: 1
  bindings: Record<string, PolicyBinding>
  receipts: Record<string, PolicyReceipt[]>
  seq: number
}

/** 办理链路弹窗状态：records=办理记录，continue=续办，bind=关联依据。 */
export type LinkageDialogState = {
  kind: 'records' | 'continue' | 'bind'
  row: EntryRow
}
