export interface ShuffleSnapshot {
  remaining: string[]
  played: string[]
  failed: string[]
  skipped: string[]
  current: string | null
}

const validIds = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.every(id => typeof id == 'string')

const shuffle = (ids: string[], last: string | null) => {
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = ids[i]
    ids[i] = ids[j]
    ids[j] = tmp
  }
  if (ids.length > 1 && ids[0] === last) {
    const j = 1 + Math.floor(Math.random() * (ids.length - 1))
    ids[0] = ids[j]
    ids[j] = last
  }
  return ids
}

// Only IDs are stored. History is separate from the round and never supplies the next draw.
export class ShuffleQueue {
  private remaining = new Set<string>()
  private readonly played = new Set<string>()
  private readonly failed = new Set<string>()
  private eligible = new Set<string>()
  private readonly skipped = new Set<string>()
  private history: string[] = []
  private preview: string[] | null = null
  current: string | null = null

  constructor(data?: Partial<ShuffleSnapshot>) {
    if (!data || !validIds(data.remaining) || !validIds(data.played) || !validIds(data.failed)) return
    this.played = new Set(data.played)
    this.remaining = new Set(data.remaining.filter(id => !this.played.has(id)))
    this.failed = new Set(data.failed.filter(id => this.played.has(id)))
    if (validIds(data.skipped)) this.skipped = new Set(data.skipped.filter(id => this.played.has(id) && !this.failed.has(id)))
    if (typeof data.current == 'string') this.current = data.current
  }

  snapshot(): ShuffleSnapshot {
    return { remaining: [...this.remaining], played: [...this.played], failed: [...this.failed], skipped: [...this.skipped], current: this.current }
  }

  get progress() {
    let failed = 0
    for (const id of this.failed) if (this.eligible.has(id)) failed++
    let skipped = 0
    for (const id of this.skipped) if (this.eligible.has(id)) skipped++
    const remaining = this.remaining.size
    return { remaining, played: this.eligible.size - remaining - failed - skipped, failed, skipped }
  }

  // Preserve the order of outstanding draws when tracks are added, removed or reordered.
  sync(ids: Set<string>, eligible: Set<string> = ids) {
    this.eligible = eligible
    this.preview = null
    for (const id of this.played) {
      if (!ids.has(id)) {
        this.played.delete(id)
        this.failed.delete(id)
        this.skipped.delete(id)
      }
    }
    this.history = this.history.filter(id => eligible.has(id))
    if (this.current && !ids.has(this.current)) this.current = null
    const pending = [...this.remaining].filter(id => eligible.has(id))
    const additions = [...eligible].filter(id => !this.played.has(id) && !this.remaining.has(id))
    if (!additions.length) {
      this.remaining = new Set(pending)
      return
    }
    if (!pending.length) shuffle(additions, this.current)
    else {
      // Choose slots for new tracks without repeatedly splicing a large list.
      shuffle(additions, null)
      const merged: string[] = []
      let i = 0
      while (i < pending.length || additions.length) {
        const takeNew = Math.random() * (pending.length - i + additions.length) < additions.length
        merged.push(takeNew ? additions.pop()! : pending[i++])
      }
      this.remaining = new Set(merged)
      return
    }
    this.remaining = new Set(additions)
  }

  reset(current: string | null = null) {
    this.played.clear()
    this.failed.clear()
    this.skipped.clear()
    this.history = []
    this.preview = null
    this.current = null
    this.remaining = new Set(shuffle([...this.eligible], current))
    if (current) this.select(current)
  }

  // Preloading may peek repeatedly. Only a committed next operation starts a new round.
  next(commit: boolean): string | null {
    if (!this.eligible.size) return null
    if (this.remaining.size) return this.remaining.values().next().value!
    if (this.progress.failed == this.eligible.size) return null
    this.preview ??= shuffle([...this.eligible], this.current)
    const id = this.preview[0]
    if (commit) {
      this.remaining = new Set(this.preview)
      this.preview = null
      this.played.clear()
      this.failed.clear()
      this.skipped.clear()
    }
    return id
  }

  select(id: string) {
    if (this.current && this.current != id && this.eligible.has(this.current) && !this.failed.has(this.current)) {
      this.history.push(this.current)
      if (this.history.length > this.eligible.size) this.history.shift()
    }
    this.preview = null
    this.current = id
    this.remaining.delete(id)
    this.played.add(id)
  }

  previous() {
    while (this.history.length) {
      const id = this.history.pop()!
      if (this.eligible.has(id) && !this.failed.has(id) && id != this.current) {
        this.current = null
        return id
      }
    }
    return null
  }

  setSkipped(id: string, skipped: boolean) {
    if (!this.played.has(id) || this.failed.has(id) || this.skipped.has(id) == skipped) return false
    if (skipped) this.skipped.add(id)
    else this.skipped.delete(id)
    return true
  }

  setFailed(id: string, failed: boolean) {
    if (!this.played.has(id) || this.failed.has(id) == failed) return false
    if (failed) {
      this.skipped.delete(id)
      this.failed.add(id)
    } else this.failed.delete(id)
    return true
  }
}
