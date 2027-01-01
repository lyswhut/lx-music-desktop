const BACKOFF_MS = 5000
const MAX_BACKOFF_MS = 60000
export const MAX_PENDING = 1024

// 同一片段只保留最新累计值。数据库按 (day, start) 幂等更新，可重试未确认的写入。
export const createListeningWriter = (
  save: (entry: LX.Listening.Entry) => Promise<unknown>,
  removeAll: () => Promise<unknown>,
  retryDelay = 300,
  persist?: (entries: LX.Listening.Entry[]) => void,
) => {
  const pending = new Map<number, LX.Listening.Entry>()
  let writing: Promise<void> | null = null
  let clearing: Promise<void> | null = null
  let beforeClear: Set<LX.Listening.Entry> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let backoff = BACKOFF_MS
  let overflow = false
  let checkpointed = false

  // 正常写入不额外落盘。异常或退出时才暂存；清空中的旧记录不能在下次启动时复活。
  const checkpoint = (duringClear?: LX.Listening.Entry[]) => {
    if (!persist) return
    try {
      const entries = duringClear ?? [...pending.values()].filter(entry => !beforeClear?.has(entry))
      persist(entries)
      checkpointed = !!entries.length
    } catch (error) {
      console.error(error)
    }
  }

  const cancelRetry = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const drain = async() => {
    let retries = 0
    while (pending.size) {
      if (clearing) return
      const entry = pending.values().next().value!
      try {
        await save(entry)
        if (pending.get(entry.start) === entry) pending.delete(entry.start)
        retries = 0
        backoff = BACKOFF_MS
      } catch (error) {
        if (clearing) return
        if (++retries > 2) {
          checkpoint()
          timer = setTimeout(start, backoff)
          backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
          throw error
        }
        await new Promise(resolve => setTimeout(resolve, retries * retryDelay))
      }
    }
    if (!pending.size) {
      overflow = false
      if (checkpointed) checkpoint()
    }
  }

  const flush = async() => {
    do {
      if (clearing) await clearing
      if (!pending.size) return
      cancelRetry()
      writing ??= drain().finally(() => { writing = null })
      await writing
    } while (pending.size)
  }

  function start() {
    void flush().catch(console.error)
  }

  // 查询只等已发出的写入，不取消退避。写入失败时仍可读取上次成功保存的数据。
  const waitForWrites = async() => {
    if (writing) await writing.catch(() => {})
  }

  const enqueue = (entry: LX.Listening.Entry) => {
    const previous = pending.get(entry.start)
    if (previous && previous.ms >= entry.ms) return
    pending.set(entry.start, entry)
    if (pending.size > MAX_PENDING) {
      pending.delete(pending.keys().next().value!)
      if (!overflow) console.error('Listening queue full, dropping oldest unsaved segments')
      overflow = true
    }
    if (timer) checkpoint()
    else if (!writing && !clearing) start()
  }

  const restore = (entries: LX.Listening.Entry[]) => {
    if (!entries.length) return
    checkpointed = true
    for (const entry of entries) enqueue(entry)
  }

  const clear = async() => {
    if (clearing) return clearing
    cancelRetry()
    backoff = BACKOFF_MS
    // 等在途请求结束，删库前撤回旧恢复点。清空失败则恢复未确认的队列。
    const before = new Set(pending.values())
    beforeClear = before
    clearing = (async() => {
      await writing?.catch(() => {})
      persist?.([])
      await removeAll()
      for (const entry of before) {
        if (pending.get(entry.start) === entry) pending.delete(entry.start)
      }
    })().finally(() => {
      clearing = null
      beforeClear = null
      checkpoint()
      if (pending.size) start()
    })
    return clearing
  }

  return { enqueue, flush, waitForWrites, clear, restore, checkpoint }
}
