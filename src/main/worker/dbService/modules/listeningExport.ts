import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

type ListeningEvent = Omit<LX.Listening.Entry, 'day' | 'name' | 'singer'> & { songId: number }

interface Totals {
  ms: number
  plays: number
}

const add = <T extends Totals>(target: T, row: Totals) => {
  target.ms += row.ms
  target.plays += row.plays
}

const bucket = <K, T>(map: Map<K, T>, key: K, create: () => T) => {
  let item = map.get(key)
  if (!item) {
    item = create()
    map.set(key, item)
  }
  return item
}

const totals = () => ({ ms: 0, plays: 0 })
const byTime = (a: Totals, b: Totals) => b.ms - a.ms || b.plays - a.plays
const byPlays = (a: Totals, b: Totals) => b.plays - a.plays || b.ms - a.ms

interface Song extends Totals {
  id: number
  name: string
  singer: string
  days: Set<string>
}

// rows 按开始时间升序。只导出白名单字段，文件路径、播放地址及 LX 内部 ID 不进入 JSON。
export const buildListeningExport = (range: LX.Listening.Range, rows: Iterable<LX.Listening.Entry>, onEvent?: (event: ListeningEvent) => void) => {
  const songs = new Map<string, Song>()
  const artists = new Map<string, Totals>()
  const albums = new Map<string, Totals & { singer: string, album: string }>()
  const sources = new Map<string, Totals>()
  const days = new Map<string, Totals>()
  const months = new Map<string, Totals>()
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, ...totals() }))
  const weekdays = Array.from({ length: 7 }, (_, weekday) => ({ weekday, ...totals() }))
  const total = totals()
  const sessions = onEvent ? new Map<number, number>() : null
  let latestNight: { localTime: string, timestamp: number, utcOffset: number, songId: number } | null = null
  let latestClock = -1

  for (const row of rows) {
    const { name, singer, album, source, day, start, end, utcOffset, ms, plays } = row
    const song = bucket(songs, JSON.stringify([name, singer]), () => ({
      id: songs.size + 1, name, singer, days: new Set<string>(), ...totals(),
    }))
    song.days.add(day)
    add(total, row)
    add(song, row)
    if (singer) add(bucket(artists, singer, totals), row)
    if (album) add(bucket(albums, JSON.stringify([singer, album]), () => ({ singer, album, ...totals() })), row)
    add(bucket(sources, source, totals), row)
    add(bucket(days, day, totals), row)
    add(bucket(months, day.slice(0, 7), totals), row)
    // end 为开区间，跨整点的播放已在记录时拆分。
    const local = new Date(end - 1 + utcOffset * 60000)
    const hour = local.getUTCHours()
    add(hours[hour], row)
    add(weekdays[local.getUTCDay()], row)
    if (hour >= 22 || hour < 6) {
      const clock = ((hour + 2) % 24 * 60 + local.getUTCMinutes()) * 60000 + local.getUTCSeconds() * 1000 + local.getUTCMilliseconds()
      if (clock >= latestClock) {
        latestClock = clock
        latestNight = { localTime: local.toISOString().slice(0, -1), timestamp: end - 1, utcOffset, songId: song.id }
      }
    }
    if (onEvent && sessions) {
      const session = bucket(sessions, row.session, () => sessions.size + 1)
      onEvent({ session, songId: song.id, album, source, duration: row.duration, start, end, utcOffset, ms, plays })
    }
  }

  const playlist = Array.from(songs.values(), ({ days, ...song }) => ({ ...song, days: days.size })).sort(byTime)
  const daily = Array.from(days, ([day, stats]) => ({ day, ...stats })).sort((a, b) => a.day.localeCompare(b.day))
  let streak = 0
  let longestStreak = 0
  let previous = 0
  for (const { day } of daily) {
    const date = Date.parse(day)
    streak = date - previous == 86400000 ? streak + 1 : 1
    longestStreak = Math.max(longestStreak, streak)
    previous = date
  }
  return {
    schemaVersion: 1,
    range: { from: range.from, to: range.to },
    includesEvents: !!onEvent,
    rules: {
      dates: 'Inclusive local dates at playback. UTC timestamps and durations in ms; utcOffset in minutes east of UTC. Sunday = 0.',
      plays: 'Once per session after 30s of listening time or 80% of track duration in played audio, excluding seeks. Shorter listens still add time.',
      playlist: 'Grouped by name and singer, ranked by listening time. Favorite ranked by plays then time. Ties use first appearance.',
      latestNight: 'Latest local clock time in [22:00, 06:00), after midnight ranks later. Null if none.',
      events: onEvent ? 'Segments split on pauses, seeks and local hour boundaries. End exclusive. Join songId to playlist.id. Sum ms, not end - start.' : undefined,
    },
    summary: {
      ...total,
      activeDays: days.size,
      songs: songs.size,
      artists: artists.size,
      longestStreak,
      busiestDay: [...daily].sort(byTime)[0] ?? null,
      longestSong: playlist[0] ?? null,
      favoriteSong: total.plays ? [...playlist].sort(byPlays)[0] : null,
      latestNight,
    },
    taste: {
      repeatedSongs: playlist.filter(song => song.plays > 1).length,
      artists: Array.from(artists, ([singer, stats]) => ({ singer, ...stats })).sort(byTime),
      albums: [...albums.values()].sort(byTime),
      sources: Array.from(sources, ([source, stats]) => ({ source, ...stats })).sort(byTime),
      hours,
      weekdays,
    },
    playlist,
    monthly: Array.from(months, ([month, stats]) => ({ month, ...stats })),
    daily,
  }
}

// 在数据库工作线程内同步遍历，避免在 SQLite 游标打开期间交错执行写入。
const writeJSON = (fd: number, options: LX.Listening.ExportOptions, rows: Iterable<LX.Listening.Entry>) => {
  if (!options.includeEvents) {
    writeFileSync(fd, JSON.stringify(buildListeningExport(options, rows)))
    return
  }
  let chunk = '{"events":['
  let separator = ''
  const stats = buildListeningExport(options, rows, event => {
    chunk += separator + JSON.stringify(event)
    separator = ','
    if (chunk.length >= 64 * 1024) {
      writeFileSync(fd, chunk)
      chunk = ''
    }
  })
  writeFileSync(fd, chunk + '],')
  writeFileSync(fd, JSON.stringify(stats).slice(1))
}

// 临时文件与目标同目录，写入失败时保留原文件。
export const writeListeningExport = (filePath: string, options: LX.Listening.ExportOptions, rows: Iterable<LX.Listening.Entry>) => {
  const temp = join(dirname(filePath), `.lx-${randomUUID()}.tmp`)
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeJSON(fd, options, rows)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, filePath)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}
