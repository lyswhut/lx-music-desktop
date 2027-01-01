declare namespace LX.Listening {
  interface Track {
    name: string
    singer: string
    album: string
    source: string
  }

  interface Entry extends Track {
    day: string
    session: number
    start: number
    end: number
    utcOffset: number
    duration: number
    ms: number
    plays: number
  }

  interface Range {
    from: string
    to: string
  }

  interface ExportOptions extends Range {
    includeEvents: boolean
  }

  type Ranking = 'songs' | 'artists'

  interface RankRow {
    rank: number
    name: string | null
    singer: string
    days: number
    ms: number
    plays: number
  }

  interface Query extends Range {
    ranking?: Ranking
    day: string
    hour?: number
    details: boolean
    filter: { singer: string, name?: string } | null
    byPlays: boolean
    offset: number
    search: string
  }

  interface Result {
    ranking?: { rows: RankRow[], count: number }
    years: number[]
    days: Array<Pick<Entry, 'day' | 'ms' | 'plays'>>
    hours: Array<{ hour: number, ms: number, plays: number }>
    songs: Array<Pick<Entry, 'name' | 'singer' | 'ms' | 'plays'>>
    artists: Array<Pick<Entry, 'singer' | 'ms' | 'plays'>>
    total: { ms: number, plays: number, days: number, songs: number }
    recent: Array<Pick<Entry, 'day' | 'start' | 'utcOffset' | 'name' | 'singer' | 'ms' | 'plays'>>
  }
}
