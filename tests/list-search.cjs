// After npm run build, run via Electron with --hidden. Never open an existing user profile.
const { app, dialog, globalShortcut } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')
const root = path.resolve(__dirname, '../node_modules/.lx-test')
fs.mkdirSync(root, { recursive: true })
const profile = fs.mkdtempSync(path.join(root, 'profile-'))
assert.equal(path.dirname(profile), root)
assert.ok(path.basename(profile).startsWith('profile-'))
assert.ok(!fs.existsSync(path.join(path.dirname(app.getPath('exe')), 'portable')))
app.setPath('appData', profile)
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppLogsPath(path.join(profile, 'logs'))
app.setAsDefaultProtocolClient = () => false
app.setLoginItemSettings = () => {}
globalShortcut.register = () => false
app.commandLine.appendSwitch('mute-audio')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app.on('session-created', session => {
  session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }))
})
const report = (...args) => fs.appendFileSync(path.join(root, 'results.log'), args.join(' ') + '\n')
report('START', profile)
const fail = e => {
  report('FAIL', e.stack || e)
  app.exit(1)
}
dialog.showErrorBox = (title, message) => fail(title + ' ' + message)
dialog.showMessageBoxSync = opts => { fail(JSON.stringify(opts)); return 0 }
const data = path.join(profile, 'LxDatas')
fs.mkdirSync(data, { recursive: true })
{
  const setting = { version: '2.1.0', 'common.langId': 'zh-cn', 'common.showChangeLog': false, 'common.tryAutoUpdate': false, 'tray.enable': false, 'common.isShowAnimation': false }
  fs.writeFileSync(path.join(data, 'config_v2.json'), JSON.stringify({ version: setting.version, setting }))
  fs.writeFileSync(path.join(data, 'data.json'), JSON.stringify({ viewPrevState: { url: '/list', query: { id: 'default' } } }))
}
const fixture = path.join(profile, 'silence.wav')
const wav = Buffer.alloc(44 + 8000 * 30, 128)
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32)
wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
fs.writeFileSync(fixture, wav)
const tracks = (prefix, count) => Array.from({ length: count }, (_, index) => ({
  id: prefix + index, name: prefix + ' Track ' + index, singer: 'Artist [' + (index % 13) + ']', source: 'local', interval: '00:30',
  meta: { filePath: fixture, songId: prefix + index, albumName: 'Album #' + (index % 25), picUrl: '', ext: 'wav' },
}))
const timeout = setTimeout(() => fail('Timeout'), 50000)
app.once('browser-window-created', (_, win) => {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.on('console-message', (_, details) => {
    if (details.level === 'error') report('renderer', details.message.slice(0, 350))
  })
  wc.once('did-finish-load', () => run(wc).catch(fail))
})

