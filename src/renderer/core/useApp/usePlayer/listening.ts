export const localDay = (date: Date) => {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

// 按本地日历移动，夏令时切换日不一定有 24 小时。
export const recentListeningRange = (today: Date, days: number) => {
  const first = new Date(today)
  first.setDate(first.getDate() - days + 1)
  return { from: localDay(first), to: localDay(today) }
}

const MAX_SAMPLE_GAP = 5000
const CLOCK_TOLERANCE = 100
const SAVE_INTERVAL = 5000
const PLAY_THRESHOLD = 30000
const PLAY_FRACTION = 0.8

interface Sample {
  time: number
  position: number
  // 同一播放段内由音频进度推算的时间，保留小数和短时抖动，不跨暂停、跳转或卡顿补时。
  mediaTime: number
}

interface PlaybackInterval {
  start: number
  end: number
  progress: number
}

const getInterval = (prev: Sample, next: Sample, rate: number): PlaybackInterval | null => {
  const wall = next.time - prev.time
  const progress = (next.position - prev.position) * 1000
  const media = progress / rate
  if (wall <= 0 || wall > MAX_SAMPLE_GAP || media <= 0 || media > wall + CLOCK_TOLERANCE) return null

  // 逐次 min(wall, media) 会单向累积误差。改用连续段内的累计进度，
  // 不超过实际经过的时间。进度明显落后则视作缓冲，重新对齐。
  const projected = prev.mediaTime + media
  if (projected < next.time - CLOCK_TOLERANCE) {
    return { start: next.time - Math.round(Math.min(media, wall)), end: next.time, progress }
  }
  next.mediaTime = Math.min(projected, next.time + CLOCK_TOLERANCE)
  const start = Math.min(prev.time, Math.round(prev.mediaTime))
  const end = Math.min(next.time, Math.round(next.mediaTime))
  return { start, end, progress }
}

export const createListeningTracker = (save: (entry: LX.Listening.Entry) => void) => {
  let entry: LX.Listening.Entry | null = null
  let last: Sample | null = null
  let session: number | null = null
  let elapsed = 0
  let playedMs = 0
  let queuedMs = 0
  let counted = false

  const flush = () => {
    if (!entry || queuedMs == entry.ms) return
    save({ ...entry })
    queuedMs = entry.ms
  }

  const pause = () => {
    flush()
    last = entry = null
    queuedMs = 0
  }

  const reset = () => {
    pause()
    elapsed = playedMs = 0
    session = null
    counted = false
  }

  const record = ({ start, end, progress }: PlaybackInterval, duration: number, track: LX.Listening.Track) => {
    const interval = end - start
    if (!interval) return
    session ??= start
    while (start < end) {
      const date = new Date(start)
      const utcOffset = -date.getTimezoneOffset()
      const hourStart = Math.floor((start + utcOffset * 60000) / 3600000) * 3600000 - utcOffset * 60000
      const until = Math.min(end, hourStart + 3600000)
      if (!entry || entry.utcOffset != utcOffset || entry.start < hourStart || start != entry.end) {
        flush()
        entry = { ...track, day: localDay(date), session, start, end: until, utcOffset, duration, ms: 0, plays: 0 }
        queuedMs = 0
      }
      if (duration) entry.duration = duration
      entry.end = until
      elapsed += until - start
      playedMs += progress * (until - start) / interval
      entry.ms += until - start
      if (!counted && (elapsed >= PLAY_THRESHOLD || (entry.duration > 0 && Math.round(playedMs) >= entry.duration * PLAY_FRACTION))) {
        counted = true
        entry.plays = 1
        flush()
      } else if (entry.ms - queuedMs >= SAVE_INTERVAL) flush()
      start = until
    }
  }

  // position、duration 为音频秒数，时间戳与存储单位为毫秒。
  const update = (time: number, position: number, duration: number, rate: number, track: LX.Listening.Track) => {
    if (!track.name || !Number.isSafeInteger(time) || !Number.isFinite(position) || position < 0 || !Number.isFinite(rate) || rate <= 0) {
      pause()
      return
    }
    const prev = last
    if (prev && prev.position == position && time >= prev.time && time - prev.time < CLOCK_TOLERANCE) return
    const next = { time, position, mediaTime: time }
    if (prev) {
      const interval = getInterval(prev, next, rate)
      if (interval) record(interval, duration > 0 && Number.isFinite(duration) ? Math.round(duration * 1000) : 0, track)
      else pause()
    }
    last = next
  }
  return { update, pause, reset, flush }
}
