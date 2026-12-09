<template>
  <!-- 事项方（表单/重定向）：原依据、续办依据与回执摘要 + 办理入口 -->
  <td class="linkage-cell" :data-testid="`linkage-${row.id}`">
    <template v-if="view">
      <div class="basis-line">
        <span
          class="basis-code"
          :class="view.withdrawn ? 'basis-invalid' : 'basis-ok'"
          :data-testid="`basis-${row.id}`"
        >
          原依据 {{ view.binding?.originalBasisCode ?? '未关联' }} · {{ view.originalBasisStatus }}
        </span>
      </div>
      <div v-if="view.binding?.currentBasisCode" class="basis-line">
        <span class="basis-code basis-replacement" :data-testid="`current-basis-${row.id}`">
          续办依据 {{ view.binding.currentBasisCode }} · {{ view.currentBasis?.status ?? '—' }}
        </span>
      </div>
      <div class="receipt-line">
        <span
          v-for="receipt in view.receipts"
          :key="receipt.receiptNo"
          class="receipt-chip"
          :data-testid="`receipt-chip-${receipt.receiptNo}`"
          :title="`${kindLabel(receipt.kind)}：${receipt.basisCode}`"
        >
          {{ kindLabel(receipt.kind) }} {{ receipt.receiptNo }}（{{ receipt.basisCode }}）
        </span>
        <span v-if="!view.receipts.length" class="muted">暂无回执</span>
      </div>
      <div class="linkage-actions">
        <button class="link" type="button" :data-testid="`records-${moduleKey}-${row.id}`" @click="emit('open', { kind: 'records', row })">
          办理记录
        </button>
        <button
          v-if="view.binding"
          class="link continue-link"
          type="button"
          :data-testid="`continue-${moduleKey}-${row.id}`"
          @click="emit('open', { kind: 'continue', row })"
        >
          {{ linkageMeta?.continueLabel ?? '续办' }}
        </button>
        <button
          v-else
          class="link"
          type="button"
          :data-testid="`bind-${moduleKey}-${row.id}`"
          @click="emit('open', { kind: 'bind', row })"
        >
          关联依据
        </button>
      </div>
    </template>
    <span v-else class="muted">—</span>
  </td>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { moduleMeta } from '@/api/local-service'
import { linkageRevision } from '@/data/continuation-store'
import type { EntryRow, PolicyReceipt } from '@/data/types'
import { linkageView, type LinkageView } from '@/features/policy-continuation'

const props = defineProps<{ moduleKey: string; row: EntryRow }>()
const emit = defineEmits<{
  (event: 'open', payload: { kind: 'records' | 'continue' | 'bind'; row: EntryRow }): void
}>()

const meta = moduleMeta(props.moduleKey)
const linkageMeta = meta.linkage ?? null
const view = computed<LinkageView | null>(() => {
  void linkageRevision.value
  return linkageView(props.moduleKey, props.row)
})

function kindLabel(kind: PolicyReceipt['kind']): string {
  if (kind === 'original') return '原次确认'
  if (kind === 'continuation') return '续办回执'
  return '追踪回执'
}
</script>