async function run(wc) {
  const db = global.lx.worker.dbService
  assert.equal(global.lxDataPath, data)
  const js = async code => {
    try {
      return await wc.executeJavaScript(code, true)
    } catch (e) {
      report('JS', code, await wc.executeJavaScript("location.hash + ' ' + document.querySelector('#my-list')?.innerText.slice(0, 500)"))
      throw e
    }
  }
  const until = async (code, label) => {
    for (let i = 0; i < 100; i++) {
      if (await js(code)) { report('PASS', label); return }
      await wait(75)
    }
    report('state', await js("location.hash + ' ' + document.querySelector('#my-list')?.innerText.slice(0, 400)"))
    throw Error(label)
  }
  await until('window.lxData?.userLists != null', 'app startup')
  {
    await db.createUserLists(0, [{ id: 'qa', name: 'QA list', locationUpdateTime: null }, { id: 'large', name: 'Large', locationUpdateTime: null }])
    await db.musicsAdd('qa', tracks('Test', 25), 'bottom')
    await db.musicsAdd('large', tracks('Large', 10000), 'bottom')
    await db.musicsAdd('default', tracks('Default', 115), 'bottom')
    wc.reload()
    await new Promise(resolve => wc.once('did-finish-load', resolve))
  }
  await until('window.lxData?.userLists?.length === 2', 'isolated lists loaded')
  await wait(500)
  await js(`window.el = s => document.querySelector(s)
    window.byLabel = label => [...document.querySelectorAll('[aria-label]')].find(n => n.getAttribute('aria-label') === label)
    window.findBox = () => el('#my-list input[placeholder*="Ctrl+F"]')
    window.typeQuery = text => { const e = findBox(); e.focus(); e.value = text; e.dispatchEvent(new Event('input', {bubbles:true})) }
    window.press = (key, ctrlKey=false) => findBox().dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey,bubbles:true}))
    window.containsText = text => el('#my-list')?.innerText.includes(text)
    window.nowId = () => window.lxData.playMusicInfo.musicInfo?.id
    window.hit = text => [...el('#my-list').querySelectorAll('[aria-label]')].find(n=>n.getAttribute('aria-label').startsWith(text + ' · '))
    if (!findBox()) el('a[href$="#/list"]')?.click(); true`)
  await until('!!findBox()', 'toolbar mounted')
  const snapshot = async name => {
    // Limit the screenshot to the app layout, excluding teleported dialogs.
    const key = await wc.insertCSS('#root > :not(#container) {visibility:hidden!important}')
    await wait(150)
    fs.writeFileSync(path.join(root, name + '.png'), (await wc.capturePage()).toPNG())
    await wc.removeInsertedCSS(key)
  }
  {
    await until("!!el('#my-list .default-list')", 'default list available')
    await js("el('#my-list .default-list').click()")
    await until("containsText('Default Track 0')", 'original list visible')
    await js("document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'f', ctrlKey:true, bubbles:true}))")
    await until("document.activeElement === findBox()", 'Ctrl+F focuses list search')
    await js("typeQuery('nonsense'); typeQuery('deFAULT Track 104')")
    await until("!!hit('Default Track 104') && containsText('找到 4 首')", 'case insensitive + latest input')
    await js("press('Enter')")
    await until("!!el('#my-list .selected')?.innerText.includes('Default Track 104')", 'keyboard jump to distant row')
    await js("typeQuery('Artist [3]')")
    await until("containsText('找到 9 首')", 'singer and brackets')
    await js("typeQuery('Album #24')")
    await until("containsText('找到 4 首')", 'album')
    await js("typeQuery('Nonexistent')")
    await until("containsText('未找到相关歌曲')", 'empty results')
    await js("press('Escape'); el('#my-list .label-content').click()")
    await until("!!byLabel('全部列表')", 'scope menu')
    await js("byLabel('全部列表').click(); typeQuery('Large Track')")
    const start = Date.now()
    await until("containsText('找到 10000 首')", 'all lists 10k search')
    const elapsed = Date.now() - start
    await snapshot('search')
    report('10k search incl debounce', elapsed, 'ms')
    assert.ok(await js("el('#my-list').querySelectorAll('strong').length < 80"))
    await js("typeQuery('Large Track 9876')")
    await until("!!hit('Large Track 9876')", 'cross-list match')
    await js("hit('Large Track 9876').click()")
    await until("location.hash.includes('id=large') && !!el('#my-list .selected')?.innerText.includes('Large Track 9876')", 'cross-list jump')
    await js("typeQuery('Test Track 24')")
    await until("!!hit('Test Track 24')", 'second list search')
    await js("press('Enter', true)")
    await until("nowId()==='Test24'", 'Ctrl+Enter starts original list')
    await until("!!byLabel('暂停')", 'local silent fixture playing')
    await snapshot('list')
    await js("typeQuery('Nonexistent')")
    await until("containsText('未找到相关歌曲')", 'active filter before Ctrl+L')
    await js("press('l', true)")
    await until("!findBox().value && !!el('#my-list .selected')", 'Ctrl+L clears filter and locates')
  }
  assert.deepEqual((await db.getListMusics('qa')).map(t => t.id), tracks('Test', 25).map(t => t.id))
  assert.equal((await db.getListMusics('large')).length, 10000)
  report('PASS original order preserved')
  clearTimeout(timeout)
  report('DONE')
  app.exit(0)
}
require('../dist/main.js')
