<template>
  <div v-if="bars.length" :class="$style.daily">
    <button
      v-for="item in bars" :key="item.key" type="button" :disabled="!item.ms"
      :aria-label="item.tip" @click="item.hour == null ? emit('day', item.key) : emit('hour', item.hour)"
    >
      <i v-if="item.ms" :style="{ height: item.height + '%' }" />
      <small>{{ item.label }}</small>
    </button>
  </div>
  <section v-for="calendar in calendars" :key="calendar.year">
    <button v-if="calendars.length > 1" type="button" :class="$style.year" @click="emit('period', calendar.year)">{{ calendar.year }}</button>
    <div :class="$style.calendar">
      <button
        v-for="(cell, i) in calendar.cells" :key="cell.day" type="button" :disabled="!cell.ms"
        :style="{ gridRowStart: i ? undefined : calendar.first, opacity: cell.opacity }"
        :aria-label="cell.tip" @click="emit('day', cell.day)"
      />
    </div>
    <div :class="$style.months">
      <button v-for="(label, i) in months" :key="i" type="button" @click="emit('period', calendar.year, i + 1)">{{ label }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from '@common/utils/vueTools'
import { localDay } from '@renderer/core/useApp/usePlayer/listening'
import { useI18n } from '@renderer/plugins/i18n'
import { hourLabel } from './useListeningQuery'

const t = useI18n()
const props = defineProps<{
  from: string
  to: string
  days: LX.Listening.Result['days']
  hours: LX.Listening.Result['hours']
  duration: (ms: number) => string
}>()
const emit = defineEmits<{
  (event: 'day', day: string): void
  (event: 'hour', hour: number): void
  (event: 'period', year: number, month?: number): void
}>()

const months = computed(() => {
  const format = new Intl.DateTimeFormat(window.i18n.locale, { month: 'short' })
  const year = new Date().getFullYear()
  return Array.from({ length: 12 }, (_, i) => format.format(new Date(year, i)))
})

type Day = LX.Listening.Result['days'][number]
type Hour = LX.Listening.Result['hours'][number]
interface Bar {
  key: string
  hour?: number
  ms: number
  height: number
  label: string
  tip: string
}
const values = computed(() => new Map<string, Day>(props.days.map((row: Day) => [row.day, row])))
const highest = (rows: Array<Day | Hour>) => rows.reduce((max, row) => Math.max(max, row.ms), 1)
const peak = computed(() => highest(props.days))
const tooltip = (label: string, row?: { ms: number, plays: number }) =>
  row ? `${label}\n${props.duration(row.ms)} · ${t('listening__play_count')} ${row.plays}` : label

// 单日按小时，短区间按天展开。
const bars = computed<Bar[]>(() => {
  const length = (Date.parse(props.to) - Date.parse(props.from)) / 86400000 + 1
  if (length == 1) {
    const hours = new Map<number, Hour>(props.hours.map((row: Hour) => [row.hour, row]))
    const max = highest(props.hours)
    return Array.from({ length: 24 }, (_, hour) => {
      const row = hours.get(hour)
      const ms = row?.ms ?? 0
      const key = hourLabel(hour)
      const label = hour % 2 ? '' : key.slice(0, 5)
      return { key, hour, ms, label, height: ms * 100 / max, tip: tooltip(key, row) }
    })
  }
  if (length > 62 || length < 2) return []
  return Array.from({ length }, (_, i) => {
    const day = new Date(Date.parse(props.from) + i * 86400000).toISOString().slice(0, 10)
    const row = values.value.get(day)
    const ms = row?.ms ?? 0
    const label = length <= 12 ? day.slice(5) : i % Math.ceil(length / 16) ? '' : day.slice(8)
    return { key: day, ms, label, height: ms * 100 / peak.value, tip: tooltip(day, row) }
  })
})

const calendars = computed(() => {
  if (bars.value.length) return []
  const activeYears = new Set<number>(props.days.map((row: Day) => Number(row.day.slice(0, 4))))
  return [...activeYears].map(year => {
    const cells = []
    const date = new Date(year, 0, 1)
    const first = (date.getDay() + 6) % 7 + 1
    while (date.getFullYear() == year) {
      const day = localDay(date)
      const row = values.value.get(day)
      const ms = row?.ms ?? 0
      const outside = day < props.from || day > props.to
      cells.push({ day, ms, tip: tooltip(day, row), opacity: outside ? 0.03 : ms ? 0.25 + 0.75 * Math.sqrt(ms / peak.value) : 0.09 })
      date.setDate(date.getDate() + 1)
    }
    return { year, first, cells }
  })
})
</script>

<style lang="less" module>
.year { margin-bottom: 8px; }
.calendar {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  grid-template-rows: repeat(7, 1fr);
  gap: 3px;
  button {
    aspect-ratio: 1;
    width: 100%;
    min-width: 0;
    border-radius: 2px;
    background-color: var(--color-primary);
    &:disabled { background-color: var(--color-font); }
    &:enabled:hover { outline: 1px solid var(--color-font); }
  }
}
.daily {
  display: flex;
  height: 112px;
  margin: 0 0 34px;
  border-bottom: var(--color-list-header-border-bottom);
  button {
    flex: 1;
    position: relative;
    min-width: 0;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    &:enabled:hover { background: var(--color-primary-background-hover); }
  }
  i {
    width: 65%;
    max-width: 36px;
    min-height: 2px;
    pointer-events: none;
    border-radius: 2px 2px 0 0;
    background: var(--color-primary-alpha-300);
  }
  small { position: absolute; top: 100%; padding-top: 6px; font-size: 12px; white-space: nowrap; pointer-events: none; }
}
.months {
  display: flex;
  align-items: center;
  margin: 7px 0 14px;
  button { flex: 1; text-align: left; font-size: 12px; }
}
</style>
