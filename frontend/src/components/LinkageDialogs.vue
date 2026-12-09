<template>
  <!-- 办理记录：原次确认 + 各笔续办/追踪回执，重开后仍可查回 -->
  <div
    v-if="dialog.kind === 'records' && row"
    class="modal-backdrop"
    data-testid="records-modal"
    @click.self="emit('close')"
  >
    <div class="modal records-modal" role="dialog" aria-label="办理记录">
      <h3>办理链路 · {{ meta.name }} #{{ row.id }}</h3>
      <p class="drawer-code" data-testid="records-item-code">{{ itemCodeText(row) }}</p>
      <template v-if="recordsView">
        <section class="link-section">
          <h4>原次归属与确认</h4>
          <p class="link-line">
            原依据策略编号：
            <strong data-testid="records-original-basis">{{ recordsView.binding?.originalBasisCode ?? '未关联' }}</strong>
            <span class="status-pill" :data-status="recordsView.originalBasisStatus">{{ recordsView.originalBasisStatus }}</span>
          </p>
          <article
            v-if="recordsView.originalReceipt"
            class="receipt-card"
            :data-testid="`receipt-${recordsView.originalReceipt.receiptNo}`"
          >
            <header>
              <strong>{{ kindLabel(recordsView.originalReceipt.kind) }}</strong>
              <span class="receipt-no">{{ recordsView.originalReceipt.receiptNo }}</span>
            </header>
            <p>动作：{{ recordsView.originalReceipt.action }} ｜ 时间：{{ recordsView.originalReceipt.createdAtLabel }}</p>
            <p>当时采用策略：<strong data-testid="records-original-receipt-basis">{{ recordsView.originalReceipt.basisCode }}</strong>（办理时状态：{{ recordsView.originalReceipt.basisStatusAtUse }}）</p>
            <p class="receipt-note">{{ recordsView.originalReceipt.note }}</p>
          </article>
          <p v-else class="muted">原次确认回执尚未生成。</p>
        </section>

        <section class="link-section">
          <h4>续办 / 追踪回执（{{ otherReceipts.length }} 笔，重复提交只保留有效一份）</h4>
          <article
            v-for="receipt in otherReceipts"
            :key="receipt.receiptNo"
            class="receipt-card"
            :data-testid="`receipt-${receipt.receiptNo}`"
          >
            <header>
              <strong>{{ kindLabel(receipt.kind) }}</strong>
              <span class="receipt-no">{{ receipt.receiptNo }}</span>
            </header>
            <p>动作：{{ receipt.action }} ｜ 事项：{{ receipt.itemCode }} ｜ 时间：{{ receipt.createdAtLabel }}</p>
            <p>采用替代策略编号：<strong data-testid="receipt-basis-code">{{ receipt.basisCode }}</strong>（办理时状态：{{ receipt.basisStatusAtUse }}）</p>
            <p class="receipt-note">{{ receipt.note }}</p>
          </article>
          <p v-if="!otherReceipts.length" class="muted">暂无撤回后的新回执。</p>
        </section>

        <div class="page-actions">
          <button class="btn primary" data-testid="records-continue" type="button" @click="openContinue">
            {{ recordsView.spec.entryLabel }}
          </button>
          <button v-if="!recordsView.binding" class="btn" data-testid="records-bind" type="button" @click="openBind">
            关联 Cookie 依据
          </button>
          <button class="btn" type="button" data-testid="records-close" @click="emit('close')">关闭</button>
        </div>
      </template>
    </div>
  </div>

  <!-- 撤回后续办：先可凭原策略尝试，再选已确认替代策略完成实际续办 -->
  <div v-else-if="dialog.kind === 'continue' && row" class="modal-backdrop" data-testid="continue-modal">
    <form class="modal continue-modal" @submit.prevent="submitContinue">
      <h3>{{ continueTitle }}</h3>
      <div class="continue-context" data-testid="continue-context">
        <p>同一原事项编号：<strong>{{ itemCodeText(row) }}</strong>（记录 #{{ row.id }}，不更换事项）</p>
        <p v-if="continueView?.originalReceipt">
          原次确认保留：回执 {{ continueView.originalReceipt.receiptNo }}，
          当时采用策略 <strong>{{ continueView.originalReceipt.basisCode }}</strong>
          （{{ continueView.originalReceipt.createdAtLabel }}）
        </p>
        <p>
          原依据 {{ continueView?.binding?.originalBasisCode ?? '未关联' }} 当前状态：
          <span class="status-pill" :data-status="continueView?.originalBasisStatus ?? ''">{{ continueView?.originalBasisStatus ?? '—' }}</span>
        </p>
      </div>
      <label class="create-field">
        <span>本次办理采用的 Cookie 策略（必须是「已确认」的有效依据；选择已撤回原依据会被拒绝）</span>
        <select v-model="continueBasisCode" data-testid="continue-basis-select">
          <option
            v-for="option in basisOptions"
            :key="option.code"
            :value="option.code"
            :data-testid="`continue-basis-option-${option.code}`"
          >
            {{ option.code }}（{{ option.status }}）{{ option.scope ? ` · ${option.scope}` : '' }}
          </option>
        </select>
      </label>
      <p
        v-if="continueMessage"
        class="continue-message"
        :class="continueOk ? 'ok-text' : 'error-text'"
        data-testid="continue-message"
      >{{ continueMessage }}</p>
      <div v-if="continueReceipt" class="continue-success" data-testid="continue-success">
        有效回执 {{ continueReceipt.receiptNo }} 已留存，采用策略编号
        <strong data-testid="continue-receipt-basis">{{ continueReceipt.basisCode }}</strong>
      </div>
      <div class="page-actions">
        <button class="btn" type="button" data-testid="continue-cancel" @click="emit('close')">
          {{ continueReceipt ? '关闭' : '取消' }}
        </button>
        <button class="btn primary" type="submit" data-testid="continue-submit" :disabled="continuing">
          {{ continuing ? '提交中…' : '提交续办' }}
        </button>
      </div>
    </form>
  </div>

  <!-- 未关联事项的补关联 -->
  <div v-else-if="dialog.kind === 'bind' && row" class="modal-backdrop" data-testid="bind-modal">
    <form class="modal" @submit.prevent="submitBind">
      <h3>关联 Cookie 依据 · {{ meta.name }} #{{ row.id }}</h3>
      <label class="create-field">
        <span>选择最初采用的 Cookie 策略（关联后原归属固定）</span>
        <select v-model="bindBasisCode" data-testid="bind-basis-select">
          <option value="">请选择</option>
          <option
            v-for="option in basisOptions"
            :key="option.code"
            :value="option.code"
            :data-testid="`bind-basis-option-${option.code}`"
          >
            {{ option.code }}（{{ option.status }}）
          </option>
        </select>
      </label>
      <p v-if="bindMessage" class="continue-message error-text" data-testid="bind-message">{{ bindMessage }}</p>
      <div class="page-actions">
        <button class="btn" type="button" @click="emit('close')">取消</button>
        <button class="btn primary" type="submit" data-testid="bind-submit">保存关联</button>
      </div>
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import { listEntries, moduleMeta } from '@/api/local-service'
import type { EntryRow, LinkageDialogState, PolicyReceipt } from '@/data/types'
import {
  attachBinding,
  linkageView,
  submitContinuation,
  type LinkageView,
} from '@/features/policy-continuation'

