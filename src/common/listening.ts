export const LISTENING_PAGE_SIZE = 50

const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) == date

export const validListeningRange = ({ from, to }: LX.Listening.Range) => validDate(from) && validDate(to) && from <= to

// 恢复缓存属于外部输入。坏片段应单独跳过，避免一直占据写入队首。
export const validListeningEntry = (entry: LX.Listening.Entry) => {
  if (!entry || typeof entry.day != 'string' || !validDate(entry.day)) return false
  const { start, end, session, ms, duration, plays, utcOffset, name, singer, album, source } = entry
  if (![start, end, session, ms, duration, utcOffset].every(Number.isSafeInteger) ||
    ms <= 0 || ms > end - start || duration < 0 || Math.abs(utcOffset) > 840 || (plays !== 0 && plays !== 1)) return false
  const local = start + utcOffset * 60000
  const midnight = Date.parse(entry.day)
  return local >= midnight && local < midnight + 86400000 &&
    Math.floor(local / 3600000) == Math.floor((end - 1 + utcOffset * 60000) / 3600000) &&
    !!name && [name, singer, album, source].every(value => typeof value == 'string')
}

export const parseListeningCheckpoint = (raw: string, limit: number): LX.Listening.Entry[] => {
  try {
    const entries = JSON.parse(raw)
    if (Array.isArray(entries)) return entries.slice(-limit).filter(validListeningEntry)
  } catch {}
  return []
}

export const validListeningQuery = (query: LX.Listening.Query) => {
  const { day, from, to, hour, offset, ranking } = query
  if (!validListeningRange(query) || !Number.isSafeInteger(offset) || offset < 0) return false
  if (ranking != null) {
    if (ranking != 'songs' && ranking != 'artists') return false
    if (query.details || query.filter != null || day || hour != null || typeof query.search != 'string') return false
  }
  if (day && (!validDate(day) || day < from || day > to)) return false
  return hour == null || (from == to && Number.isInteger(hour) && hour >= 0 && hour < 24)
}
