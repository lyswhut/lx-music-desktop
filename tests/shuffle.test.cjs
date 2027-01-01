// Run with Node 22.18+ or Node 24: node --test tests/shuffle.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ShuffleQueue } = require('../src/renderer/core/player/shuffleQueue.ts')

const queueOf = (...ids) => {
  const queue = new ShuffleQueue()
  queue.sync(new Set(ids))
  return queue
}
const draw = queue => {
  const id = queue.next(true)
  if (id != null) queue.select(id)
  return id
}
const restore = (queue, ids) => {
  const restored = new ShuffleQueue(JSON.parse(JSON.stringify(queue.snapshot())))
  restored.sync(new Set(ids))
  return restored
}

test('multiple 1000-track rounds, stable preload, no repeat across boundaries', () => {
  const ids = Array.from({ length: 1000 }, (_, i) => String(i))
  const queue = queueOf(...ids)
  let last
  for (let round = 0; round < 10; round++) {
    const seen = new Set()
    for (let i = 0; i < ids.length; i++) {
      const peek = queue.next(false)
      assert.equal(queue.next(false), peek)
      const next = draw(queue)
      assert.equal(next, peek)
      assert.notEqual(next, last)
      last = next
      seen.add(next)
      assert.equal(queue.progress.remaining, ids.length - i - 1)
    }
    assert.deepEqual(seen, new Set(ids))
    const snapshot = queue.snapshot()
    queue.next(false)
    assert.deepEqual(queue.snapshot(), snapshot)
  }
})

test('restart and reordering preserve independent lists including shared IDs', () => {
  const a = queueOf('a', 'b', 'c')
  const b = queueOf('a', 'b', 'c')
  a.select('a')
  b.select('b')
  b.select('c')
  assert.deepEqual(restore(a, ['c', 'a', 'b']).snapshot(), a.snapshot())
  assert.equal(draw(restore(b, ['a', 'b', 'c'])), 'a')
})

test('manual selections, previous and repeated manual plays never put a track back', () => {
  const queue = queueOf('a', 'b', 'c', 'd')
  queue.select('a')
  queue.select('c')
  queue.select('b')
  assert.equal(queue.previous(), 'c')
  queue.select('c')
  queue.select('a')
  assert.equal(draw(queue), 'd')
})

test('updates merge additions and remove old or disliked tracks even after preview', () => {
  const queue = queueOf('a', 'b', 'c')
  queue.select('a')
  queue.next(false)
  queue.sync(new Set(['a', 'b', 'd', 'e']), new Set(['a', 'd', 'e']))
  assert.deepEqual(new Set([draw(queue), draw(queue)]), new Set(['d', 'e']))
  queue.sync(new Set(['a', 'b', 'd', 'e']))
  assert.equal(draw(queue), 'b')
})

test('all failures stop instead of looping, retry and reshuffle recover', () => {
  const queue = queueOf('a', 'b')
  queue.setFailed(draw(queue), true)
  queue.setFailed(draw(queue), true)
  assert.equal(draw(queue), null)
  assert.deepEqual(queue.progress, { remaining: 0, played: 0, failed: 2, skipped: 0 })
  queue.setFailed('a', false)
  assert.ok(draw(queue))
  queue.reset('a')
  assert.equal(draw(queue), 'b')
  queue.reset()
  assert.equal(queue.progress.remaining, 2)
})

test('skips are excluded, persisted and distinct from failures and completed songs', () => {
  const queue = queueOf('a', 'b', 'c')
  queue.select('b')
  queue.setSkipped('b', true)
  const next = restore(queue, ['a', 'b', 'c'])
  assert.deepEqual(next.progress, { remaining: 2, played: 0, skipped: 1, failed: 0 })
  assert.notEqual(draw(next), 'b')
  next.setSkipped('b', false)
  assert.equal(next.progress.played, 2)
})

test('empty, single, malformed and duplicate inputs', () => {
  const queue = new ShuffleQueue({ played: 123 })
  queue.sync(new Set())
  assert.equal(draw(queue), null)
  queue.sync(new Set(['a', 'a']))
  assert.equal(draw(queue), 'a')
  assert.equal(draw(queue), 'a')
  queue.sync(new Set(['a']), new Set())
  assert.equal(draw(queue), null)
})

test('ten thousand rapid draws, restoring after a mid-round list edit', () => {
  const ids = Array.from({ length: 10000 }, (_, i) => String(i))
  let queue = queueOf(...ids)
  const seen = new Set()
  for (let i = 0; i < 5000; i++) seen.add(draw(queue))
  const removed = queue.next(false)
  ids.splice(ids.indexOf(removed), 1, 'new')
  queue = restore(queue, ids)
  for (let i = 0; i < 5000; i++) seen.add(draw(queue))
  assert.deepEqual(seen, new Set(ids))
})