const props = defineProps<{ moduleKey: string; dialog: LinkageDialogState }>()
const emit = defineEmits<{
  (event: 'close'): void
  (event: 'changed'): void
  (event: 'open', payload: LinkageDialogState): void
}>()

const meta = moduleMeta(props.moduleKey)
const row = computed<EntryRow | null>(() => props.dialog.row ?? null)

const basisOptions = ref<{ code: string; status: string; scope: string }[]>([])
const tick = ref(0)
const continueBasisCode = ref('')
const continueMessage = ref('')
const continueOk = ref(false)
const continueReceipt = ref<PolicyReceipt | null>(null)
const continuing = ref(false)
const bindBasisCode = ref('')
const bindMessage = ref('')

async function loadBasisOptions() {
  const payload = await listEntries('cookie')
  basisOptions.value = payload.items
    .map((item) => ({
      code: String(item['稿件标识'] ?? '').trim(),
      status: String(item.status),
      scope: String(item['站点范围'] ?? ''),
    }))
    .filter((option) => option.code !== '')
}

function kindLabel(kind: PolicyReceipt['kind']): string {
  if (kind === 'original') return '原次确认'
  if (kind === 'continuation') return '续办回执'
  return '追踪回执'
}

function itemCodeText(item: EntryRow): string {
  const field = meta.linkage?.itemCodeField
  return field ? `${field}：${String(item[field] ?? '—')}` : `记录编号：${item.id}`
}

const recordsView = computed<LinkageView | null>(() => {
  void tick.value
  if (!row.value) return null
  return linkageView(props.moduleKey, row.value)
})

const continueView = computed<LinkageView | null>(() => {
  void tick.value
  if (!row.value) return null
  return linkageView(props.moduleKey, row.value)
})

const otherReceipts = computed<PolicyReceipt[]>(() =>
  (recordsView.value?.receipts ?? []).filter((item) => item.kind !== 'original'),
)

const continueTitle = computed(() => {
  if (props.moduleKey === 'form') return '表单撤回后续办（同一原事项）'
  if (props.moduleKey === 'redirect') return '重定向链替代依据追踪'
  return '撤回后续办'
})

function resetContinueForm() {
  continueMessage.value = ''
  continueOk.value = false
  continueReceipt.value = null
  const view = row.value ? linkageView(props.moduleKey, row.value) : null
  continueBasisCode.value = view?.binding?.originalBasisCode ?? basisOptions.value[0]?.code ?? ''
}

function resetBindForm() {
  bindMessage.value = ''
  const view = row.value ? linkageView(props.moduleKey, row.value) : null
  bindBasisCode.value = view?.binding?.originalBasisCode ?? basisOptions.value[0]?.code ?? ''
}

watch(
  () => props.dialog,
  async () => {
    await loadBasisOptions()
    if (props.dialog.kind === 'continue') resetContinueForm()
    if (props.dialog.kind === 'bind') resetBindForm()
  },
  { immediate: true },
)

onMounted(loadBasisOptions)

function openContinue() {
  if (row.value) emit('open', { kind: 'continue', row: row.value })
}

function openBind() {
  if (row.value) emit('open', { kind: 'bind', row: row.value })
}

async function submitContinue() {
  if (!row.value) return
  continuing.value = true
  continueMessage.value = ''
  try {
    const outcome = submitContinuation(props.moduleKey, row.value, continueBasisCode.value)
    continueOk.value = outcome.ok
    continueMessage.value = outcome.message
    if (outcome.ok && outcome.receipt) continueReceipt.value = outcome.receipt
    tick.value += 1
    emit('changed')
  } catch (error) {
    continueOk.value = false
    continueMessage.value = error instanceof Error ? error.message : '续办失败'
  } finally {
    continuing.value = false
  }
}

async function submitBind() {
  if (!row.value) return
  bindMessage.value = ''
  const result = attachBinding(props.moduleKey as 'form' | 'redirect', Number(row.value.id), bindBasisCode.value)
  if (!result.ok) {
    bindMessage.value = result.message
    return
  }
  tick.value += 1
  emit('changed')
  emit('close')
}
</script>
