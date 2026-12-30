import test from 'node:test'
import assert from 'node:assert/strict'
import { createBiliReader } from '../lib/read.mjs'
import { formatVideoRead } from '../lib/format.mjs'
import { BVID, TRACKS, fakeFetch } from './fake.mjs'

test('读 BV 号：标题、简介、选中的中文字幕和总字数', async () => {
  const reader = createBiliReader({ fetchImpl: fakeFetch() })
  const result = await reader.read(BVID)
  assert.equal(result.video.bvid, BVID)
  assert.equal(result.video.title, '测试视频')
  assert.equal(result.video.desc, '这是一段测试简介。')
  assert.equal(result.video.pagesCount, 2)
  assert.equal(result.page.index, 1)
  assert.equal(result.page.total, 2)
  assert.equal(result.page.cid, 1001)
  assert.equal(result.subtitle.available, true)
  assert.equal(result.subtitle.track.lan, 'zh-CN')
  assert.equal(result.subtitle.track.ai, false)
  assert.equal(result.subtitle.text, '你好\n世界')
  assert.equal(result.subtitle.segmentCount, 2)
  assert.equal(result.subtitle.totalChars, 5)
  assert.equal(JSON.stringify(result).includes('auth_key'), false)
})

test('链接里的 ?p=2 选第二 P，字幕请求用第二 P 的 cid', async () => {
  const calls = []
  const reader = createBiliReader({ fetchImpl: fakeFetch({ calls }) })
  const result = await reader.read('https://www.bilibili.com/video/BV1Gf4y1y7wc?p=2')
  assert.equal(result.page.index, 2)
  assert.equal(result.page.cid, 1002)
  assert.equal(result.page.part, '第二P')
  const dm = calls.find((call) => call.url.includes('/x/v2/dm/view'))
  assert.equal(new URL(dm.url).searchParams.get('oid'), '1002')
})

test('显式 part 覆盖链接里的分P；越界分P明确报错', async () => {
  const reader = createBiliReader({ fetchImpl: fakeFetch() })
  const result = await reader.read(BVID, { part: 2 })
  assert.equal(result.page.index, 2)
  await assert.rejects(() => reader.read(BVID, { part: 9 }), /分P 9 不存在（这条视频共 2 P）/)
})

test('短链解析到 BV 后读取，不请求落地页', async () => {
  const calls = []
  const reader = createBiliReader({ fetchImpl: fakeFetch({ calls }) })
  const result = await reader.read('https://b23.tv/AbC123')
  assert.equal(result.video.bvid, BVID)
  assert.equal(result.page.index, 2)
  assert.equal(calls.some((call) => call.url.includes('www.bilibili.com')), false)
})

test('同一个视频第二次读命中内存缓存，不再请求', async () => {
  const calls = []
  const reader = createBiliReader({ fetchImpl: fakeFetch({ calls }) })
  await reader.read(BVID)
  const firstCount = calls.length
  const again = await reader.read(BVID)
  assert.equal(again.video.title, '测试视频')
  assert.equal(calls.length, firstCount)
})

test('缓存关闭（ttlMs=0）时每次都重新请求', async () => {
  const calls = []
  const reader = createBiliReader({ fetchImpl: fakeFetch({ calls }) })
  await reader.read(BVID, { ttlMs: 0 })
  const firstCount = calls.length
  await reader.read(BVID, { ttlMs: 0 })
  assert.ok(calls.length > firstCount)
})

test('缓存过期后会重新请求', async () => {
  const calls = []
  let now = 1_000_000
  const reader = createBiliReader({ fetchImpl: fakeFetch({ calls }), now: () => now })
  await reader.read(BVID, { ttlMs: 1000 })
  const firstCount = calls.length
  now += 5000
  await reader.read(BVID, { ttlMs: 1000 })
  assert.ok(calls.length > firstCount)
})

test('选英文字幕', async () => {
  const reader = createBiliReader({ fetchImpl: fakeFetch() })
  const result = await reader.read(BVID, { lang: 'en' })
  assert.equal(result.subtitle.track.lan, 'en')
  assert.equal(result.subtitle.text, 'Hello world')
})

test('视频没有字幕轨时如实标记，消息里说没取到', async () => {
  const reader = createBiliReader({ fetchImpl: fakeFetch({ tracks: [] }) })
  const result = await reader.read(BVID)
  assert.equal(result.subtitle.available, false)
  assert.equal(result.subtitle.reason, 'no-tracks')
  assert.equal(result.subtitle.text, '')
  const message = formatVideoRead(result)
  assert.match(message, /标题：测试视频/)
  assert.match(message, /字幕：没取到/)
})

test('字幕文件是空的也单独标记', async () => {
  const reader = createBiliReader({
    fetchImpl: fakeFetch({
      tracks: [TRACKS[0]],
      subtitles: { '/bfs/ai_subtitle/prod/ai.json': { body: [] } },
    }),
  })
  const result = await reader.read(BVID)
  assert.equal(result.subtitle.available, false)
  assert.equal(result.subtitle.reason, 'empty')
  assert.match(formatVideoRead(result), /字幕：字幕文件是空的/)
})

test('字幕下载失败会重试一次，最后标记失败原因', async () => {
  const calls = []
  const base = fakeFetch({ calls })
  const reader = createBiliReader({
    fetchImpl: async (url, options) => {
      if (String(url).includes('aisubtitle.hdslb.com')) throw new Error('网络断了')
      return base(url, options)
    },
  })
  const result = await reader.read(BVID, { ttlMs: 0 })
  assert.equal(result.subtitle.available, false)
  assert.equal(result.subtitle.reason, 'download-failed')
  assert.match(result.subtitle.error, /网络断了/)
  assert.match(formatVideoRead(result), /字幕：读取失败（网络断了）/)
  // 字幕请求两次（重试），第二遍重新拿了字幕轨
  assert.equal(calls.filter((call) => call.url.includes('/x/v2/dm/view')).length, 2)
})

test('输入里认不出视频时抛清楚错误', async () => {
  const reader = createBiliReader({ fetchImpl: fakeFetch() })
  await assert.rejects(() => reader.read('没有视频'), /没认出 B 站视频/)
})
