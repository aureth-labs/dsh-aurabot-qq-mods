// 链接库纯逻辑单测：URL 提取、平台识别、时长解析、去重、检索打分。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  cnToNum,
  dedupeKey,
  extractBvid,
  extractDuration,
  extractUrls,
  formatDuration,
  mergeRecords,
  platformOf,
  rank,
  render,
  score,
  shouldMerge,
} from '../lib/links.mjs'

// ---------- URL 提取 ----------

test('extractUrls：抽出 http/https 链接', () => {
  const s = '看这个 https://www.bilibili.com/video/BV1xx411c7mD 挺好的'
  assert.deepEqual(extractUrls(s), ['https://www.bilibili.com/video/BV1xx411c7mD'])
})

test('extractUrls：多个链接、去重、保序', () => {
  const s = 'https://a.com/1 和 https://b.com/2 还有 https://a.com/1'
  assert.deepEqual(extractUrls(s), ['https://a.com/1', 'https://b.com/2'])
})

test('extractUrls：去掉中文标点尾巴', () => {
  const s = '看 https://b23.tv/abc，然后'
  assert.deepEqual(extractUrls(s), ['https://b23.tv/abc'])
})

test('extractUrls：跳过图片资源', () => {
  const s = 'https://x.com/a.png https://x.com/b.jpg https://x.com/c'
  assert.deepEqual(extractUrls(s), ['https://x.com/c'])
})

test('extractUrls：没链接返回空数组', () => {
  assert.deepEqual(extractUrls('今天天气不错'), [])
  assert.deepEqual(extractUrls(''), [])
  assert.deepEqual(extractUrls(null), [])
})

test('extractBvid：从文字里抽 BV 号', () => {
  assert.equal(extractBvid('BV1xx411c7mD 这个'), 'BV1xx411c7mD')
  assert.equal(extractBvid('没有号'), '')
})

// ---------- 平台 ----------

test('platformOf：认得主流平台', () => {
  assert.equal(platformOf('https://www.bilibili.com/video/BV1xx').id, 'bili')
  assert.equal(platformOf('https://b23.tv/abc').id, 'bili')
  assert.equal(platformOf('https://v.douyin.com/xyz').id, 'douyin')
  assert.equal(platformOf('https://youtu.be/abc').id, 'youtube')
  assert.equal(platformOf('https://www.zhihu.com/question/1').id, 'zhihu')
  assert.equal(platformOf('https://github.com/a/b').id, 'github')
})

test('platformOf：不认识的归到 web', () => {
  assert.equal(platformOf('https://example.com/x').id, 'web')
})

test('platformOf：非法 URL 返回 null', () => {
  assert.equal(platformOf('不是链接'), null)
  assert.equal(platformOf(''), null)
})

// ---------- 时长 ----------

test('extractDuration：mm:ss', () => {
  assert.deepEqual(extractDuration('4:41'), { text: '4:41', seconds: 281 })
  assert.deepEqual(extractDuration('04:41'), { text: '04:41', seconds: 281 })
})

test('extractDuration：h:mm:ss', () => {
  assert.deepEqual(extractDuration('1:04:41'), { text: '1:04:41', seconds: 3881 })
})

test('extractDuration：X分Y秒', () => {
  assert.deepEqual(extractDuration('4分41秒'), { text: '4:41', seconds: 281 })
  assert.deepEqual(extractDuration('4 分 41 秒'), { text: '4:41', seconds: 281 })
})

test('extractDuration：中文数字（就是那条 4:41 的写法）', () => {
  assert.deepEqual(extractDuration('四分四十一秒'), { text: '4:41', seconds: 281 })
  assert.deepEqual(extractDuration('那条四分四十一秒的'), { text: '4:41', seconds: 281 })
})

test('extractDuration：纯秒数', () => {
  assert.deepEqual(extractDuration('281秒'), { text: '4:41', seconds: 281 })
})

test('extractDuration：从长句里挑出来', () => {
  const r = extractDuration('你发我的那条四分四十一秒，我还没看完')
  assert.equal(r.seconds, 281)
})

test('extractDuration：没有时长返回 null', () => {
  assert.equal(extractDuration('今天天气不错'), null)
  assert.equal(extractDuration(''), null)
})

test('extractDuration：不把日期当时长', () => {
  // 2026-12-02 这种不该被识别成 12:02
  const r = extractDuration('2026-12-02')
  assert.ok(r === null || r.seconds !== 722, `不该把日期当 12:02，实际 ${JSON.stringify(r)}`)
})

test('cnToNum：中文数字', () => {
  assert.equal(cnToNum('四'), 4)
  assert.equal(cnToNum('四十一'), 41)
  assert.equal(cnToNum('十'), 10)
  assert.equal(cnToNum('二十'), 20)
  assert.equal(cnToNum('五十九'), 59)
  assert.equal(cnToNum('7'), 7)
})

test('formatDuration：秒数转文字', () => {
  assert.equal(formatDuration(281), '4:41')
  assert.equal(formatDuration(59), '0:59')
  assert.equal(formatDuration(3881), '1:04:41')
  assert.equal(formatDuration(0), '0:00')
})

