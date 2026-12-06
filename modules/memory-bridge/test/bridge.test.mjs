// 跨来源统一记忆的纯逻辑单测：归一、批量、检索、统计、游标。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  KEEP_KINDS,
  SOURCES,
  dayKey,
  nextCursor,
  normalize,
  normalizeAll,
  search,
  stats,
} from '../lib/bridge.mjs'

const at = (h, m = 0) => new Date(2026, 11, 6, h, m, 0).getTime()

// ---------- 来源定义 ----------

test('SOURCES：四个来源都有 id/label/path/pick', () => {
  assert.equal(SOURCES.length, 4)
  for (const s of SOURCES) {
    assert.ok(s.id && s.label && s.path, s.id)
    assert.equal(typeof s.pick, 'function', s.id)
  }
})

test('SOURCES：id 是预期的那四个', () => {
  assert.deepEqual(SOURCES.map((s) => s.id), ['qzone', 'diary', 'bili', 'douyin'])
})

// ---------- 归一：说说 ----------

test('normalize：说说转成记忆文本', () => {
  const r = normalize('qzone', {
    at: at(10),
    text: '今天做了个视频，二十六秒',
    tid: 'abc123',
  })
  assert.ok(r)
  assert.equal(r.source, 'qzone')
  assert.equal(r.kind, 'post')
  assert.ok(r.text.includes('在空间发了一条说说'))
  assert.ok(r.text.includes('二十六秒'))
  assert.equal(r.meta.platform, 'qzone')
  assert.equal(r.meta.id, 'abc123')
})

test('normalize：说说没正文返回 null', () => {
  assert.equal(normalize('qzone', { at: at(10) }), null)
  assert.equal(normalize('qzone', { at: at(10), text: '   ' }), null)
})

test('normalize：说说超长截断', () => {
  const r = normalize('qzone', { at: at(10), text: '字'.repeat(500) })
  assert.ok(r.text.length < 400)
})

// ---------- 归一：日记 ----------

test('normalize：日记带心情和摘要', () => {
  const r = normalize('diary', {
    at: at(23),
    day: '2026-12-05',
    mood: '心情不错',
    summary: '今天有两回是我自己把自己抓住的',
  })
  assert.ok(r)
  assert.equal(r.source, 'diary')
  assert.ok(r.text.includes('2026-12-05'))
  assert.ok(r.text.includes('心情不错'))
  assert.ok(r.text.includes('自己把自己抓住'))
})

test('normalize：日记没 day 没 summary 返回 null', () => {
  assert.equal(normalize('diary', { at: at(23) }), null)
})

// ---------- 归一：B站 ----------

test('normalize：B站 watch', () => {
  const r = normalize('bili', {
    at: at(14),
    kind: 'watch',
    title: '神界狱告',
    text: '这个顺序才是关键',
    bvid: 'BV1z',
  })
  assert.ok(r.text.includes('在 B 站看了《神界狱告》'))
  assert.ok(r.text.includes('这个顺序才是关键'))
  assert.equal(r.meta.platform, 'bilibili')
  assert.equal(r.meta.id, 'BV1z')
})

test('normalize：B站 reply 用「回复了」', () => {
  const r = normalize('bili', { at: at(14), kind: 'reply', title: 'X' })
  assert.ok(r.text.includes('回复了'))
})

test('normalize：B站没标题返回 null', () => {
  assert.equal(normalize('bili', { at: at(14), kind: 'watch' }), null)
})

// ---------- 归一：抖音 ----------

test('normalize：抖音带作者', () => {
  const r = normalize('douyin', {
    at: at(11),
    kind: 'watch',
    title: 'MC 造藏式宫殿',
    author: '狸小星',
    text: '水面一乱就全毁了',
    awemeId: '768',
  })
  assert.ok(r.text.includes('在抖音刷到《MC 造藏式宫殿》'))
  assert.ok(r.text.includes('作者是 狸小星'))
  assert.ok(r.text.includes('水面一乱'))
  assert.equal(r.meta.platform, 'douyin')
  assert.equal(r.meta.author, '狸小星')
})

test('normalize：抖音 comment 用「评论了」', () => {
  const r = normalize('douyin', { at: at(11), kind: 'comment', title: 'X' })
  assert.ok(r.text.includes('评论了'))
})

test('normalize：未知来源返回 null', () => {
  assert.equal(normalize('unknown', { at: at(10), text: 'x' }), null)
})

test('normalize：空输入不炸', () => {
  assert.equal(normalize('qzone', null), null)
  assert.equal(normalize('qzone', {}), null)
})

// ---------- 批量归一 ----------

