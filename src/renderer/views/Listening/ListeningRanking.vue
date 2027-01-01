<template>
  <div :class="$style.ranking" :aria-busy="pending">
    <div :class="[$style.grid, $style.header]">
      <span>#</span>
      <span>{{ kind == 'songs' ? t('listening__songs') : t('listening__artists') }} ({{ page.count }})</span>
      <span>{{ t('listening__days') }}</span>
      <button type="button" :class="{ [$style.selected]: !byPlays }" @click="emit('sort', false)">{{ t('listening__time') }}{{ byPlays ? '' : ' ↓' }}</button>
      <button type="button" :class="{ [$style.selected]: byPlays }" @click="emit('sort', true)">{{ t('listening__play_count') }}{{ byPlays ? ' ↓' : '' }}</button>
    </div>
    <div ref="list" class="scroll" :class="$style.list">
      <div v-if="!page.rows.length" :class="$style.empty">{{ t('listening__no_matches') }}</div>
      <button
        v-for="row in page.rows" :key="row.rank" type="button" :class="$style.grid"
        :disabled="pending" @click="emit('select', row, list?.scrollTop ?? 0)"
      >
        <small>{{ row.rank }}</small>
        <span :aria-label="row.name && row.singer ? row.name + ' – ' + row.singer : row.name ?? row.singer">
          {{ row.name ?? row.singer }} <small v-if="row.name">{{ row.singer }}</small>
        </span>
        <span>{{ row.days }}</span>
        <span :class="{ [$style.selected]: !byPlays }">{{ duration(row.ms) }}</span>
        <span :class="{ [$style.selected]: byPlays }">{{ row.plays }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from '@common/utils/vueTools'
import { useI18n } from '@renderer/plugins/i18n'

const t = useI18n()
const props = defineProps<{
  kind: LX.Listening.Ranking
  page: { count: number, rows: LX.Listening.RankRow[] }
  byPlays: boolean
  duration: (ms: number) => string
  scroll: number
  pending: boolean
}>()
const emit = defineEmits<{
  (event: 'select', row: LX.Listening.RankRow, scroll: number): void
  (event: 'sort', byPlays: boolean): void
}>()
const list = ref<HTMLDivElement>()
onMounted(() => {
  if (list.value) list.value.scrollTop = props.scroll
})
</script>

<style lang="less" module>
@import '@renderer/assets/styles/layout.less';

.ranking {
  display: flex;
  flex-direction: column;
  min-height: 0;
  .selected { color: var(--color-primary-font); }
}
.grid {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr) 16% 19% 15%;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  height: 36px;
  text-align: left;
  white-space: nowrap;
  > :nth-child(n + 3) { text-align: right; font-size: 13px; }
  > :nth-child(2) { .mixin-ellipsis-1(); }
  small { opacity: .66; font-size: 12px; }
  span small { margin-left: 10px; }
}
.header {
  flex: none;
  width: auto;
  margin: 0 22px;
  border-bottom: var(--color-list-header-border-bottom);
  font-size: 13px;
}
.list {
  overflow: auto;
  min-height: 0;
  padding: 0 22px 20px;
  button:enabled:hover { background: var(--color-primary-background-hover); }
}
.empty { padding-top: 42px; text-align: center; opacity: .7; }
</style>