// ---------- 去重 ----------

test('dedupeKey：B站按 BV 号归一，长短链算同一条', () => {
  const a = dedupeKey('https://www.bilibili.com/video/BV1xx411c7mD')
  const b = dedupeKey('https://b23.tv/short', { bvid: 'BV1xx411c7mD' })
  const c = dedupeKey('https://m.bilibili.com/video/BV1xx411c7mD?p=1')
  assert.equal(a, b)
  assert.equal(a, c)
  assert.ok(a.startsWith('bili:'))
})

test('dedupeKey：其他平台去 www、去 query、去尾斜杠', () => {
  assert.equal(
    dedupeKey('https://www.example.com/a/b/?x=1'),
    dedupeKey('https://example.com/a/b'),
  )
})

test('dedupeKey：非法 URL 退化成小写原文', () => {
  assert.equal(dedupeKey('ABC'), 'abc')
})

test('shouldMerge：同一条返回 true', () => {
  const a = { url: 'https://www.bilibili.com/video/BV1xx411c7mD' }
  const b = { url: 'https://b23.tv/x', bvid: 'BV1xx411c7mD' }
  assert.equal(shouldMerge(a, b), true)
})

test('shouldMerge：不同内容返回 false', () => {
  const a = { url: 'https://www.bilibili.com/video/BV1xx411c7mD' }
  const b = { url: 'https://www.bilibili.com/video/BV1yy411c7mD' }
  assert.equal(shouldMerge(a, b), false)
})

test('mergeRecords：新记录覆盖旧记录，但旧备注保留', () => {
  const old = { url: 'https://a.com/1', title: '旧标题', note: '四分四十一秒', at: 100, sources: ['owner'], tags: ['x'] }
  const neo = { url: 'https://a.com/1', title: '新标题', note: '', at: 200, sources: ['self'], tags: ['y'] }
  const m = mergeRecords(old, neo)
  assert.equal(m.title, '新标题')
  assert.equal(m.note, '四分四十一秒') // 旧备注没被空值冲掉
  assert.equal(m.at, 200)
  assert.deepEqual(m.sources, ['owner', 'self'])
  assert.deepEqual(m.tags, ['x', 'y'])
  assert.equal(m.firstAt, 100)
})

test('mergeRecords：任一侧为空时返回另一侧', () => {
  const a = { url: 'x' }
  assert.equal(mergeRecords(null, a), a)
  assert.equal(mergeRecords(a, null), a)
})

// ---------- 检索 ----------

const rec1 = {
  url: 'https://www.bilibili.com/video/BV1aa411c7mD',
  title: '就看着她呼吸',
  note: '4分41秒，讲呼吸的',
  author: '某人',
  platform: 'bili',
  platformName: 'B站',
  duration: '4:41',
  seconds: 281,
  tags: [],
  at: 1000,
}

const rec2 = {
  url: 'https://www.bilibili.com/video/BV1bb411c7mD',
  title: '南北朝时代（49）',
  note: '',
  author: '稚嫩的魔法师',
  platform: 'bili',
  platformName: 'B站',
  duration: '1:12:30',
  seconds: 4350,
  tags: [],
  at: 2000,
}

test('score：标题命中给分', () => {
  assert.ok(score(rec1, '呼吸') > 0)
  assert.equal(score(rec1, '南北朝'), 0)
})

test('score：时长精确命中给高分（这就是那条 4:41 的场景）', () => {
  const s = score(rec1, '4:41')
  assert.ok(s >= 10, `应该 >= 10，实际 ${s}`)
})

test('score：中文时长也能命中', () => {
  assert.ok(score(rec1, '四分四十一秒') >= 10)
  assert.ok(score(rec1, '4分41秒') >= 10)
})

test('score：作者命中', () => {
  assert.ok(score(rec2, '稚嫩') > 0)
})

test('score：平台命中', () => {
  assert.ok(score(rec1, 'B站') > 0)
})

test('score：空查询返回 0', () => {
  assert.equal(score(rec1, ''), 0)
  assert.equal(score(null, 'x'), 0)
})

test('rank：按分数排序，时长命中最靠前', () => {
  const hits = rank([rec2, rec1], '4:41', 5)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].title, '就看着她呼吸')
})

test('rank：同分按时间新的在前', () => {
  const a = { ...rec2, title: '同样的词', at: 1000 }
  const b = { ...rec2, title: '同样的词', at: 3000 }
  const hits = rank([a, b], '同样的词', 5)
  assert.equal(hits[0].at, 3000)
})

test('rank：limit 生效', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ ...rec1, title: `呼吸 ${i}`, at: i }))
  assert.equal(rank(many, '呼吸', 3).length, 3)
})

test('rank：没命中返回空数组', () => {
  assert.deepEqual(rank([rec1, rec2], '完全不相关的词'), [])
})

test('render：带上标题、时长、平台、地址', () => {
  const t = render(rec1)
  assert.ok(t.includes('就看着她呼吸'))
  assert.ok(t.includes('4:41'))
  assert.ok(t.includes('B站'))
  assert.ok(t.includes('https://'))
  assert.ok(t.includes('4分41秒')) // 备注
})
