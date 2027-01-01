import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildBgUrl, encodePath, toCssUrl } from '../src/common/utils/common.ts'

// Mirrors the CSS Syntax url-token rules that drop a background:
// an unquoted url() is a bad token when it contains ' or ", and ) ends the token.
const unquotedCssUrlIsValid = (value) => {
  if (!value.startsWith('url(') || !value.endsWith(')')) return false
  const inner = value.slice(4, -1).trim()
  if (inner.startsWith('"') || inner.startsWith('\'')) return false
  for (const ch of inner) {
    if (ch == '\'' || ch == '"' || ch == ')' || ch == '\\' || /\s/.test(ch)) return false
  }
  return true
}

const quotedCssUrl = (value) => {
  assert.match(value, /^url\(".*?"\)$/)
  const inner = value.slice(5, -2)
  assert.equal(inner.includes('\''), false)
  assert.equal(inner.includes('('), false)
  assert.equal(inner.includes(')'), false)
  assert.equal(inner.includes('"'), false)
  return inner
}

test('apostrophe in a Windows profile path becomes a valid CSS file url', () => {
  // pathToFileURL on Windows keeps "'" literal. This is the href for
  // C:\Users\a'su's\AppData\Roaming\lx-music-desktop\LxDatas\theme_images\<file>
  const fileUrl = 'file:///C:/Users/a\'su\'s/AppData/Roaming/lx-music-desktop/LxDatas/theme_images/user_theme_1795702667302_1795703051097.jpg'
  const legacy = `url(${fileUrl})`
  const cssUrl = toCssUrl(fileUrl)

  assert.equal(unquotedCssUrlIsValid(legacy), false)
  const inner = quotedCssUrl(cssUrl)
  assert.equal(
    inner,
    'file:///C:/Users/a%27su%27s/AppData/Roaming/lx-music-desktop/LxDatas/theme_images/user_theme_1795702667302_1795703051097.jpg',
  )
  assert.equal(
    decodeURI(inner),
    'file:///C:/Users/a\'su\'s/AppData/Roaming/lx-music-desktop/LxDatas/theme_images/user_theme_1795702667302_1795703051097.jpg',
  )
})

test('parentheses in a file url are encoded so they do not end the CSS token', () => {
  const fileUrl = 'file:///C:/Users/theme%20(1)/bg.jpg'
  const legacy = `url(${fileUrl})`
  assert.equal(unquotedCssUrlIsValid(legacy), false)
  assert.equal(quotedCssUrl(toCssUrl(fileUrl)), 'file:///C:/Users/theme%20%281%29/bg.jpg')
})

test('buildBgUrl round-trips a data directory that contains quotes and parentheses', () => {
  const dataPath = '/tmp/a\'su\'s/theme (1)'
  const fileName = 'user_theme.jpg'
  const cssUrl = buildBgUrl(fileName, dataPath)
  const inner = quotedCssUrl(cssUrl)
  assert.equal(fileURLToPath(inner), `${dataPath}/${fileName}`)
  assert.equal(unquotedCssUrlIsValid(`url(${encodePath(`${dataPath}/${fileName}`)})`), false)
})

test('plain paths stay loadable and only gain CSS quotes', () => {
  const dataPath = '/tmp/lx-music-desktop/theme_images'
  const cssUrl = buildBgUrl('bg.png', dataPath)
  const inner = quotedCssUrl(cssUrl)
  assert.equal(inner, encodePath(`${dataPath}/bg.png`))
  assert.equal(fileURLToPath(inner), `${dataPath}/bg.png`)
})

test('hash and percent in the directory are encoded once', () => {
  const dataPath = '/tmp/a#b%c'
  const inner = quotedCssUrl(buildBgUrl('bg.png', dataPath))
  assert.equal(inner.includes('%23'), true)
  assert.equal(inner.includes('%25'), true)
  assert.equal(inner.includes('%2525'), false)
  assert.equal(fileURLToPath(inner), `${dataPath}/bg.png`)
})

test('a literal percent sequence in the file name is not encoded twice', () => {
  const inner = quotedCssUrl(buildBgUrl('%27.jpg', '/tmp/themes'))
  assert.match(inner, /%2527\.jpg$/)
  assert.equal(fileURLToPath(inner), '/tmp/themes/%27.jpg')
})

test('remote background urls are quoted and their quotes and parentheses are encoded', () => {
  const cssUrl = buildBgUrl('https://example.com/a\'b(1).jpg', '/ignored')
  assert.equal(quotedCssUrl(cssUrl), 'https://example.com/a%27b%281%29.jpg')
})

test('quotes and backslashes inside the url are escaped for a CSS string', () => {
  assert.equal(toCssUrl('https://example.com/a"b.jpg'), 'url("https://example.com/a\\"b.jpg")')
  assert.equal(toCssUrl('https://example.com/a\\b.jpg'), 'url("https://example.com/a\\\\b.jpg")')
})
