<template>
  <div :class="$style.view" :style="{ colorScheme: dark ? 'dark' : 'light' }">
    <div :class="$style.toolbar">
      <button type="button" :class="{ [$style.active]: !details }" @click="show(false)">{{ t('listening__overview') }}</button>
      <button type="button" :class="{ [$style.active]: details }" @click="show(true)">{{ t('listening__detail') }}</button>
      <span :class="$style.spacer" />
      <base-selection :model-value="shortcut ?? year" :list="periods" item-key="id" item-name="label" @update:model-value="setPeriod($event)" />
      <div :class="$style.dates" @input="shortcut = null">
        <input v-model="from" type="date" :aria-label="t('listening__from')" @keydown.stop>
        <span>–</span>
        <input v-model="to" type="date" :aria-label="t('listening__to')" @keydown.stop>
      </div>
      <base-checkbox v-if="!details && !ranking" id="listening_include_events" v-model="includeEvents" :label="t('listening__include_events')" :disabled="exporting" />
      <base-btn v-if="!details && !ranking" min :disabled="!valid || !loaded || exporting || failed" @click="save">{{ t('listening__export') }}</base-btn>
      <button type="button" :aria-label="t('listening__refresh')" @click="load">
        <svg height="16" width="16" viewBox="0 0 24 24"><use xlink:href="#icon-refresh" /></svg>
      </button>
    </div>
    <div v-if="!valid" :class="$style.empty">{{ t('listening__invalid') }}</div>
    <button v-else-if="failed" type="button" :class="$style.empty" @click="load">{{ t('listening__error') }}</button>
    <div v-else-if="!loaded" :class="$style.empty">{{ t('loading') }}</div>
    <template v-else-if="details || ranking">
      <div :class="$style.filters">
        <button v-if="previousRank" type="button" @click="backToRanking">‹ {{ t('listening__back_rank') }}</button>
        <template v-if="ranking">
          <button type="button" @click="show(false)">‹ {{ t('back') }}</button>
          <button type="button" :class="{ [$style.active]: ranking == 'songs' }" @click="openRanking('songs')">{{ t('listening__songs') }}</button>
          <button type="button" :class="{ [$style.active]: ranking == 'artists' }" @click="openRanking('artists')">{{ t('listening__artists') }}</button>
        </template>
        <button v-if="filterLabel" :class="$style.chip" type="button" @click="show(true)">{{ filterLabel }} ×</button>
        <button v-if="day" type="button" @click="showDay">{{ t('listening__day_stats') }}</button>
        <input v-model="search" type="search" :placeholder="t('search')" :aria-label="t('search')" @input="offset = 0" @keydown.stop>
        <span :class="$style.spacer" />
        <button type="button" :disabled="pending || !offset" @click="offset -= LISTENING_PAGE_SIZE">{{ t('listening__prev') }}</button>
        <span v-if="rankPages > 1" :class="$style.pages">
          <input
            type="text" inputmode="numeric" :value="page" :size="String(rankPages).length" :disabled="pending"
            :aria-label="t('listening__jump')" @focus="selectPage" @keydown.stop
            @keydown.enter.prevent="jump" @keydown.esc.prevent="cancelJump" @blur="cancelJump"
          > / {{ rankPages }}
        </span>
        <span v-else>{{ page }}</span>
        <button type="button" :disabled="pending || !hasNext" @click="offset += LISTENING_PAGE_SIZE">{{ t('listening__next') }}</button>
      </div>
      <ListeningRanking
        v-if="ranking && result.ranking" :key="[ranking, offset, search, byPlays].join(':')"
        :kind="ranking" :page="result.ranking" :by-plays="byPlays" :duration="duration" :scroll="rankScroll"
        :pending="pending" @select="openRankDetails" @sort="sortRanking"
      />
      <div v-else :key="offset + ':' + search" class="scroll" :class="$style.content">
        <div v-if="!result.recent.length" :class="$style.empty">{{ t('listening__empty') }}</div>
        <div v-for="item in result.recent.slice(0, LISTENING_PAGE_SIZE)" :key="item.start" :class="$style.row">
          <small>{{ item.day }} &nbsp; {{ new Date(item.start + item.utcOffset * 60000).toISOString().slice(11, 16) }}</small>
          <span :title="item.name">{{ item.name }}</span>
          <span :title="item.singer">{{ item.singer }}</span>
          <small>{{ duration(item.ms) }}</small>
        </div>
      </div>
    </template>
    <div v-else class="scroll" :class="$style.content">
      <div :class="$style.total">
        <strong>{{ duration(result.total.ms) }}</strong>
        <span><small>{{ t('listening__days') }}</small>{{ number.format(result.total.days) }}</span>
        <span><small>{{ t('listening__tracks') }}</small>{{ number.format(result.total.songs) }}</span>
        <span :aria-label="t('listening__rule')"><small>{{ t('listening__play_count') }}</small>{{ number.format(result.total.plays) }}</span>
        <small v-if="!appSetting['player.recordListening']">{{ t('listening__off') }}</small>
      </div>
      <ListeningCalendar
        v-if="result.total.days" :from="from" :to="to" :days="result.days" :hours="result.hours" :duration="duration"
        @day="show(true, $event)" @hour="show(true, '', null, $event)" @period="setPeriod"
      />
      <div v-if="!result.total.days" :class="$style.empty">{{ t('listening__empty') }}</div>
      <div v-else :class="$style.columns">
        <section v-for="group in groups" :key="group.title">
          <h3>
            {{ group.title }}
            <span :class="$style.spacer" />
            <button v-if="group.tracks" type="button" @click="byPlays = !byPlays">{{ byPlays ? t('listening__plays') : t('listening__duration') }} ↓</button>
            <button v-if="group.items.length" type="button" @click="openRanking(group.tracks ? 'songs' : 'artists')">{{ t('listening__view_all') }} ›</button>
          </h3>
          <button v-for="(item, i) in group.items" :key="i" type="button" :class="$style.row" @click="show(true, '', { singer: item.singer, name: group.tracks ? item.label : undefined })">
            <i :class="$style.bar" :style="{ width: weight(item, group.items[0]) + '%' }" />
            <small>{{ i + 1 }}</small>
            <span>{{ item.label }} <small>{{ item.extra }}</small></span>
            <small>{{ byPlays ? item.plays : duration(item.ms) }}</small>
          </button>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from '@common/utils/vueTools'
