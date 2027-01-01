<template>
  <div :class="$style.toolbar">
    <div :class="$style.field">
      <svg width="14" height="14" viewBox="0 0 425 425"><use xlink:href="#icon-search-2" /></svg>
      <input
        ref="input" v-model="text" class="ignore-esc" :placeholder="$t('list__find')" :aria-label="$t('list__find')"
        @keydown="onKey" @contextmenu.prevent="paste"
      >
      <button v-if="text" :aria-label="$t('list__find_clear')" type="button" @click="clear">×</button>
    </div>
    <base-selection
      v-model="scope" :class="$style.scope" item-key="id" item-name="label"
      :list="[{ id: 'current', label: $t('list__find_current') }, { id: 'all', label: $t('list__find_all') }]"
    />
    <button type="button" :aria-label="$t('list__locate') + ' (Ctrl+L)'" :disabled="!playMusicInfo.musicInfo" @click="locate">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" />
        <path d="M12 0v5m0 14v5M0 12h5m14 0h5" />
      </svg>
      {{ $t('list__locate') }}
    </button>
  </div>
  <div v-if="message" role="status" :class="$style.info">{{ message }}</div>
  <div v-if="query" :class="$style.results">
    <div role="status" :class="$style.info">
      {{ loading ? $t('loading') : results.length ? $t('list__find_count', { count: results.length }) : $t('list__find_none') }}
    </div>
    <base-virtualized-list
      v-if="results.length" ref="resultList" v-slot="{ item, index }" :list="results" key-name="key"
      :item-height="rowHeight" container-class="scroll"
    >
      <div
        :class="[$style.row, selected == index && $style.selected]" :aria-label="item.fields.join(' · ')"
        @mousemove="selected = index" @click="choose(item, $event)"
      >
        <span :class="$style.number">{{ item.index + 1 }}</span>
        <span v-for="(value, field) in item.fields" :key="field" :class="field == 0 && $style.name">
          <template v-for="(piece, i) in highlight(value)" :key="i">
            <strong v-if="i % 2">{{ piece }}</strong><template v-else>{{ piece }}</template>
          </template>
        </span>
        <span v-if="item.listName" :aria-label="item.listName" :class="$style.origin">{{ item.listName }}</span>
        <span v-else :class="$style.source">{{ item.source }}</span>
      </div>
    </base-virtualized-list>
  </div>
</template>

<script setup>
import useSearch from '../useSearch'

const props = defineProps({
  listId: { type: String, required: true },
  list: { type: Array, required: true },
  rowHeight: { type: Number, required: true },
})
const emit = defineEmits(['searching'])
const {
  input, text, query, scope, selected, results, loading, message, clear, locate, choose, onKey, paste, resultList, playMusicInfo,
} = useSearch(props, emit)
defineExpose({ clear })

const highlight = value => {
  const i = value.toLowerCase().indexOf(query.value.toLowerCase())
  return i < 0 ? [value] : [value.slice(0, i), value.slice(i, i + query.value.length), value.slice(i + query.value.length)]
}
</script>

<style lang="less" module>
@import '@renderer/assets/styles/layout.less';

.toolbar {
  display: flex;
  align-items: center;
  flex: none;
  gap: 8px;
  margin: 0 12px 5px;
  font-size: 13px;
  color: var(--color-button-font);
  button {
    display: flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
    background: transparent;
    border: none;
    border-radius: @form-radius;
    color: inherit;
    font-size: inherit;
    padding: 0 7px;
    height: 26px;
    cursor: pointer;
    &:hover:enabled { background: var(--color-button-background-hover); }
    &:disabled { opacity: .45; cursor: default; }
  }
}
.field {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  padding-left: 8px;
  border-radius: @form-radius;
  height: @height-toolbar * .52;
  background: var(--color-primary-light-300-alpha-700);
  &:focus-within { box-shadow: inset 0 0 0 1px var(--color-primary); }
  input {
    flex: 1;
    min-width: 0;
    padding: 0 7px;
    border: none;
    outline: none;
    color: inherit;
    background: transparent;
    font-size: inherit;
    &::placeholder { color: inherit; opacity: .8; }
  }
  button { font-size: 18px; }
}
.scope { --selection-width: 8em; flex: none; }
.info {
  font-size: 13px;
  color: var(--color-font-label);
  padding: 8px 12px;
}
.results {
  min-height: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
}
.row {
  height: 100%;
  display: flex;
  align-items: center;
  cursor: pointer;
  font-size: 14px;
  padding: 0 12px;
  gap: 12px;
  &.selected { background: var(--color-button-background-hover); }
  span {
    flex: 1;
    .mixin-ellipsis-1();
    &.number { flex: 0 0 3.5em; text-align: center; opacity: .65; }
    &.name { flex: 1.5; }
    &.origin { color: var(--color-button-font); }
    &.source { flex: 0 0 3em; opacity: .65; }
  }
  strong { color: var(--color-primary); font-weight: bold; }
}
</style>
