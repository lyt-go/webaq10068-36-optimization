<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <div v-if="notice" class="notice-bar" :class="noticeKind" data-testid="action-notice" role="status">
      <span>{{ notice }}</span>
      <button class="notice-close" type="button" aria-label="关闭提示" data-testid="notice-close" @click="notice = ''">×</button>
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th v-if="isItemLinkage">办理依据与回执</th>
          <th v-if="isBasisModule">关联事项</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td><span class="status-pill" :data-status="String(row.status)">{{ row.status }}</span></td>
          <ItemLinkageCell
            v-if="linkageHydrated && isItemLinkage"
            :module-key="meta.key"
            :row="row"
            @open="openLinkageDialog"
          />
          <BasisUsageCell
            v-else-if="linkageHydrated && isBasisModule"
            :module-key="meta.key"
            :row="row"
          />
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 3 + (isItemLinkage || isBasisModule ? 1 : 0)" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <label v-if="isItemLinkage" class="create-field">
          <span>关联 Cookie 策略（办理依据；建立后原归属不再更改）</span>
          <select v-model="createBasisCode" data-testid="create-basis-select">
            <option value="">暂不关联（可稍后在办理记录中关联）</option>
            <option
              v-for="option in basisOptions"
              :key="option.code"
              :value="option.code"
              :data-testid="`create-basis-option-${option.code}`"
            >
              {{ option.code }}（{{ option.status }}）{{ option.scope ? ` · ${option.scope}` : '' }}
            </option>
          </select>
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <LinkageDialogs
      v-if="linkageDialog"
      :module-key="meta.key"
      :dialog="linkageDialog"
      @close="linkageDialog = null"
      @changed="reload"
      @open="linkageDialog = $event"
    />

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text" data-testid="page-error">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow, LinkageDialogState } from '@/data/types'

// 撤回续办的单元格与弹窗是独立异步块：Cookie 页首屏表格与确认按钮
// 不依赖这套办理链路代码，需要时（或打开弹窗时）才加载。
// Cookie 页的「关联事项」列使用只依赖绑定存储的轻量单元格，
// 不会把完整续办引擎带进 Cookie 首屏。
const ItemLinkageCell = defineAsyncComponent(() => import('@/components/ItemLinkageCell.vue'))
const BasisUsageCell = defineAsyncComponent(() => import('@/components/BasisUsageCell.vue'))
const LinkageDialogs = defineAsyncComponent(() => import('@/components/LinkageDialogs.vue'))

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const linkageMeta = meta.linkage ?? null
const isItemLinkage = linkageMeta?.role === 'item'
const isBasisModule = linkageMeta?.role === 'basis'

const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const notice = ref('')
const noticeKind = ref<'info' | 'ok'>('info')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const createBasisCode = ref('')
const basisOptions = ref<{ code: string; status: string; scope: string }[]>([])
const linkageDialog = ref<LinkageDialogState | null>(null)
// 依据/回执列属于首屏表格的增强列：等首帧记录与确认按钮落屏后再挂载，
// 使其异步块不计入「第一屏记录和确认按钮出现」时点的关键 JS。
const linkageHydrated = ref(false)

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function openLinkageDialog(payload: LinkageDialogState) {
  linkageDialog.value = payload
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

async function loadBasisOptions() {
  if (!isItemLinkage) return
  const payload = await listEntries('cookie')
  basisOptions.value = payload.items
    .map((row) => ({
      code: String(row['稿件标识'] ?? '').trim(),
      status: String(row.status),
      scope: String(row['站点范围'] ?? ''),
    }))
    .filter((option) => option.code !== '')
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  createBasisCode.value = ''
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    if (isItemLinkage && createBasisCode.value && typeof result.id === 'number') {
      // 关联逻辑按需加载，不进入首屏关键块。
      const { attachBinding } = await import('@/features/policy-continuation')
      const attach = attachBinding(meta.key as 'form' | 'redirect', result.id, createBasisCode.value)
      if (!attach.ok) throw new Error(attach.message)
      noticeKind.value = 'ok'
      notice.value = `已登记${meta.entity} #${result.id}，并关联原依据 ${createBasisCode.value}`
    }
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  notice.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    noticeKind.value = result.duplicated ? 'info' : 'ok'
    notice.value = result.message
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(async () => {
  await reload()
  await loadBasisOptions()
  requestAnimationFrame(() => {
    requestAnimationFrame(() => { linkageHydrated.value = true })
  })
})
</script>
