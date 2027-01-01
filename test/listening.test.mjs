import test from 'node:test'
import assert from 'node:assert/strict'
import { createListeningTracker, recentListeningRange } from '../src/renderer/core/useApp/usePlayer/listening.ts'
import { buildListeningExport } from '../src/main/worker/dbService/modules/listeningExport.ts'

const track = { name: 'A', singer: 'Artist', album: 'Album', source: 'local' }
const range = { from: '2024-12-31', to: '2025-01-01' }
const midnight = new Date(2025, 0, 1).getTime()

test('快捷日期包含今天，跨年、闰日和夏令时仍按本地日历计算', () => {
  const range = (date, days) => recentListeningRange(new Date(date), days)
  assert.deepEqual(range('2027-01-01T00:00:00', 1), { from: '2027-01-01', to: '2027-01-01' })
  assert.deepEqual(range('2027-01-01T00:00:00', 7), { from: '2026-12-26', to: '2027-01-01' })
  assert.deepEqual(range('2024-03-01T10:00:00', 30), { from: '2024-02-01', to: '2024-03-01' })
  assert.deepEqual(range('2026-03-09T00:10:00', 7), { from: '2026-03-03', to: '2026-03-09' })
  assert.deepEqual(range('2026-11-02T23:59:00', 7), { from: '2026-10-27', to: '2026-11-02' })
})

function fixture() {
  const rows = new Map()
  const tracker = createListeningTracker(row => rows.set(row.start, row))
  const sample = (t, pos, duration = 120, rate = 1) => tracker.update(midnight + t * 1000, pos, duration, rate, track)
  const data = () => {
    tracker.flush()
    const events = []
    return { ...buildListeningExport(range, rows.values(), event => events.push(event)), events }
  }
  return { tracker, sample, data }
}

test('暂停、拖动、卡顿、休眠和倍速不虚增时长，继续播放不重复计次', () => {
  const { tracker, sample, data } = fixture()
  sample(0, 0)
  sample(5, 10, 120, 2)
  sample(6, 70)
  sample(7, 70)
  sample(20, 83)
  tracker.pause()
  for (let i = 0; i <= 30; i++) sample(30 + i, 83 + i)
  tracker.pause()
  sample(70, 113)
  sample(71, 114)
  const { summary, events } = data()
  assert.equal(summary.ms, 36000)
  assert.equal(summary.plays, 1)
  assert.equal(events.length, 3)
  assert.equal(new Set(events.map(e => e.session)).size, 1)
  assert.equal(data().summary.ms, summary.ms)
})

test('两倍速按音频进度计次，实际时长不翻倍', () => {
  const { sample, data } = fixture()
  sample(0, 0, 12, 2)
  sample(4, 8, 12, 2)
  assert.equal(data().summary.plays, 0)
  sample(4.8, 9.6, 12, 2)
  assert.equal(data().summary.plays, 1)
  sample(6, 12, 12, 2)
  assert.equal(data().summary.ms, 6000)
  assert.equal(data().summary.plays, 1)
})

test('半速试听不足 80% 不计次，变速和暂停后继续累计', () => {
  const { tracker, sample, data } = fixture()
  for (let t = 0; t <= 10; t++) sample(t, t / 2, 12, 0.5)
  assert.equal(data().summary.plays, 0)
  tracker.pause()
  sample(15, 5, 12, 2)
  sample(17.5, 10, 12, 2)
  assert.equal(data().summary.ms, 12500)
  assert.equal(data().summary.plays, 1)
})

test('长曲只按实际经过的 30 秒触发计次，拖动进度不凑够 80%', () => {
  const { sample, data } = fixture()
  sample(0, 0, 180, 2)
  sample(1, 115, 180, 2)
  for (let t = 1; t <= 30; t++) sample(t, 115 + (t - 1) * 2, 180, 2)
  assert.equal(data().summary.plays, 0)
  sample(31, 175, 180, 2)
  assert.equal(data().summary.plays, 1)
  assert.equal(data().summary.ms, 30000)
})

test('停止记录时写入不足五秒的尾段，重开不计间隔', () => {
  const { tracker, sample, data } = fixture()
  for (let t = 0; t <= 8; t++) sample(t, t, 12)
  tracker.reset()
  sample(10, 10, 12)
  sample(12, 12, 12)
  const { events, summary } = data()
  assert.deepEqual(events.map(row => row.ms), [8000, 2000])
  assert.equal(summary.plays, 0)
})

