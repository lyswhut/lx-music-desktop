import { onMounted, onBeforeUnmount } from '@common/utils/vueTools'
import { useRoute, useRouter } from '@common/utils/vueRouter'
import { setListPosition, getListPosition } from '@renderer/utils/data'
import { appSetting } from '@renderer/store/setting'

export default ({ props, listRef, list, handleRestoreScroll, listItemHeight, setSelectedIndex }) => {
  const route = useRoute()
  const router = useRouter()

  const saveListPosition = () => {
    setListPosition(props.listId, listRef.value?.getScrollTop() || 0)
  }

  let highlightTimer
  let revision = 0
  const restoreScroll = async(index, isAnimation) => {
    const request = ++revision
    clearTimeout(highlightTimer)
    setSelectedIndex(-1)
    if (!list.value.length || !listRef.value) return
    if (index == null) {
      const location = await getListPosition(props.listId) || 0
      if (request == revision && appSetting['list.isSaveScrollLocation']) listRef.value?.scrollTo(location)
      return
    }
    const offset = (listItemHeight.value - listRef.value.$el.clientHeight) / 2
    listRef.value.scrollToIndex(Number(index), offset, isAnimation && appSetting['common.isShowAnimation'])
    setSelectedIndex(Number(index))
    highlightTimer = setTimeout(() => { setSelectedIndex(-1) }, 1400)
  }

  onMounted(() => {
    handleRestoreScroll(route.query.scrollIndex, false, route.query.musicId)
    if (route.query.scrollIndex != null) {
      router.replace({
        path: '/list',
        query: {
          id: props.listId,
          updated: true,
        },
      })
    }
  })
  onBeforeUnmount(() => {
    clearTimeout(highlightTimer)
    saveListPosition()
  })

  return {
    saveListPosition,
    restoreScroll,
  }
}
