import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { extractVideoRefs, mixinKeyFromUrls, refKey, selectSubtitle, signQuery } from '../lib/bilibili.mjs'

test('从聊天文本中提取 BV、av 链接和分P', () => {
  const refs = extractVideoRefs('看看 https://www.bilibili.com/video/BV1RCHW62EGc/?p=2 和 av170001')
  assert.deepEqual(refs, [
    { kind: 'video', bvid: 'BV1RCHW62EGc', page: 2 },
    { kind: 'video', aid: 170001, page: 1 },
  ])
})

test('识别 b23 短链和移动端链接', () => {
  const refs = extractVideoRefs('短链 b23.tv/abc123，还有 https://m.bilibili.com/video/av170001?p=3')
  assert.deepEqual(refs, [
    { kind: 'short', url: 'https://b23.tv/abc123' },
    { kind: 'video', aid: 170001, page: 3 },
  ])
})

test('同一个视频只保留一次', () => {
  const refs = extractVideoRefs('BV1RCHW62EGc 和 BV1RCHW62EGc')
  assert.equal(refs.length, 1)
  assert.equal(refKey(refs[0]), 'bv:BV1RCHW62EGc:1')
})

test('忽略非 B站链接和 B站非视频链接', () => {
  assert.deepEqual(extractVideoRefs('https://example.com/video/BV1RCHW62EGc'), [])
  assert.deepEqual(extractVideoRefs('https://www.bilibili.com/read/cv123456'), [])
  assert.deepEqual(extractVideoRefs('没有视频'), [])
})

test('按 B站规则计算 WBI mixin key', () => {
  const img = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png'
  const sub = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
  assert.equal(mixinKeyFromUrls(img, sub), 'ea1db124af3c7062474693fa704f4ff8')
})

test('WBI 查询参数排序并签名', () => {
  const key = 'ea1db124af3c7062474693fa704f4ff8'
  const query = signQuery({ bvid: 'BV1RCHW62EGc', cid: 123 }, key, 1700000000)
  const params = new URLSearchParams(query)
  assert.equal(params.get('bvid'), 'BV1RCHW62EGc')
  assert.equal(params.get('cid'), '123')
  assert.equal(params.get('wts'), '1700000000')
  const expected = createHash('md5')
    .update(`bvid=BV1RCHW62EGc&cid=123&wts=1700000000${key}`)
    .digest('hex')
  assert.equal(params.get('w_rid'), expected)
})

test('优先选择未锁定的中文字幕', () => {
  const subtitles = [
    { lan: 'en-US', lan_doc: 'English', subtitle_url: 'https://i0.hdslb.com/en.json' },
    { lan: 'ai-zh', lan_doc: '中文（AI生成）', subtitle_url: 'https://i0.hdslb.com/zh.json' },
  ]
  const picked = selectSubtitle(subtitles)
  assert.equal(picked.lan, 'ai-zh')
})
