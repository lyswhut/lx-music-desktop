import { computed, ref, shallowRef, watch, onBeforeUnmount } from '@common/utils/vueTools'
import { validListeningRange } from '@common/listening'
import { useI18n } from '@renderer/plugins/i18n'
import { getListening } from '@renderer/utils/ipc'
import { flushListening, getListeningRevision } from '@renderer/core/useApp/usePlayer/useListening'
import { localDay, recentListeningRange } from '@renderer/core/useApp/usePlayer/listening'

const shortcuts = { today: 1, week: 7, month: 30 }
type Shortcut = keyof typeof shortcuts

const clock = (hour: number) => String(hour).padStart(2, '0') + ':00'
export const hourLabel = (hour: number) => clock(hour) + '–' + clock(hour + 1)

export const useListeningQuery = () => {
  const t = useI18n()
  const currentYear = ref(new Date().getFullYear())
  const from = ref(currentYear.value + '-01-01')
  const to = ref(currentYear.value + '-12-31')
  const shortcut = ref<Shortcut | null>(null)
  const valid = computed(() => validListeningRange({ from: from.value, to: to.value }))
  const day = ref('')
  const hour = ref<number>()
  const filter = shallowRef<LX.Listening.Query['filter']>(null)
  const search = ref('')
  const offset = ref(0)
  const details = ref(false)
  const ranking = ref<LX.Listening.Ranking>()
  const previousRank = shallowRef<{ ranking: LX.Listening.Ranking, search: string, offset: number, scroll: number }>()
  const rankScroll = ref(0)
  const byPlays = ref(false)
  const failed = ref(false)
  const loaded = ref(false)
  const pending = ref(false)
  const result = shallowRef<LX.Listening.Result>({
    total: { days: 0, songs: 0, ms: 0, plays: 0 },
    days: [],
    hours: [],
    artists: [],
    songs: [],
    years: [],
    recent: [],
  })
  const year = computed(() => {
    const y = Number(from.value.slice(0, 4))
    return from.value == y + '-01-01' && to.value == y + '-12-31' ? y : 0
  })
  const periods = computed(() => {
    const ids = new Set([currentYear.value, ...result.value.years])
    if (year.value) ids.add(year.value)
    const list: Array<{ id: number | Shortcut, label: string }> = [
      { id: 'today', label: t('listening__today') },
      { id: 'week', label: t('listening__week') },
      { id: 'month', label: t('listening__month') },
      ...[...ids].map(id => ({ id, label: String(id) })),
    ]
    if (!year.value && !shortcut.value) list.unshift({ id: 0, label: t('listening__custom') })
    return list
  })

  const query = computed<LX.Listening.Query>(() => ({
    from: from.value,
    to: to.value,
    day: day.value,
    hour: hour.value,
    details: details.value,
    ranking: ranking.value,
    filter: filter.value,
    search: search.value.trim(),
    offset: offset.value,
    byPlays: byPlays.value,
  }))

  let request = 0
  let loadedRevision = -1
  const load = async() => {
    const id = ++request
    failed.value = false
    if (!valid.value) {
      pending.value = false
      return
    }
    pending.value = true
    try {
      await flushListening('query')
      if (request != id) return
      const revision = getListeningRevision()
      const data = await getListening(query.value)
      if (request == id) {
        if (data.ranking && !data.ranking.rows.length && offset.value) {
          offset.value = 0
          return
        }
        result.value = data
        loadedRevision = revision
        loaded.value = true
      }
    } catch {
      if (request == id) failed.value = true
    } finally {
      if (request == id) pending.value = false
    }
  }
  const show = (showDetails: boolean, date = '', selected: LX.Listening.Query['filter'] = null, selectedHour?: number) => {
    ranking.value = undefined
    previousRank.value = undefined
    rankScroll.value = 0
    details.value = showDetails
    day.value = date
    hour.value = selectedHour
    filter.value = selected
    search.value = ''
    offset.value = 0
  }
  const openRanking = (kind: LX.Listening.Ranking) => {
    show(false)
    ranking.value = kind
  }
  const openRankDetails = (row: LX.Listening.RankRow, scroll: number) => {
    if (!ranking.value || pending.value) return
    const back = { ranking: ranking.value, search: search.value, offset: offset.value, scroll }
    show(true, '', { name: row.name ?? undefined, singer: row.singer })
    previousRank.value = back
  }
  const backToRanking = () => {
    const back = previousRank.value
    if (!back) return
    openRanking(back.ranking)
    search.value = back.search
    offset.value = back.offset
    rankScroll.value = back.scroll
  }
  const setPeriod = (y: number | Shortcut, m = 0) => {
    if (!y) return
    if (typeof y == 'string') {
      shortcut.value = y
      const range = recentListeningRange(new Date(), shortcuts[y])
      from.value = range.from
      to.value = range.to
      return
    }
    shortcut.value = null
    from.value = m ? localDay(new Date(y, m - 1, 1)) : y + '-01-01'
    to.value = m ? localDay(new Date(y, m, 0)) : y + '-12-31'
  }
  watch([from, to], () => {
    if (ranking.value) openRanking(ranking.value)
    else show(details.value)
  })
  watch(query, (next, prev, onCleanup) => {
    // 修改条件时立即作废上一次查询，不等输入防抖结束。
    request++
    const changedView = next.details != prev.details || next.ranking != prev.ranking || next.from != prev.from || next.to != prev.to
    if (changedView) loaded.value = false
    else if (next.search != prev.search || next.offset != prev.offset || next.byPlays != prev.byPlays) rankScroll.value = 0
    if (changedView || next.search == prev.search) {
      void load()
      return
    }
    pending.value = true
    const timer = setTimeout(() => { void load() }, 200)
    onCleanup(() => { clearTimeout(timer) })
  })
  void load()
  const refresh = () => {
    if (document.hidden) return
    const now = new Date()
    const today = localDay(now)
    currentYear.value = now.getFullYear()
    if (shortcut.value && to.value != today) {
      setPeriod(shortcut.value)
      return
    }
    // 空闲时只检查版本号，避免每 30 秒聚合整年数据。失败时仍允许自动恢复。
    if (pending.value || details.value || ranking.value || !valid.value) return
    if (failed.value || (loadedRevision != getListeningRevision() && from.value <= today && to.value >= today)) void load()
  }
  const timer = setInterval(refresh, 30000)
  document.addEventListener('visibilitychange', refresh)
  onBeforeUnmount(() => {
    request++
    clearInterval(timer)
    document.removeEventListener('visibilitychange', refresh)
  })

  return {
    from,
    to,
    day,
    hour,
    details,
    filter,
    search,
    offset,
    byPlays,
    valid,
    year,
    shortcut,
    periods,
    result,
    failed,
    loaded,
    pending,
    load,
    show,
    setPeriod,
    ranking,
    rankScroll,
    previousRank,
    openRanking,
    openRankDetails,
    backToRanking,
  }
}
