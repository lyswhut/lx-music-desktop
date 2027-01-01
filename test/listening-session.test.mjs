import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { setImmediate } from 'node:timers/promises'

// 只替换播放器、Vue 生命周期与 IPC。实际运行采样器、事件接入、恢复缓存和写入队列。
let player
export const appSetting = { 'player.recordListening': true }
export const musicInfo = { id: 'a', name: 'song', singer: 'artist', album: '' }
export const playMusicInfo = { musicInfo: { source: 'local' } }
export const isPlay = { value: true }
export const playbackRate = { value: 1 }
export const watch = (read, cb, options) => { if (options.immediate) cb(read()) }
export const onBeforeUnmount = () => {}
export const getPlaybackRate = () => 1
export const getDuration = () => player.duration
export const getCurrentTime = () => player.ms / 1000
export const onTimeupdate = fn => { player.sample = fn }
export const onSeekChange = () => {}
export const clearListening = async() => {
  player.clears++
  await player.clear.promise
  player.rows.clear()
}
export const saveListening = async row => {
  player.attempts++
  if (player.busy) throw Error('busy')
  player.rows.set(row.start, row)
}

const setup = async t => {
  const events = new EventEmitter()
  const storage = new Map()
  global.window = { app_event: events, addEventListener: events.on.bind(events) }
  global.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  }
  t.after(() => {
    delete global.window
    delete global.localStorage
  })
  player = { ms: 0, duration: 180, clear: Promise.withResolvers(), clears: 0, attempts: 0, rows: new Map(), events, storage }
  t.mock.method(Date, 'now', () => Date.UTC(2026, 0, 1, 12) + player.ms)
  const file = new URL('../src/renderer/core/useApp/usePlayer/useListening.ts', import.meta.url)
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (context.parentURL?.startsWith(file.href)) {
        if (id == '@common/listening') return next(new URL('../src/common/listening.ts', import.meta.url).href)
        if (id.startsWith('./')) return next(id + '.ts')
        return { shortCircuit: true, url: import.meta.url }
      }
      return next(id)
    },
  })
  try {
    const api = await import(file.href + '?' + encodeURIComponent(t.name))
    api.default()
    return Object.assign(player, api)
  } finally {
    hooks.deregister()
  }
}

const play = async seconds => {
  for (let i = 0; i < seconds * 4; i++) {
    player.ms += 250
    player.sample()
  }
  await setImmediate()
}

const totals = async p => {
  await p.flushListening('query')
  const rows = [...p.rows.values()]
  return [rows.reduce((n, row) => n + row.ms, 0), rows.reduce((n, row) => n + row.plays, 0), new Set(rows.map(row => row.session)).size]
}

for (const seconds of [16, 31]) {
  test(`播放 ${seconds} 秒时清空失败，继续播放不漏计、不重复计次`, async t => {
    const p = await setup(t)
    await play(seconds)
    const clearing = p.clearListeningHistory()
    await play(6)
    p.clear.reject(Error('busy'))
    await assert.rejects(clearing, /busy/)
    await play(seconds - 6)
    assert.deepEqual(await totals(p), [seconds * 2000, 1, 1])
  })
}

test('等待清空时跨过短曲 80% 阈值并切歌，失败保留两次独立会话', async t => {
  const p = await setup(t)
  p.duration = 10
  await play(6)
  const clearing = p.clearListeningHistory()
  await play(3)
  p.events.emit('musicToggled')
  p.events.emit('play')
  await play(2)
  p.clear.reject(Error('busy'))
  await assert.rejects(clearing, /busy/)
  assert.deepEqual(await totals(p), [11000, 1, 2])
})

test('重复清空合并为一次请求，成功只保留点击后含等待期间的采样', async t => {
  const p = await setup(t)
  await play(31)
  const first = p.clearListeningHistory()
  await play(7)
  const second = p.clearListeningHistory()
  await play(2)
  p.clear.resolve()
  await Promise.all([first, second])
  assert.equal(p.clears, 1)
  assert.deepEqual(await totals(p), [9000, 0, 1])
  await play(21)
  assert.deepEqual(await totals(p), [30000, 1, 1])
})

test('清空等待中退出，恢复点不包含点击前的数据', async t => {
  const p = await setup(t)
  await play(31)
  const clearing = p.clearListeningHistory()
  await play(2)
  p.events.emit('beforeunload')
  const saved = JSON.parse(p.storage.get('listening.pending.v1'))
  assert.deepEqual(saved.map(row => [row.ms, row.plays]), [[2000, 0]])
  p.clear.resolve()
  await clearing
  assert.deepEqual(await totals(p), [2000, 0, 1])
})

test('退避期间反复查询仅返回已保存数据，自动补写后更新查询版本', async t => {
  const p = await setup(t)
  t.mock.method(console, 'error', () => {})
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await play(5)
  const revision = p.getListeningRevision()
  p.busy = true
  await play(5)
  const first = totals(p)
  const tick = async ms => {
    t.mock.timers.tick(ms)
    await setImmediate()
  }
  await tick(300)
  await tick(600)
  assert.deepEqual(await first, [5000, 0, 1])
  p.busy = false
  for (let i = 0; i < 100; i++) assert.deepEqual(await totals(p), [5000, 0, 1])
  await tick(4999)
  assert.equal(p.attempts, 4)
  assert.equal(p.getListeningRevision(), revision)
  await tick(1)
  assert.equal(p.attempts, 5)
  assert.equal(p.getListeningRevision(), revision + 1)
  assert.deepEqual(await totals(p), [10000, 0, 1])
  assert.equal(p.storage.size, 0)
})
