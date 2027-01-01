<template>
  <div v-if="progress" :class="$style.progress">
    <svg width="16" height="16" viewBox="0 0 24 24"><use xlink:href="#icon-list-shuffle" /></svg>
    <span>{{ $t('list__shuffle_progress', progress) }}</span>
    <span v-if="progress.skipped">{{ $t('list__shuffle_skipped', progress) }}</span>
    <span v-if="progress.failed">{{ $t('list__shuffle_failed', progress) }}</span>
    <div :class="$style.meter"><div :style="{ width: percent + '%' }" /></div>
    <button type="button" :disabled="!total" @click="reshuffle(listId)">{{ $t('list__reshuffle') }}</button>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { appSetting } from '@renderer/store/setting'
import { shuffleProgress, reshuffle } from '@renderer/core/player/shuffle'

const props = defineProps({
  listId: { type: String, required: true },
  list: { type: Array, required: true },
})
const progress = computed(() => appSetting['player.togglePlayMethod'] == 'shuffle' && props.list.length
  ? shuffleProgress(props.listId) : null)
const total = computed(() => progress.value ? progress.value.played + progress.value.remaining + progress.value.failed + progress.value.skipped : 0)
const percent = computed(() => total.value ? 100 * (1 - progress.value.remaining / total.value) : 0)
</script>

<style lang="less" module>
@import '@renderer/assets/styles/layout.less';

.progress {
  display: flex;
  align-items: center;
  flex: none;
  flex-wrap: wrap;
  gap: 8px;
  margin: 5px 12px;
  color: var(--color-button-font);
  font-size: 12px;
  button {
    background: transparent;
    border: none;
    border-radius: @form-radius;
    color: inherit;
    font-size: inherit;
    padding: 0 7px;
    height: 22px;
    cursor: pointer;
    &:hover:enabled { background: var(--color-button-background-hover); }
    &:disabled { opacity: .45; cursor: default; }
  }
}
.meter {
  flex: 1;
  height: 3px;
  background: var(--color-primary-light-300-alpha-700);
  div { height: 100%; background: var(--color-primary); }
}
</style>
