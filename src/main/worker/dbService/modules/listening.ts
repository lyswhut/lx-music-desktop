import { LISTENING_PAGE_SIZE } from '@common/listening'
import { writeListeningExport } from './listeningExport'
import { getDB } from '../db'

// 每个数据库连接复用写入语句。每次提交的是同一播放片段的累计时长，而不是增量。
const prepareSave = (db: ReturnType<typeof getDB>) => db.prepare<LX.Listening.Entry>(`
  INSERT INTO listening (day, session, start, end, utcOffset, duration, name, singer, album, source, ms, plays)
  VALUES (@day, @session, @start, @end, @utcOffset, @duration, @name, @singer, @album, @source, @ms, @plays)
  ON CONFLICT(day, start) DO UPDATE SET end = excluded.end, ms = excluded.ms, plays = excluded.plays,
    duration = excluded.duration
  WHERE excluded.ms > listening.ms
`)
let statement: ReturnType<typeof prepareSave> | undefined

export const saveListening = (entry: LX.Listening.Entry) => {
  const db = getDB()
  if (statement?.database !== db) statement = prepareSave(db)
  statement.run(entry)
}

export const clearListening = () => {
  getDB().prepare('DELETE FROM listening').run()
}

// 利用 (day, start) 主键逐年向前查，避免每次搜索和翻页都扫描所有年份的记录。
const getYears = () => {
  const previous = getDB().prepare<[string], { day: string }>('SELECT day FROM listening WHERE day <= ? ORDER BY day DESC LIMIT 1')
  const years: number[] = []
  let before = '9999-12-31'
  for (let row = previous.get(before); row && row.day.length == 10; row = previous.get(before)) {
    const year = row.day.slice(0, 4)
    years.push(Number(year))
    // 年份是同年所有日期的短前缀，排序在 01-01 之前。
    before = year
  }
  return years
}

// 片段按本地整点拆分。与导出一致，用播放时保存的偏移量及最后一毫秒判定小时。
const localHour = '((("end" - 1 + utcOffset * 60000) % 86400000 + 86400000) % 86400000) / 3600000'

const rankOrder = (byPlays: boolean) => byPlays ? 'plays DESC, ms DESC' : 'ms DESC, plays DESC'

// 在汇总、排名之后搜索，命中第 51 名时仍显示 51。仅把当前页发给渲染进程。
const getRanking = ({ from, to, ranking, byPlays, search, offset }: LX.Listening.Query) => {
  const songs = ranking == 'songs'
  const rows = getDB().prepare<Record<string, string | number>, LX.Listening.RankRow & { count: number }>(`
    WITH grouped AS (
      SELECT ${songs ? 'name' : 'NULL'} AS name, singer, sum(ms) AS ms, sum(plays) AS plays,
        count(DISTINCT day) AS days, min(start) AS firstStart
      FROM listening WHERE day BETWEEN @from AND @to ${songs ? '' : "AND singer != ''"}
      GROUP BY ${songs ? 'name, singer' : 'singer'}
    ), ranked AS (
      SELECT *, row_number() OVER (ORDER BY ${rankOrder(byPlays)}, firstStart, name, singer) AS rank FROM grouped
    )
    SELECT rank, name, singer, ms, plays, days, count(*) OVER () AS count FROM ranked
    WHERE @search = '' OR instr(lower(coalesce(name || ' ', '') || singer), lower(@search)) > 0
    ORDER BY rank LIMIT ${LISTENING_PAGE_SIZE} OFFSET @offset
  `).all({ from, to, search, offset })
  return {
    count: rows[0]?.count ?? 0,
    rows: rows.map(({ rank, name, singer, ms, plays, days }) => ({ rank, name, singer, ms, plays, days })),
  }
}

export const getListening = (query: LX.Listening.Query): LX.Listening.Result => {
  const { from, to, day, hour, details, filter, byPlays, offset, search } = query
  const db = getDB()
  const range = [from, to]
  const order = rankOrder(byPlays)
  const years = getYears()
  const empty = { years, days: [], hours: [], songs: [], artists: [], total: { ms: 0, plays: 0, days: 0, songs: 0 }, recent: [] }
  if (query.ranking) return { ...empty, ranking: getRanking(query) }
  if (details) {
    const recent = db.prepare<Record<string, string | number | null>, LX.Listening.Result['recent'][number]>(`
      SELECT day, min(start) AS start, utcOffset, name, singer, sum(ms) AS ms, sum(plays) AS plays FROM listening
      WHERE day BETWEEN @from AND @to
        AND (@hour IS NULL OR ${localHour} = @hour)
        AND (@name IS NULL OR name = @name) AND (@singer IS NULL OR singer = @singer)
        AND (@search = '' OR instr(lower(name || ' ' || singer), lower(@search)) > 0)
      GROUP BY day, session ORDER BY day DESC, start DESC LIMIT ${LISTENING_PAGE_SIZE + 1} OFFSET @offset
    `).all({ from: day || from, to: day || to, hour: hour ?? null, name: filter?.name ?? null, singer: filter?.singer ?? null, search, offset })
    return { ...empty, recent }
  }
  const days = db.prepare<string[], LX.Listening.Result['days'][number]>(`
    SELECT day, sum(ms) AS ms, sum(plays) AS plays FROM listening WHERE day BETWEEN ? AND ? GROUP BY day
  `).all(...range)
  const hours = from == to ? db.prepare<[string], LX.Listening.Result['hours'][number]>(`
    SELECT ${localHour} AS hour, sum(ms) AS ms, sum(plays) AS plays FROM listening WHERE day = ? GROUP BY hour ORDER BY hour
  `).all(from) : []
  // 窗口计数发生在分组之后、LIMIT 之前，与排行共用同一套歌曲去重规则。
  const ranked = db.prepare<string[], LX.Listening.Result['songs'][number] & { count: number }>(`
    SELECT name, singer, sum(ms) AS ms, sum(plays) AS plays, count(*) OVER () AS count FROM listening
    WHERE day BETWEEN ? AND ? GROUP BY name, singer ORDER BY ${order}, min(start), name, singer LIMIT 10
  `).all(...range)
  const artists = db.prepare<string[], LX.Listening.Result['artists'][number]>(`
    SELECT singer, sum(ms) AS ms, sum(plays) AS plays FROM listening
    WHERE day BETWEEN ? AND ? AND singer != '' GROUP BY singer ORDER BY ${order}, min(start), singer LIMIT 10
  `).all(...range)
  const songs = ranked.map(({ name, singer, ms, plays }) => ({ name, singer, ms, plays }))
  const total = { ms: 0, plays: 0, days: days.length, songs: ranked[0]?.count ?? 0 }
  for (const row of days) {
    total.ms += row.ms
    total.plays += row.plays
  }
  return { years, days, hours, songs, artists, total, recent: [] }
}

export const exportListening = (range: LX.Listening.ExportOptions, filePath: string) => {
  const rows = getDB().prepare<string[], LX.Listening.Entry>(`
    SELECT * FROM listening WHERE day BETWEEN ? AND ? ORDER BY start
  `).iterate(range.from, range.to)
  writeListeningExport(filePath, range, rows)
}