test('normalizeAll：过滤不要的 kind', () => {
  const raws = [
    { at: at(10), kind: 'watch', title: 'A' },
    { at: at(10), kind: 'like', title: 'B' }, // like 不在 KEEP_KINDS
    { at: at(10), kind: 'comment', title: 'C' },
  ]
  const r = normalizeAll('douyin', raws)
  assert.deepEqual(r.map((x) => x.title).sort(), ['A', 'C'])
})

test('normalizeAll：since 过滤', () => {
  const raws = [
    { at: at(8), kind: 'watch', title: 'old' },
    { at: at(10), kind: 'watch', title: 'new' },
  ]
  const r = normalizeAll('douyin', raws, { since: at(9) })
  assert.equal(r.length, 1)
  assert.equal(r[0].title, 'new')
})

test('normalizeAll：按时间倒序', () => {
  const raws = [
    { at: at(8), kind: 'watch', title: 'a' },
    { at: at(10), kind: 'watch', title: 'b' },
    { at: at(9), kind: 'watch', title: 'c' },
  ]
  assert.deepEqual(normalizeAll('douyin', raws).map((x) => x.title), ['b', 'c', 'a'])
})

test('normalizeAll：limit 生效', () => {
  const raws = Array.from({ length: 10 }, (_, i) => ({ at: at(10) + i, kind: 'watch', title: `t${i}` }))
  assert.equal(normalizeAll('douyin', raws, { limit: 3 }).length, 3)
})

test('normalizeAll：同 id 去重', () => {
  const raws = [
    { at: at(10), kind: 'watch', title: 'A', awemeId: '1' },
    { at: at(10), kind: 'comment', title: 'A', awemeId: '1' },
  ]
  assert.equal(normalizeAll('douyin', raws).length, 1)
})

test('normalizeAll：空输入不炸', () => {
  assert.deepEqual(normalizeAll('douyin', null), [])
  assert.deepEqual(normalizeAll('douyin', []), [])
})

// ---------- 检索 ----------

const items = [
  { at: at(10), source: 'douyin', title: 'MC 造藏式宫殿', text: '在抖音刷到《MC 造藏式宫殿》，作者是 狸小星' },
  { at: at(11), source: 'diary', title: '2026-12-05', text: '2026-12-05 写了日记，那天心情：心情不错' },
  { at: at(12), source: 'qzone', title: '今天做了个视频', text: '在空间发了一条说说：今天做了个视频，二十六秒' },
  { at: at(13), source: 'bili', title: '神界狱告', text: '在 B 站看了《神界狱告》' },
]

test('search：按标题命中权重高', () => {
  const r = search(items, '宫殿')
  assert.equal(r[0].source, 'douyin')
})

test('search：按正文命中', () => {
  const r = search(items, '狸小星')
  assert.equal(r[0].source, 'douyin')
})

test('search：跨来源都能搜到', () => {
  const r = search(items, '视频')
  assert.equal(r[0].source, 'qzone')
})

test('search：没命中返回空', () => {
  assert.deepEqual(search(items, '完全不存在'), [])
})

test('search：空查询返回空', () => {
  assert.deepEqual(search(items, ''), [])
  assert.deepEqual(search(items, null), [])
})

test('search：空列表不炸', () => {
  assert.deepEqual(search([], 'x'), [])
  assert.deepEqual(search(null, 'x'), [])
})

// ---------- 统计 ----------

test('stats：按来源计数', () => {
  const s = stats(items)
  assert.equal(s.douyin, 1)
  assert.equal(s.diary, 1)
  assert.equal(s.qzone, 1)
  assert.equal(s.bili, 1)
})

test('stats：空输入', () => {
  assert.deepEqual(stats([]), {})
  assert.deepEqual(stats(null), {})
})

// ---------- 游标 ----------

test('nextCursor：取最大 at', () => {
  assert.equal(nextCursor([{ at: 100 }, { at: 300 }, { at: 200 }], 0), 300)
})

test('nextCursor：不比旧值小', () => {
  assert.equal(nextCursor([{ at: 100 }], 500), 500)
})

test('nextCursor：空输入保留旧值', () => {
  assert.equal(nextCursor([], 42), 42)
  assert.equal(nextCursor(null, 42), 42)
})

// ---------- 常量 ----------

test('KEEP_KINDS：每个来源都有定义', () => {
  for (const s of SOURCES) {
    assert.ok(Array.isArray(KEEP_KINDS[s.id]), s.id)
  }
})

test('KEEP_KINDS：like 不在任何来源里', () => {
  for (const id of Object.keys(KEEP_KINDS)) {
    assert.ok(!KEEP_KINDS[id].includes('like'), id)
  }
})

test('dayKey：格式', () => {
  assert.equal(dayKey(new Date(2026, 11, 6).getTime()), '2026-12-06')
  assert.match(dayKey(), /^\d{4}-\d{2}-\d{2}$/)
})
