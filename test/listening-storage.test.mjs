import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { parseListeningCheckpoint, validListeningQuery, validListeningRange, LISTENING_PAGE_SIZE } from '../src/common/listening.ts'
import tables, { DB_VERSION } from '../src/main/worker/dbService/tables.ts'
import { writeListeningExport } from '../src/main/worker/dbService/modules/listeningExport.ts'

// 只替换 Electron 的数据库入口，在内存 SQLite 上运行实际迁移和查询。
const db = new Database(':memory:')
export const getDB = () => db
let store, migrate, verifyDB
before(async() => {
  db.exec(tables.get('listening'))
  const root = new URL('../src/main/worker/dbService/', import.meta.url)
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (context.parentURL?.startsWith(root.href)) {
        if (id == '../db') return { shortCircuit: true, url: import.meta.url }
        if (id == '@common/listening') return next(new URL('../src/common/listening.ts', import.meta.url).href)
        if (id.startsWith('./')) return next(id + '.ts')
      }
      return next(id)
    },
  })
  try {
    store = await import('../src/main/worker/dbService/modules/listening.ts')
    migrate = (await import('../src/main/worker/dbService/migrate.ts')).default
    verifyDB = (await import('../src/main/worker/dbService/verifyDB.ts')).default
  } finally {
    hooks.deregister()
  }
})
after(() => db.close())

