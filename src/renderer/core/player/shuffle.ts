import { ref } from '@common/utils/vueTools'
import { LIST_IDS } from '@common/constants'
import { getList } from '@renderer/store/player/action'
import { playMusicInfo } from '@renderer/store/player/state'
import { appSetting } from '@renderer/store/setting'
import { userLists } from '@renderer/store/list/state'
import { dislikeInfo, dislikeRuleCount } from '@renderer/store/dislikeList'
import { hasDislike } from '@renderer/store/dislikeList/action'
import { getShuffleQueues, saveShuffleQueues } from '@renderer/utils/ipc'
import { ShuffleQueue, type ShuffleSnapshot } from './shuffleQueue'

const snapshots = new Map<string, ShuffleSnapshot>()
const queues = new Map<string, ShuffleQueue>()
const rules = new Map<string, string>()
const revision = ref(0)

const sync = (listId: string, queue: ShuffleQueue) => {
  const ids = new Set<string>()
  const eligible = new Set<string>()
  for (const track of getList(listId)) {
    ids.add(track.id)
    if ('progress' in track ? track.isComplate : !dislikeRuleCount.value || !hasDislike(track)) eligible.add(track.id)
  }
  queue.sync(ids, eligible)
  rules.set(listId, dislikeInfo.rules)
}

const getQueue = (listId: string) => {
  let queue = queues.get(listId)
  if (!queue) {
    queue = new ShuffleQueue(snapshots.get(listId))
    queues.set(listId, queue)
  }
  if (rules.get(listId) != dislikeInfo.rules) sync(listId, queue)
  return queue
}

const save = (listId: string, queue: ShuffleQueue) => {
  revision.value++
  if (listId == LIST_IDS.TEMP || listId == LIST_IDS.DOWNLOAD) return
  snapshots.set(listId, queue.snapshot())
  saveShuffleQueues(Object.fromEntries(snapshots))
}

export const initShuffle = async() => {
  const data = await getShuffleQueues()
  if (!data || typeof data != 'object') return
  const valid = new Set([LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...userLists.map(l => l.id)])
  for (const [id, snapshot] of Object.entries(data)) {
    if (valid.has(id) && !snapshots.has(id)) {
      snapshots.set(id, snapshot)
      queues.delete(id)
      rules.delete(id)
    }
  }
  revision.value++
}

export const refreshShuffle = (id: string) => {
  const queue = queues.get(id)
  if (!queue) return
  if (id != LIST_IDS.DOWNLOAD && id != LIST_IDS.TEMP && id != LIST_IDS.DEFAULT && id != LIST_IDS.LOVE && !userLists.some(list => list.id == id)) {
    queues.delete(id)
    rules.delete(id)
    if (snapshots.delete(id)) saveShuffleQueues(Object.fromEntries(snapshots))
    return
  }
  sync(id, queue)
  save(id, queue)
}

export const shuffleProgress = (id: string) => {
  // A list may still be loading when its toolbar mounts.
  void revision.value
  void dislikeRuleCount.value
  return getQueue(id).progress
}

export const reshuffle = (id: string) => {
  const queue = getQueue(id)
  queue.reset(!playMusicInfo.isTempPlay && playMusicInfo.listId == id ? playMusicInfo.musicInfo?.id : null)
  save(id, queue)
}

export const selectShuffleTrack = () => {
  const { listId, musicInfo, isTempPlay } = playMusicInfo
  if (appSetting['player.togglePlayMethod'] != 'shuffle' || isTempPlay || !listId || !musicInfo) return
  const queue = getQueue(listId)
  queue.select(musicInfo.id)
  save(listId, queue)
}

export const markShuffleResult = (result: 'failed' | 'playing' | 'ended' | 'skipped') => {
  const { listId, musicInfo, isTempPlay } = playMusicInfo
  if (appSetting['player.togglePlayMethod'] != 'shuffle' || isTempPlay || !listId || !musicInfo) return
  const queue = getQueue(listId)
  const changed = result == 'failed' || result == 'playing'
    ? queue.setFailed(musicInfo.id, result == 'failed')
    : queue.setSkipped(musicInfo.id, result == 'skipped')
  // A manual skip commits together with the incoming track.
  if (changed && result != 'skipped') save(listId, queue)
}

export const shuffleTrack = (listId: string, action: 'peek' | 'next' | 'prev'): LX.Player.PlayMusicInfo | null => {
  const queue = getQueue(listId)
  const id = action == 'prev' ? queue.previous() : queue.next(action == 'next')
  if (!id) return null
  const musicInfo = getList(listId).find(track => track.id == id)
  return musicInfo ? { musicInfo, listId, isTempPlay: false } : null
}