import { useI18n } from '@renderer/plugins/i18n'
import { themeShouldUseDarkColors } from '@renderer/store'
import { appSetting } from '@renderer/store/setting'
import { findTheme, getThemes } from '@renderer/store/utils'
import { dialog } from '@renderer/plugins/Dialog'
import { exportListening } from '@renderer/utils/ipc'
import { flushListening } from '@renderer/core/useApp/usePlayer/useListening'
import { LISTENING_PAGE_SIZE } from '@common/listening'
import ListeningCalendar from './ListeningCalendar.vue'
import ListeningRanking from './ListeningRanking.vue'
import { hourLabel, useListeningQuery } from './useListeningQuery'

const t = useI18n()
const {
  from, to, day, hour, details, filter, search, offset, byPlays, valid, year, shortcut, periods,
  result, failed, loaded, pending, load, show, setPeriod,
  ranking, rankScroll, previousRank, openRanking, openRankDetails, backToRanking,
} = useListeningQuery()
const rankPages = computed(() => Math.ceil((result.value.ranking?.count ?? 0) / LISTENING_PAGE_SIZE))
const page = computed(() => offset.value / LISTENING_PAGE_SIZE + 1)
const selectPage = (event: Event) => {
  const input = event.target as HTMLInputElement
  input.select()
}
const cancelJump = (event: Event) => {
  const input = event.target as HTMLInputElement
  input.value = String(page.value)
  input.blur()
}
const jump = (event: Event) => {
  const input = event.target as HTMLInputElement
  const value = input.value.trim()
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > rankPages.value) {
    input.select()
    return
  }
  offset.value = (Number(value) - 1) * LISTENING_PAGE_SIZE
  cancelJump(event)
}
const hasNext = computed(() => ranking.value
  ? page.value < rankPages.value
  : result.value.recent.length > LISTENING_PAGE_SIZE)
const sortRanking = (plays: boolean) => {
  byPlays.value = plays
  offset.value = 0
}
const includeEvents = ref(false)
const filterLabel = computed(() => hour.value != null ? hourLabel(hour.value) : day.value || (filter.value?.name ?? filter.value?.singer))
const showDay = () => {
  shortcut.value = null
  from.value = to.value = day.value
  show(false)
}
const exporting = ref(false)
// 从听歌记录直接启动时，设置页尚未加载自定义主题列表。
const themes = shallowRef<LX.ThemeInfo>()
getThemes(info => { themes.value = info })
const dark = computed(() => {
  const id = appSetting['theme.id']
  const autoDark = id == 'auto' && themeShouldUseDarkColors.value
  const effectiveId = id == 'auto' ? appSetting[autoDark ? 'theme.darkId' : 'theme.lightId'] : id
  return (themes.value && findTheme(themes.value, effectiveId)?.isDark) ?? autoDark
})
const groups = computed(() => [
  { title: t('listening__songs'), tracks: true, items: result.value.songs.map(x => ({ ...x, label: x.name, extra: x.singer })) },
  { title: t('listening__artists'), tracks: false, items: result.value.artists.map(x => ({ ...x, label: x.singer, extra: '' })) },
])

