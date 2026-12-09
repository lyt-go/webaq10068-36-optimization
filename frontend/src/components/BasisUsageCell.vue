<template>
  <!-- 依据方（Cookie 策略）：被哪些表单/重定向事项引用 -->
  <td class="usage-cell" :data-testid="`usage-${row.id}`">
    <template v-if="usage.length">
      <span
        v-for="item in usage"
        :key="`${item.itemModule}-${item.itemId}-${item.role}`"
        class="usage-chip"
        :data-testid="`usage-chip-${item.itemModule}-${item.itemId}`"
      >
        {{ moduleNameOf(item.itemModule) }}#{{ item.itemId }}·{{ item.role }}
      </span>
    </template>
    <span v-else class="muted">未被事项引用</span>
  </td>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { moduleMeta } from '@/api/local-service'
import { linkageRevision } from '@/data/continuation-store'
import type { EntryRow } from '@/data/types'
import { cookieUsage } from '@/features/cookie-usage'

const props = defineProps<{ moduleKey: string; row: EntryRow }>()
const usage = computed(() => {
  void linkageRevision.value
  return cookieUsage(props.row)
})

function moduleNameOf(key: string): string {
  try {
    return moduleMeta(key).name
  } catch {
    return key
  }
}
</script>
