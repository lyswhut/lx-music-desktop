import { onBeforeUnmount, watch } from '@common/utils/vueTools'
import { parseListeningCheckpoint, validListeningEntry } from '@common/listening'
import { getCurrentTime, getDuration, getPlaybackRate, onTimeupdate, onSeekChange } from '@renderer/plugins/player'
import { musicInfo, playMusicInfo, isPlay } from '@renderer/store/player/state'
import { playbackRate } from '@renderer/store/player/playbackRate'
import { appSetting } from '@renderer/store/setting'
import { clearListening, saveListening } from '@renderer/utils/ipc'
import { createListeningTracker } from './listening'
import { createListeningWriter, MAX_PENDING } from './listeningWriter'

const checkpointKey = 'listening.pending.v1'
let revision = 0
export const getListeningRevision = () => revision

const writer = createListeningWriter(async entry => {
  await saveListening(entry)
  revision++
}, clearListening, 300, entries => {
  if (entries.length) localStorage.setItem(checkpointKey, JSON.stringify(entries))
  else localStorage.removeItem(checkpointKey)
})

let restored = false
let clearing: Promise<void> | null = null

// 清空等待期间同时保留原会话和从点击时刻开始的新会话。只缓存片段快照，不积压采样事件。
const createCapture = () => {
  const staged = new Map<number, LX.Listening.Entry>()
  const tracker = createListeningTracker(entry => {
    if (!validListeningEntry(entry)) return
    if (!afterClear) {
      writer.enqueue(entry)
      return
    }
    staged.set(entry.start, entry)
    if (staged.size > MAX_PENDING) staged.delete(staged.keys().next().value!)
  })
  return { ...tracker, staged }
}
let tracker = createCapture()
let afterClear: ReturnType<typeof createCapture> | null = null

// musicToggled 发出时 store 已经换成下一首，但 audio 仍是上一首。
let current: LX.Listening.Track | null = null
const sample = () => {
  if (!current) return
  const time = Date.now()
  const position = getCurrentTime()
  const duration = getDuration()
  const rate = getPlaybackRate()
  tracker.update(time, position, duration, rate, current)
  afterClear?.update(time, position, duration, rate, current)
}

const finishSegment = (action: 'pause' | 'reset' | 'flush') => {
  tracker[action]()
  afterClear?.[action]()
}

export const flushListening = async(mode: 'query' | 'export') => {
  sample()
  finishSegment('flush')
  if (clearing) await clearing
  if (mode == 'query') await writer.waitForWrites()
  else await writer.flush()
}

const clearHistory = async(deferred: string | null) => {
  const fresh = createCapture()
  afterClear = fresh
  try {
    sample()
    finishSegment('flush')
    await writer.clear()
    tracker = fresh
    revision++
  } catch (error) {
    if (deferred) localStorage.setItem(checkpointKey, deferred)
    throw error
  } finally {
    afterClear = null
    for (const entry of tracker.staged.values()) writer.enqueue(entry)
    tracker.staged.clear()
  }
}

export const clearListeningHistory = async() => {
  if (clearing) return clearing
  // 关闭记录时启动，恢复点尚未进入写入队列，清空失败也应保留。
  const deferred = restored ? null : localStorage.getItem(checkpointKey)
  clearing = clearHistory(deferred).finally(() => { clearing = null })
  return clearing
}

export default () => {
  const restore = () => {
    if (restored) return
    try {
      const raw = localStorage.getItem(checkpointKey)
      restored = true
      if (!raw) return
      const entries = parseListeningCheckpoint(raw, MAX_PENDING)
      if (entries.length) writer.restore(entries)
      else localStorage.removeItem(checkpointKey)
    } catch (error) {
      console.error(error)
    }
  }

  const begin = () => {
    const item = playMusicInfo.musicInfo
    if (!appSetting['player.recordListening'] || !musicInfo.id || !item) return
    const { name, singer, album } = musicInfo
    const { source } = 'progress' in item ? item.metadata.musicInfo : item
    current = { name, singer, album, source }
    sample()
  }
  const pause = () => {
    sample()
    current = null
    finishSegment('pause')
  }
  const reset = () => {
    sample()
    current = null
    finishSegment('reset')
  }
  const beforeSeek = () => {
    sample()
    finishSegment('pause')
  }
  const unload = () => {
    reset()
    if (restored) writer.checkpoint(afterClear ? [...afterClear.staged.values()] : undefined)
  }

  watch(() => appSetting['player.recordListening'], enabled => {
    if (!enabled) {
      reset()
      return
    }
    restore()
    if (isPlay.value) begin()
  }, { flush: 'sync', immediate: true })
  // 在播放器应用新倍速之前结算旧速率的尾段。
  watch(playbackRate, sample, { flush: 'sync' })
  const offTime = onTimeupdate(sample)
  const offSeek = onSeekChange(() => { finishSegment('pause') }, sample)
  const events = window.app_event
  const handlers = {
    play: begin,
    pause,
    setProgress: beforeSeek,
    musicToggled: reset,
    playerEnded: reset,
    error: pause,
    stop: reset,
  }
  const names = Object.keys(handlers) as Array<keyof typeof handlers>
  for (const event of names) events.on(event, handlers[event])
  window.addEventListener('beforeunload', unload)
  onBeforeUnmount(() => {
    offTime()
    offSeek()
    unload()
    for (const event of names) events.off(event, handlers[event])
    window.removeEventListener('beforeunload', unload)
  })
}
