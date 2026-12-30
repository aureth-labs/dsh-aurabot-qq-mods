import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clipText,
  extractPage,
  extractVideoRef,
  normalizeSegments,
  pickSubtitleTrack,
  publicTrack,
  subtitleText,
} from '../lib/parse.mjs'
import { TRACKS } from './fake.mjs'

test('认出文字里的 BV 号，并把小写前缀统一成 BV', () => {
  assert.deepEqual(extractVideoRef('看看这个 BV1Gf4y1y7wc 视频'), { kind: 'bvid', bvid: 'BV1Gf4y1y7wc', page: 1 })
  assert.deepEqual(extractVideoRef('bv1Gf4y1y7wc'), { kind: 'bvid', bvid: 'BV1Gf4y1y7wc', page: 1 })
})

test('认出带 ?p= 的 B 站链接和 av 号', () => {
  assert.deepEqual(extractVideoRef('https://www.bilibili.com/video/BV1Gf4y1y7wc/?p=2&spm_id_from=333.1007'), {
    kind: 'bvid',
    bvid: 'BV1Gf4y1y7wc',
    page: 2,
  })
  assert.deepEqual(extractVideoRef('https://m.bilibili.com/video/av288571926'), { kind: 'aid', aid: '288571926', page: 1 })
  assert.equal(extractPage('https://www.bilibili.com/video/BV1Gf4y1y7wc?p=5'), 5)
})

test('别把别的域名的 p 当成 B 站分P', () => {
  assert.equal(extractPage('https://example.com/watch?p=2 和 BV1Gf4y1y7wc'), 1)
  assert.equal(extractPage('https://www.bilibili.com/video/BV1Gf4y1y7wc'), 1)
})

test('短链带不带协议都认，也只认 B 站短链域名', () => {
  assert.deepEqual(extractVideoRef('https://b23.tv/AbC123?share_source=copy'), {
    kind: 'short',
    url: 'https://b23.tv/AbC123',
    page: 1,
  })
  assert.deepEqual(extractVideoRef('b23.tv/AbC123'), { kind: 'short', url: 'https://b23.tv/AbC123', page: 1 })
  assert.equal(extractVideoRef('https://example.com/watch?v=1'), null)
})

test('认不出的输入返回 null', () => {
  assert.equal(extractVideoRef('BV123'), null)
  assert.equal(extractVideoRef('没有视频的链接'), null)
  assert.equal(extractVideoRef('BV1Gf4y1y7wcX'), null)
})

test('选字幕：中文偏好下人工 CC 先于 AI 中文', () => {
  assert.equal(pickSubtitleTrack(TRACKS, 'zh').lan, 'zh-CN')
  assert.equal(pickSubtitleTrack(TRACKS, 'en').lan, 'en')
  assert.equal(pickSubtitleTrack(TRACKS, 'auto').lan, 'zh-CN')
})

test('选字幕：只有 AI 中文时也能选中它', () => {
  const onlyAi = [TRACKS[0]]
  assert.equal(pickSubtitleTrack(onlyAi, 'zh').lan, 'ai-zh')
})

test('选字幕：语言偏好匹配不到时按自动优先级兜底；没有可用轨返回 null', () => {
  assert.equal(pickSubtitleTrack(TRACKS, 'ja').lan, 'zh-CN')
  assert.equal(pickSubtitleTrack([], 'zh'), null)
  assert.equal(pickSubtitleTrack([{ lan: 'zh-CN', lan_doc: '中文' }], 'zh'), null)
})

test('字幕正文一句一行，丢掉空句', () => {
  const segments = normalizeSegments([
    { from: 0, to: 1, content: ' 你好 ' },
    { from: 1, to: 2, content: '\n' },
    { from: 2, to: 3, content: '世界' },
  ])
  assert.equal(segments.length, 2)
  assert.equal(subtitleText(segments), '你好\n世界')
  assert.equal(subtitleText([]), '')
})

test('按字符截取字幕并报告后续', () => {
  const clip = clipText('你好世界', { offset: 1, limit: 2 })
  assert.equal(clip.text, '好世')
  assert.equal(clip.start, 1)
  assert.equal(clip.end, 3)
  assert.equal(clip.total, 4)
  assert.equal(clip.hasMore, true)
  assert.equal(clipText('你好', { offset: 99, limit: 2 }).text, '')
})

test('对外的字幕轨信息不带 auth_key 地址', () => {
  const track = publicTrack(TRACKS[0])
  assert.deepEqual(track, { lan: 'ai-zh', lanDoc: '中文（自动生成）', ai: true })
  assert.equal('subtitle_url' in track, false)
})
