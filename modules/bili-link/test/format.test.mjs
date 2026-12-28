import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDuration, formatVideo } from '../lib/format.mjs'
import { normalizeCookie, normalizeSettings } from '../lib/settings.mjs'

function sample(overrides = {}) {
  return {
    title: '标题',
    uploader: 'UP主',
    duration: 65,
    page: 1,
    pageCount: 1,
    partTitle: '',
    url: 'https://www.bilibili.com/video/BV1RCHW62EGc/?p=1',
    description: '简介内容',
    stats: { view: 10, like: 2, reply: 1 },
    cookieProvided: false,
    subtitle: { status: 'ok', text: '字'.repeat(20), langDoc: '中文', totalChars: 20, error: '' },
    ...overrides,
  }
}

test('格式化时长', () => {
  assert.equal(formatDuration(65), '1:05')
  assert.equal(formatDuration(3661), '1:01:01')
})

test('格式化字幕并在超过上限时截断', () => {
  const text = formatVideo(sample(), { maxChars: 10 })
  assert.match(text, /标题：标题/)
  assert.match(text, /字幕（中文）：/)
  assert.match(text, /字幕已截断：总字数 20，以上为前 10 字/)
  assert.equal(text.includes('字'.repeat(11)), false)
})

test('没有 Cookie 时需要登录的提示', () => {
  const text = formatVideo(sample({
    subtitle: { status: 'need_login', text: '', langDoc: '', totalChars: 0, error: '' },
  }))
  assert.match(text, /需要先登录 B站才能读取/)
  assert.match(text, /B站 Cookie/)
})

test('已有 Cookie 但仍要求登录时提示检查 Cookie', () => {
  const text = formatVideo(sample({
    cookieProvided: true,
    subtitle: { status: 'need_login', text: '', langDoc: '', totalChars: 0, error: '' },
  }))
  assert.match(text, /检查设置中的 B站 Cookie/)
})

test('字幕读取失败时展示错误', () => {
  const text = formatVideo(sample({
    subtitle: { status: 'error', text: '', langDoc: '', totalChars: 0, error: 'HTTP 412' },
  }))
  assert.match(text, /字幕读取失败：HTTP 412/)
})

test('设置值会被限制在允许范围内', () => {
  const settings = normalizeSettings({ autoRead: false, maxChars: 99999, timeoutMs: 1, cookie: 'abc' })
  assert.deepEqual(settings, {
    autoRead: false,
    maxChars: 12000,
    timeoutMs: 2000,
    cookie: 'SESSDATA=abc',
  })
})

test('Cookie 去除换行并保留完整 Cookie', () => {
  assert.equal(normalizeCookie('Cookie: SESSDATA=x; bili_jct=y\r\n'), 'SESSDATA=x; bili_jct=y')
  assert.equal(normalizeCookie(''), '')
})
