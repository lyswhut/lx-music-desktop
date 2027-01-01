import test from 'node:test'
import assert from 'node:assert/strict'
import { createListeningWriter, MAX_PENDING } from '../src/renderer/core/useApp/usePlayer/listeningWriter.ts'

test('暂停后没有新采样也能重试最后一段', async() => {
  const calls = []
  const writer = createListeningWriter(async entry => {
    calls.push(entry.ms)
    if (calls.length == 1) throw new Error('busy')
  }, async() => {}, 0)
  writer.enqueue({ start: 1, ms: 3000 })
  await writer.flush()
  assert.deepEqual(calls, [3000, 3000])
})

test('写入期间合并同一片段的快照，下一片段按顺序保存', async() => {
  const calls = []
  const writer = createListeningWriter(async entry => { calls.push(entry.ms) }, async() => {})
  writer.enqueue({ start: 1, ms: 5000 })
  writer.enqueue({ start: 1, ms: 10000 })
  writer.enqueue({ start: 1, ms: 12000 })
  writer.enqueue({ start: 2, ms: 3000 })
  await writer.flush()
  assert.deepEqual(calls, [5000, 12000, 3000])
})

test('超过重试上限时报告失败，再次刷新可以恢复', async t => {
  t.mock.method(console, 'error', () => {})
  let attempts = 0
  const writer = createListeningWriter(async() => {
    if (++attempts <= 3) throw new Error('disk full')
  }, async() => {}, 0)
  writer.enqueue({ start: 1, ms: 3000 })
  await assert.rejects(writer.flush(), /disk full/)
  assert.equal(attempts, 3)
  await writer.flush()
  assert.equal(attempts, 4)
})

test('清空等待在途请求，跳过旧重试，只保留清空后的播放', async() => {
  const calls = []
  const flight = Promise.withResolvers()
  const writer = createListeningWriter(async entry => {
    calls.push(entry.start)
    if (entry.start == 1) await flight.promise
  }, async() => { calls.push('clear') }, 0)
  writer.enqueue({ start: 1 })
  writer.enqueue({ start: 2 })
  const cleared = writer.clear()
  writer.enqueue({ start: 3 })
  assert.deepEqual(calls, [1])
  flight.reject(new Error('busy'))
  await cleared
  await writer.flush()
  assert.deepEqual(calls, [1, 'clear', 3])
})

test('清空失败时保留此前排队的片段', async t => {
  t.mock.method(console, 'error', () => {})
  const calls = []
  const writer = createListeningWriter(async entry => { calls.push(entry.start) }, async() => { throw new Error('busy') })
  writer.enqueue({ start: 1 })
  writer.enqueue({ start: 2 })
  await assert.rejects(writer.clear(), /busy/)
  await writer.flush()
  assert.deepEqual(calls, [1, 2])
})

test('暂停后长时间写入失败，按 5、10 秒退避并自动恢复，不依赖新采样', async t => {
  t.mock.method(console, 'error', () => {})
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  let snapshot
  const writer = createListeningWriter(async entry => {
    calls.push(entry.ms)
    if (calls.length <= 6) throw Error('busy')
  }, async() => {}, 1, entries => { snapshot = entries })
  const tick = async ms => {
    t.mock.timers.tick(ms)
    await new Promise(resolve => setImmediate(resolve))
  }
  writer.enqueue({ start: 1, ms: 1000 })
  await tick(0)
  await tick(1)
  await tick(2)
  assert.equal(calls.length, 3)
  writer.enqueue({ start: 1, ms: 2000 })
  writer.enqueue({ start: 1, ms: 1000 })
  await tick(4999)
  assert.equal(calls.length, 3)
  await tick(1)
  await tick(1)
  await tick(2)
  await tick(9999)
  assert.equal(calls.length, 6)
  assert.deepEqual(snapshot, [{ start: 1, ms: 2000 }])
  await tick(1)
  assert.equal(calls.length, 7)
  assert.deepEqual(snapshot, [])
})

test('写入阻塞时限制待写片段数量，恢复点保留最新累计值', async t => {
  t.mock.method(console, 'error', () => {})
  const flight = Promise.withResolvers()
  let snapshot
  const writer = createListeningWriter(async() => flight.promise, async() => {}, 0, entries => { snapshot = entries })
  for (let start = 0; start < MAX_PENDING * 10; start++) writer.enqueue({ start, ms: 5000 })
  writer.checkpoint()
  assert.equal(snapshot.length, MAX_PENDING)
  assert.equal(snapshot[0].start, MAX_PENDING * 9)
  const saved = []
  const next = createListeningWriter(async entry => { saved.push(entry) }, async() => {}, 0, entries => { snapshot = entries })
  next.restore(snapshot)
  await next.flush()
  assert.equal(saved.length, MAX_PENDING)
  assert.deepEqual(snapshot, [])
  flight.resolve()
  await writer.flush()
})

test('清空期间退出只暂存新播放，旧恢复点在删库前撤回', async() => {
  let snapshot
  const flight = Promise.withResolvers()
  const clearing = Promise.withResolvers()
  const writer = createListeningWriter(async() => flight.promise, async() => {
    assert.deepEqual(snapshot, [])
    await clearing.promise
  }, 0, entries => { snapshot = entries })
  writer.enqueue({ start: 1, ms: 2000 })
  writer.enqueue({ start: 2, ms: 2000 })
  writer.checkpoint()
  const done = writer.clear()
  flight.resolve()
  await new Promise(resolve => setImmediate(resolve))
  writer.enqueue({ start: 3, ms: 3000 })
  writer.checkpoint()
  assert.deepEqual(snapshot, [{ start: 3, ms: 3000 }])
  clearing.resolve()
  await done
  await writer.flush()
  assert.deepEqual(snapshot, [])
})