const range = { from: '2026-01-01', to: '2026-01-01' }
const start = Date.parse(range.from)
const row = i => ({
  day: range.from, start: start + i * 60000, session: start + i * 60000, end: start + i * 60000 + 30000,
  name: 'text' + String(i + 1).padStart(3, '0'), singer: 'text' + (200 - i), album: 'text201', source: 'local',
  ms: 30000, duration: 30000, utcOffset: 0, plays: 1,
})
const target = t => {
  const dir = mkdtempSync(join(tmpdir(), 'lx-listening-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'export.json')
}

for (const version of ['1', '2']) {
  test('从版本 ' + version + ' 升级，不覆盖原有数据，重复初始化不重复建表', t => {
    const old = new Database(':memory:')
    t.after(() => old.close())
    for (const [name, sql] of tables) {
      if (name != 'listening' && !(version == '1' && name == 'dislike_list')) old.exec(sql)
    }
    old.prepare('INSERT INTO db_info(field_name, field_value) VALUES (?, ?)').run('version', version)
    old.exec("INSERT INTO db_info(field_name, field_value) VALUES ('keep', 'text001')")
    migrate(old)
    migrate(old)
    assert.ok(verifyDB(old))
    assert.deepEqual(old.prepare('SELECT field_value FROM db_info ORDER BY id').pluck().all(), [DB_VERSION, 'text001'])
  })
}

test('累计写入不重复计数，排行同分按首次出现，明细分页和清空', t => {
  for (let i = 0; i <= LISTENING_PAGE_SIZE; i++) store.saveListening(row(i))
  store.saveListening({ ...row(0), ms: 500, plays: 0 })
  const query = { ...range, search: '', offset: 0 }
  const filter = { name: row(0).name, singer: row(0).singer }
  assert.equal(store.getListening({ ...query, details: true, filter }).recent.length, 1)
  const file = target(t)
  store.exportListening({ ...range, includeEvents: false }, file)
  const stats = JSON.parse(readFileSync(file))
  for (const byPlays of [true, false]) {
    const view = store.getListening({ ...query, byPlays })
    assert.equal(view.total.ms, 30000 * (LISTENING_PAGE_SIZE + 1))
    assert.equal(view.total.plays, LISTENING_PAGE_SIZE + 1)
    assert.equal(view.total.songs, LISTENING_PAGE_SIZE + 1)
    assert.deepEqual(view.days, stats.daily)
    assert.deepEqual(view.artists, stats.taste.artists.slice(0, 10))
    assert.deepEqual(view.songs.map(x => x.name), stats.playlist.slice(0, 10).map(x => x.name))
  }
  assert.equal(store.getListening({ ...query, details: true }).recent.length, LISTENING_PAGE_SIZE + 1)
  assert.equal(store.getListening({ ...query, details: true, offset: LISTENING_PAGE_SIZE }).recent.length, 1)
  store.clearListening()
  assert.equal(store.getListening(query).total.ms, 0)
})

test('完整榜单分页不重不漏，搜索保留全局名次，前十与概览一致', t => {
  t.after(() => store.clearListening())
  const n = 2 * LISTENING_PAGE_SIZE + 1
  for (let i = 0; i < n; i++) store.saveListening(row(i))
  for (const ranking of ['songs', 'artists']) {
    const page = (offset = 0, search = '') => store.getListening({ ...range, ranking, offset, search }).ranking
    const pages = [page(), page(50), page(100)]
    assert.deepEqual(pages.map(p => p.rows.length), [50, 50, 1])
    assert.ok(pages.every(p => p.count === n))
    const all = pages.flatMap(p => p.rows)
    assert.deepEqual(all.map(r => r.singer), Array.from({ length: n }, (_, i) => row(i).singer))
    const top = store.getListening(range)[ranking]
    assert.deepEqual(all.slice(0, 10).map(r => r.singer), top.map(r => r.singer))
    const match = page(0, ranking === 'songs' ? 'TEXT051' : 'TEXT150')
    assert.equal(match.count, 1)
    assert.equal(match.rows[0].rank, 51)
    assert.deepEqual(page(0, '%_'), { count: 0, rows: [] })
  }
})

test('全榜按时间或次数排序，天数去重，缺少歌手只进入歌曲榜', t => {
  t.after(() => store.clearListening())
  const a = { ...row(0), name: 'A', singer: '甲', ms: 90000, plays: 0 }
  store.saveListening(a)
  store.saveListening({ ...row(2), name: 'A', singer: '乙' })
  store.saveListening({ ...row(3), name: 'A', singer: '乙' })
  store.saveListening({ ...row(4), name: 'B', singer: '' })
  const day = '2026-01-02'
  const time = Date.parse(day)
  store.saveListening({ ...row(5), name: 'A', singer: '甲', day, start: time, session: time, end: time + 30000 })
  const page = (ranking, byPlays = false, to = day) => store.getListening({ ...range, ranking, to, search: '', offset: 0, byPlays }).ranking
  assert.deepEqual(page('songs').rows.map(r => [r.singer, r.days, r.ms]), [['甲', 2, 120000], ['乙', 1, 60000], ['', 1, 30000]])
  assert.deepEqual(page('artists', true).rows.map(r => [r.name, r.singer, r.plays]), [[null, '乙', 2], [null, '甲', 1]])
  assert.equal(page('songs', true).rows[0].singer, '乙')
  assert.equal(page('artists', false, range.from).rows[0].days, 1)
})

test('排行参数拒绝未知类型及与明细混用的条件', () => {
  const query = { ...range, details: false, search: '', offset: 0, ranking: 'songs' }
  assert.ok(validListeningQuery(query))
  for (const change of [{ ranking: 'other' }, { details: true }, { hour: 0 }, { day: range.from }, { filter: {} }, { search: 123 }]) {
    assert.ok(!validListeningQuery({ ...query, ...change }))
  }
})

test('单日按播放时的时区汇总，整点分段与导出一致，筛选只计该小时内的时长', t => {
  t.after(() => store.clearListening())
  const midnight = start - 345 * 60000
  const session = midnight + 3570000
  const first = { ...row(0), session, start: session, end: midnight + 3600000, utcOffset: 345 }
  store.saveListening(first)
  store.saveListening({ ...first, start: first.end, end: first.end + 10000, ms: 10000, plays: 0 })
  const query = { ...range, offset: 0, search: '' }
  const view = store.getListening(query)
  const file = target(t)
  store.exportListening(range, file)
  const stats = JSON.parse(readFileSync(file))
  assert.deepEqual(view.hours, stats.taste.hours.filter(h => h.ms))
  assert.deepEqual(view.hours.map(h => h.hour), [0, 1])
  const recent = (hour, search = '') => store.getListening({ ...query, details: true, hour, search }).recent
  assert.equal(recent()[0].ms, 40000)
  assert.equal(recent(0)[0].ms, 30000)
  assert.equal(recent(1, 'TEXT001')[0].ms, 10000)
  assert.equal(recent(1)[0].plays, 0)
  assert.deepEqual(recent(2), [])
  assert.deepEqual(recent(0, 'text999'), [])
})

test('夏令时回拨的两个本地 01 点合并统计，保留两条播放明细', t => {
  t.after(() => store.clearListening())
  const day = '2026-11-01'
  for (const offset of [-240, -300]) {
    const start = Date.parse(day + 'T01:15:00Z') - offset * 60000
    store.saveListening({ ...row(1), day, session: start, start, end: start + 30000, utcOffset: offset })
  }
  const query = { from: day, to: day, search: '', offset: 0 }
  assert.deepEqual(store.getListening(query).hours, [{ hour: 1, ms: 60000, plays: 2 }])
  assert.equal(store.getListening({ ...query, details: true, hour: 1 }).recent.length, 2)
})

test('年份列表跳过无记录年份，不受查询范围和明细搜索影响', t => {
  t.after(() => store.clearListening())
  for (const day of ['2020-01-01', '2020-01-02', '2023-05-03', '2026-12-31']) {
    const start = Date.parse(day)
    store.saveListening({ ...row(0), day, start, end: start + 30000, session: start })
  }
  const query = { ...range, offset: 0, search: 'missing' }
  for (const details of [false, true]) {
    const view = store.getListening({ ...query, details })
    assert.deepEqual(view.years, [2026, 2023, 2020])
    assert.equal(view.total.songs, 0)
    assert.deepEqual(view.hours, [])
  }
  assert.deepEqual(store.getListening({ ...query, from: '2020-01-01' }).hours, [])
})

test('小时查询限定单日和整数 0–23，日期筛选拒绝不存在的日期', () => {
  const query = { ...range, offset: 0, day: '', details: true }
  for (const hour of [undefined, 0, 23]) assert.ok(validListeningQuery({ ...query, hour }))
  for (const hour of [-1, 24, '2', 0.5, NaN]) assert.ok(!validListeningQuery({ ...query, hour }))
  assert.ok(!validListeningQuery({ ...query, to: '2026-02-01', hour: 0 }))
  assert.ok(!validListeningQuery({ ...query, to: '2026-03-01', day: '2026-02-29' }))
})

test('迁移未完成时回滚版本号和中间表', t => {
  const old = new Database(':memory:')
  t.after(() => old.close())
  old.exec(tables.get('db_info'))
  old.exec("INSERT INTO db_info(field_name, field_value) VALUES ('version', '1')")
  old.exec('CREATE TABLE listening(id INTEGER)')
  assert.throws(() => migrate(old), /already exists/)
  assert.equal(old.prepare('SELECT field_value FROM db_info').pluck().get(), '1')
  assert.equal(old.prepare("SELECT name FROM sqlite_master WHERE name = 'dislike_list'").get(), undefined)
})

test('默认导出不含明细；跨多个缓冲区的完整导出与统计一致', t => {
  const file = target(t)
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...row(i), album: '引号"和换行\n', path: '/private/file' }))
  writeListeningExport(file, range, rows)
  const summary = JSON.parse(readFileSync(file))
  assert.equal(summary.includesEvents, false)
  assert.ok(!('events' in summary))
  writeListeningExport(file, { ...range, includeEvents: true }, rows)
  const raw = readFileSync(file, 'utf8')
  const full = JSON.parse(raw)
  assert.equal(full.includesEvents, true)
  assert.equal(full.events.length, rows.length)
  assert.ok(!raw.includes('/private/file'))
  for (const key of ['range', 'summary', 'taste', 'playlist', 'daily', 'monthly']) assert.deepEqual(full[key], summary[key])
})