const weight = (item: { ms: number, plays: number }, first: { ms: number, plays: number }) => {
  const key = byPlays.value ? 'plays' : 'ms'
  return item[key] * 100 / (first[key] || 1)
}

const number = computed(() => new Intl.NumberFormat(window.i18n.locale))
const duration = (ms: number) => {
  if (ms < 60000) return t('listening__seconds', { s: Math.floor(ms / 1000) })
  const minutes = Math.floor(ms / 60000)
  return minutes >= 60
    ? t('listening__hours', { h: Math.floor(minutes / 60), m: minutes % 60 })
    : t('listening__minutes', { m: minutes, s: Math.floor(ms / 1000) % 60 })
}

const save = async() => {
  const range = { from: from.value, to: to.value, includeEvents: includeEvents.value }
  exporting.value = true
  try {
    await flushListening('export')
    await exportListening(range)
  } catch {
    await dialog({ message: t('listening__export_error'), confirmButtonText: t('alert_button_text') })
  } finally {
    exporting.value = false
  }
}
</script>

<style lang="less" module>
@import '@renderer/assets/styles/layout.less';

.view {
  display: flex;
  flex-direction: column;
  color: var(--color-font);
  accent-color: var(--color-primary);
  caret-color: var(--color-primary);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  input, :where(button[type='button']) {
    border: 0;
    padding: 0;
    background: none;
    &:focus-visible { outline: 1px solid var(--color-primary); }
  }
  :where(button[type='button']) {
    color: inherit;
    font: inherit;
    cursor: pointer;
    &:disabled { opacity: .4; cursor: default; }
    &:enabled:hover, &.active { color: var(--color-primary-font); }
  }
}
.spacer { flex: auto; }
.toolbar, .filters, .row, .total, .columns h3 {
  display: flex;
  align-items: center;
  gap: 16px;
}
.toolbar, .filters, .columns h3 {
  flex: none;
  height: 42px;
  border-bottom: var(--color-list-header-border-bottom);
}
.toolbar {
  padding: 0 22px;
  gap: 12px;
  flex-wrap: wrap;
  height: auto;
  min-height: 42px;
  --selection-width: 112px;
  > button[type='button'] { min-height: 42px; }
  > button:last-child { display: flex; align-items: center; }
  .active { box-shadow: inset 0 -2px var(--color-primary); }
}
.dates {
  display: flex;
  align-items: center;
  gap: 5px;
  input {
    padding: 5px;
    border-radius: @form-radius;
    background: var(--color-primary-background);
    color: inherit;
    font: inherit;
    font-size: 13px;
    &:focus { box-shadow: inset 0 -1px var(--color-primary); }
  }
}
.content { overflow: auto; min-height: 0; padding: 0 22px 20px; }
.filters { margin: 0 22px; white-space: nowrap; }
.chip { max-width: 32%; .mixin-ellipsis-1(); }
.filters input { color: inherit; font: inherit; }
.filters > input { width: 32%; min-width: 60px; }
.pages input {
  background: var(--color-primary-background);
  padding: 3px 5px;
  border-radius: @form-radius;
  text-align: center;
}
.total {
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 22px;
  margin: 20px 0 15px;
  span { white-space: nowrap; }
  small { margin-right: 7px; font-size: 13px; opacity: .72; }
  strong { font-size: 26px; font-weight: 500; }
}
.columns {
  display: grid;
  grid-template-columns: 1.4fr 1fr;
  gap: 30px;
  section { min-width: 0; }
  h3 {
    justify-content: space-between;
    font-size: 15px;
    font-weight: 500;
    button { font-size: 12px; }
  }
}
.row {
  position: relative;
  height: 35px;
  width: 100%;
  text-align: left;
  &:hover { background-color: var(--color-primary-background-hover); }
  small { font-size: 12px; opacity: .7; }
  span {
    flex: 1;
    .mixin-ellipsis-1();
    small { margin-left: 10px; }
  }
}
.bar {
  position: absolute;
  bottom: 0;
  height: 2px;
  background: var(--color-primary-alpha-600);
  pointer-events: none;
}
.empty { padding: 42px 0; text-align: center; opacity: .7; }
</style>