test('跨年播放按本地日期拆分，短曲达到 80% 只记一次', () => {
  const { sample, data } = fixture()
  for (let t = -5; t <= 5; t += 2) sample(t, t + 5, 10)
  const { summary, daily, taste, playlist } = data()
  assert.deepEqual(daily, [
    { day: range.from, ms: 5000, plays: 0 },
    { day: range.to, ms: 5000, plays: 1 },
  ])
  assert.equal(taste.hours[23].ms, 5000)
  assert.equal(taste.hours[0].ms, 5000)
  assert.equal(summary.latestNight.localTime, '2025-01-01T00:00:04.999')
  assert.equal(summary.longestStreak, 2)
  assert.equal(playlist[0].days, 2)
})

test('多次循环算独立播放，未达到阈值的试听只记时长', () => {
  const { tracker, sample, data } = fixture()
  for (const start of [0, 15, 30]) {
    sample(start, 0, 5)
    sample(start + 4, 4, 5)
    tracker.reset()
  }
  sample(40, 0)
  sample(43, 3)
  const { summary, taste, events } = data()
  assert.equal(summary.plays, 3)
  assert.equal(summary.ms, 15000)
  assert.equal(taste.repeatedSongs, 1)
  assert.equal(events.length, 4)
})

test('深夜按钟点而非日期，挚爱和最长收听分开排名，导出不含内部路径', () => {
  const row = (name, time, ms, plays) => {
    const start = Date.parse(time + '+08:00')
    return { ...track, name, day: time.slice(0, 10), session: start, start, end: start + ms, utcOffset: 480, ms, plays, duration: 180000, path: '/private/song.wav' }
  }
  const result = buildListeningExport(range, [
    row('A', '2024-12-31T04:58', 40000, 1),
    row('B', '2024-12-31T06:00', 120000, 1),
    row('A', '2025-01-01T01:00', 35000, 1),
  ])
  assert.equal(result.summary.latestNight.localTime, '2024-12-31T04:58:39.999')
  assert.equal(result.summary.favoriteSong.name, 'A')
  assert.equal(result.summary.longestSong.name, 'B')
  assert.equal(result.playlist[0].name, 'B')
  assert.equal(result.taste.artists[0].ms, 195000)
  assert.ok(!JSON.stringify(result).includes('/private/'))
})

test('空区间不生成虚构的歌曲和深夜记录', () => {
  const { summary, playlist } = buildListeningExport(range, [])
  assert.equal(summary.ms, 0)
  assert.equal(summary.latestNight, null)
  assert.equal(summary.longestSong, null)
  assert.equal(summary.favoriteSong, null)
  assert.deepEqual(playlist, [])
})

test('进度采样交替偏差不累积，30 秒整即计次', () => {
  for (const delta of [-10, 10]) {
    const { sample, data } = fixture()
    for (let i = 0; i <= 120; i++) sample(i / 4, i / 4 + delta * (i % 2) / 1000)
    const { summary, events } = data()
    assert.equal(summary.ms, 30000)
    assert.equal(summary.plays, 1)
    assert.equal(events.length, 1)
    assert.equal(events[0].end - events[0].start, summary.ms)
  }
})

test('抖动跨午夜时按实际推进分配；计次归属首次达标的当天', () => {
  const { sample, data } = fixture()
  for (let i = 0; i <= 122; i++) sample(i / 4 - 30, i / 4 - (i % 2) / 100)
  assert.deepEqual(data().daily, [
    { day: range.from, ms: 30000, plays: 1 },
    { day: range.to, ms: 500, plays: 0 },
  ])
})

test('缓冲和无效采样打断时间基准，后续播放不补回空缺', () => {
  const { sample, data } = fixture()
  sample(0, 0)
  sample(1, 0.4)
  sample(2, 1.4)
  sample(3, 2.4, 120, NaN)
  sample(4, 3.4)
  sample(5, 4.4)
  sample(6, Infinity)
  sample(7, 6.4)
  sample(8, 7.4)
  assert.equal(data().summary.ms, 3400)
})

test('曲长延迟就绪，继续更新同一片段并按已听进度计次', () => {
  const { sample, data } = fixture()
  sample(0, 0, Infinity)
  sample(5, 5, NaN)
  assert.equal(data().events[0].duration, 0)
  sample(8, 8, 10)
  const { summary, events } = data()
  assert.equal(events.length, 1)
  assert.equal(events[0].duration, 10000)
  assert.equal(summary.plays, 1)
})
