import { ref, shallowRef, computed, watch, onBeforeUnmount, nextTick } from 'vue'
import { useRouter } from '@common/utils/vueRouter'
import { useI18n } from '@renderer/plugins/i18n'
import { defaultList, loveList, userLists } from '@renderer/store/list/state'
import { getListMusics } from '@renderer/store/list/action'
import { playMusicInfo } from '@renderer/store/player/state'
import { playListById } from '@renderer/core/player'
import { clipboardReadText } from '@common/utils/electron'

export default (props, emit) => {
  const t = useI18n()
  const router = useRouter()
  const input = ref(null)
  const resultList = ref(null)
  const text = ref('')
  const query = computed(() => text.value.trim())
  const scope = ref('current')
  const selected = ref(-1)
  const results = shallowRef([])
  const loading = ref(false)
  const message = ref('')
  const lists = computed(() => [
    { id: defaultList.id, name: t(defaultList.name) },
    { id: loveList.id, name: t(loveList.name) },
    ...userLists.map(({ id, name }) => ({ id, name })),
  ])
  let version = 0
  let timer
  let clickTimer
  let messageTimer

  const notify = key => {
    clearTimeout(messageTimer)
    message.value = t(key)
    messageTimer = setTimeout(() => { message.value = '' }, 3000)
  }

  const search = async(request, keyword) => {
    const groups = scope.value == 'all' ? lists.value : [{ id: props.listId, name: '' }]
    const matches = []
    try {
      for (const group of groups) {
        const tracks = await getListMusics(group.id)
        if (version != request) return
        const fields = tracks.map(track => [track.name || '', track.singer || '', track.meta.albumName || ''])
        const found = await window.lx.worker.main.searchListMusic(fields, keyword)
        if (version != request) return
        for (const { index, rank, score } of found) {
          const track = tracks[index]
          if (!track) continue
          matches.push({
            key: group.id + ':' + index,
            listId: group.id,
            listName: group.name,
            id: track.id,
            fields: fields[index],
            source: track.source,
            index,
            rank,
            score,
          })
        }
      }
      results.value = matches.sort((a, b) => a.rank - b.rank || b.score - a.score)
      selected.value = matches.length ? 0 : -1
    } catch (error) {
      if (version == request) notify('list__find_error')
    } finally {
      if (version == request) loading.value = false
    }
  }

  const schedule = () => {
    clearTimeout(timer)
    clearTimeout(clickTimer)
    const request = ++version
    results.value = []
    selected.value = -1
    loading.value = !!query.value
    emit('searching', loading.value)
    if (loading.value) timer = setTimeout(() => { search(request, query.value) }, 160)
  }
  watch([query, scope, lists], schedule, { flush: 'sync' })
  const onUpdate = ids => {
    if (query.value && (scope.value == 'all' || ids.includes(props.listId))) schedule()
  }
  const clear = () => {
    text.value = ''
    message.value = ''
  }
  watch(() => props.listId, () => {
    version++
    clear()
  })

  const jump = async({ listId, id }, play = false) => {
    clearTimeout(clickTimer)
    if (!lists.value.some(list => list.id == listId)) return notify('list__find_unavailable')
    const request = version
    const tracks = await getListMusics(listId)
    if (version != request || !lists.value.some(list => list.id == listId)) return
    const index = tracks.findIndex(track => track.id == id)
    if (index < 0) return notify('list__find_unavailable')
    clear()
    input.value?.blur()
    if (play) playListById(listId, id)
    await nextTick()
    await router.replace({ path: '/list', query: { id: listId, scrollIndex: index, musicId: id } })
  }
  const locate = () => {
    if (playMusicInfo.musicInfo) jump({ listId: playMusicInfo.listId, id: playMusicInfo.musicInfo.id })
  }
  const choose = (item, event) => {
    clearTimeout(clickTimer)
    if (event.ctrlKey || event.metaKey || event.detail > 1) jump(item, true)
    else clickTimer = setTimeout(() => { jump(item) }, 260)
  }
  const move = direction => {
    const count = results.value.length
    if (!count) return
    selected.value = (selected.value + direction + count) % count
    const el = resultList.value.$el
    const top = selected.value * props.rowHeight
    if (top < el.scrollTop) resultList.value.scrollTo(top)
    else if (top + props.rowHeight > el.scrollTop + el.clientHeight) {
      resultList.value.scrollTo(top + props.rowHeight - el.clientHeight)
    }
  }
  const onKey = event => {
    if (event.isComposing) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() == 'l') {
      event.preventDefault()
      locate()
      return
    }
    switch (event.key) {
      case 'Escape':
        if (text.value) clear()
        else input.value.blur()
        break
      case 'ArrowDown': move(1); break
      case 'ArrowUp': move(-1); break
      case 'Enter':
        if (selected.value >= 0) jump(results.value[selected.value], event.ctrlKey || event.metaKey)
        break
      default: return
    }
    event.preventDefault()
  }
  const paste = () => {
    const el = input.value
    el.setRangeText(clipboardReadText().trim().replace(/\s+/g, ' '), el.selectionStart, el.selectionEnd, 'end')
    text.value = el.value
  }
  const focus = () => {
    input.value.focus()
    input.value.select()
  }
  window.key_event.on('key_mod+f_down', focus)
  window.key_event.on('key_mod+l_down', locate)
  window.app_event.on('myListUpdate', onUpdate)
  onBeforeUnmount(() => {
    version++
    clearTimeout(timer)
    clearTimeout(clickTimer)
    clearTimeout(messageTimer)
    window.key_event.off('key_mod+f_down', focus)
    window.key_event.off('key_mod+l_down', locate)
    window.app_event.off('myListUpdate', onUpdate)
  })
  return { input, text, query, scope, selected, results, loading, message, clear, locate, choose, onKey, paste, resultList, playMusicInfo }
}