test('导出中断后保留旧文件，清理同目录临时文件', t => {
  const file = target(t)
  writeFileSync(file, 'original')
  function* rows() {
    for (let i = 0; i < 600; i++) yield row(i)
    throw new Error('read failed')
  }
  assert.throws(() => writeListeningExport(file, { ...range, includeEvents: true }, rows()), /read failed/)
  assert.equal(readFileSync(file, 'utf8'), 'original')
  assert.deepEqual(readdirSync(join(file, '..')), ['export.json'])
})

test('接受闰日和同一天，拒绝不存在的日期及倒序区间', () => {
  assert.ok(validListeningRange(range))
  assert.ok(validListeningRange({ ...range, from: '2024-02-29' }))
  for (const from of ['2025-02-29', '2026-01-02', '2025-00-12', '']) assert.ok(!validListeningRange({ ...range, from }))
})

test('恢复时跳过损坏、时区错位、跨小时或非法计数的片段，不阻塞后续写入', () => {
  const bad = [null, { name: '' }, { ms: -1 }, { plays: 2 }, { utcOffset: -60 }, { end: start + 3600001 }, { singer: 1 }]
  const raw = JSON.stringify([row(0), ...bad.map(item => item && { ...row(1), ...item }), row(2)])
  assert.deepEqual(parseListeningCheckpoint(raw, 99), [row(0), row(2)])
  assert.deepEqual(parseListeningCheckpoint(raw, 1), [row(2)])
  for (const value of ['[', 'null', '{}']) assert.deepEqual(parseListeningCheckpoint(value, 10), [])
})

test('重启重放累计快照仅更新同一行，旧记录不覆盖已知曲长和次数', t => {
  t.after(() => store.clearListening())
  const first = { ...row(0), ms: 5000, end: start + 5000, duration: 0, plays: 0 }
  for (const item of [first, row(0), row(0), first]) store.saveListening(item)
  assert.deepEqual(db.prepare('SELECT * FROM listening').all(), [row(0)])
})
