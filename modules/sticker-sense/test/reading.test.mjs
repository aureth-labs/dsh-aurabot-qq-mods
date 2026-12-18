// 表情语义解读的纯逻辑单测：提示词、解析、缓存、检索、质量自检。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  MAX_READING_CHARS,
  TTL_MS,
  cacheUsable,
  dayKey,
  looksThin,
  parseReading,
  readingPrompt,
  render,
  search,
} from '../lib/reading.mjs'

// ---------- 提示词 ----------

test('readingPrompt：问五件事，不是「描述这张图」', () => {
  const p = readingPrompt({ name: '委屈巴巴', tags: ['委屈', '卖萌'] })
  assert.ok(p.includes('委屈巴巴'))
  assert.ok(p.includes('委屈、卖萌'))
  assert.ok(p.includes('图上的文字'))
  assert.ok(p.includes('什么场合适合发'))
  assert.ok(p.includes('有没有梗'))
  assert.ok(!p.includes('请描述这张图'))
})

test('readingPrompt：没有名字和标签也能构造', () => {
  const p = readingPrompt({})
  assert.ok(p.includes('请解读这个 QQ 表情包'))
  assert.ok(p.includes('五件事'))
})

test('readingPrompt：带线索时附上', () => {
  const p = readingPrompt({ hint: 'QQ 给的描述是「一只猫」' })
  assert.ok(p.includes('一只猫'))
})

test('readingPrompt：明确要求别编梗', () => {
  const p = readingPrompt({ name: 'x' })
  assert.ok(p.includes('别编'))
})

// ---------- 解析 ----------

test('parseReading：结构化五段能拆出来', () => {
  const text = [
    '1. 一只橘猫瘫在沙发上，眼睛半闭。',
    '2. 无',
    '3. 累到不想动，摆烂。',
    '4. 加班到深夜，对方问还在忙吗。',
    '5. 不确定',
  ].join('\n')
  const r = parseReading(text)
  assert.equal(r.ok, true)
  assert.equal(r.structured, true)
  assert.ok(r.parts.scene.includes('橘猫'))
  assert.equal(r.parts.text, '无')
  assert.ok(r.parts.emotion.includes('摆烂'))
  assert.ok(r.parts.usage.includes('加班'))
  assert.equal(r.parts.origin, '不确定')
})

test('parseReading：没有编号时整段当解读', () => {
  const r = parseReading('一只猫躺着，表示累。适合深夜发。')
  assert.equal(r.ok, true)
  assert.equal(r.structured, false)
  assert.ok(r.reading.includes('猫躺着'))
})

test('parseReading：去掉客套开头', () => {
  const r = parseReading('好的，这只猫在摆烂。')
  assert.ok(!r.reading.startsWith('好的'))
})

test('parseReading：去掉「这张图展示了」', () => {
  const r = parseReading('这张图展示了一只猫在打哈欠。')
  assert.ok(!r.reading.includes('这张图展示'))
})

test('parseReading：超长截断', () => {
  const r = parseReading('字'.repeat(2000))
  assert.ok(r.reading.length <= MAX_READING_CHARS)
})

test('parseReading：空输入', () => {
  assert.equal(parseReading('').ok, false)
  assert.equal(parseReading(null).ok, false)
})

test('parseReading：全角数字编号也认', () => {
  const text = '１. 猫\n２. 无\n３. 累\n４. 深夜\n５. 不确定'
  const r = parseReading(text)
  assert.equal(r.structured, true)
  assert.ok(r.parts.scene.includes('猫'))
})

// ---------- 缓存 ----------

test('cacheUsable：有效缓存返回 true', () => {
  const now = Date.now()
  assert.equal(cacheUsable({ reading: '有内容', at: now, md5: 'abc' }, { md5: 'abc', now }), true)
})

test('cacheUsable：空内容返回 false', () => {
  assert.equal(cacheUsable({ reading: '', at: Date.now() }, {}), false)
  assert.equal(cacheUsable({}, {}), false)
  assert.equal(cacheUsable(null, {}), false)
})

test('cacheUsable：过期返回 false', () => {
  const now = Date.now()
  assert.equal(cacheUsable({ reading: 'x', at: now - TTL_MS - 1000 }, { now }), false)
})

test('cacheUsable：md5 变了返回 false', () => {
  const now = Date.now()
  assert.equal(cacheUsable({ reading: 'x', at: now, md5: 'old' }, { md5: 'new', now }), false)
})

test('cacheUsable：没有 at 返回 false', () => {
  assert.equal(cacheUsable({ reading: 'x' }, {}), false)
})

// ---------- 检索 ----------

const items = [
  { md5: 'a', name: '委屈巴巴的小猫', tags: ['委屈', '卖萌'], reading: '一只猫瘪嘴，表示委屈但还在装可爱。深夜撒娇时用。' },
  { md5: 'b', name: '这锅我不背', tags: ['委屈', '无语'], reading: '一只鱼摊手，表示这事跟我没关系。被甩锅时用。' },
  { md5: 'c', name: '让本鱼想想', tags: ['思考'], reading: '一条鱼托腮，表示在想事情。被问难题时用。' },
]

test('search：按名字命中', () => {
  const hits = search(items, '小猫')
  assert.equal(hits[0].md5, 'a')
})

test('search：按标签命中', () => {
  const hits = search(items, '委屈')
  assert.equal(hits.length, 2)
})

test('search：按解读正文命中', () => {
  const hits = search(items, '甩锅')
  assert.equal(hits[0].md5, 'b')
})

test('search：名字权重高于正文', () => {
  // 「想想」在 c 的名字里
  const hits = search(items, '想想')
  assert.equal(hits[0].md5, 'c')
})

test('search：没命中返回空数组', () => {
  assert.deepEqual(search(items, '完全不存在'), [])
})

test('search：空查询返回空数组', () => {
  assert.deepEqual(search(items, ''), [])
  assert.deepEqual(search(items, null), [])
})

test('search：空库不炸', () => {
  assert.deepEqual(search([], '猫'), [])
  assert.deepEqual(search(null, '猫'), [])
})

// ---------- 渲染 ----------

test('render：带名字、标签、解读', () => {
  const t = render(items[0])
  assert.ok(t.includes('委屈巴巴的小猫'))
  assert.ok(t.includes('#委屈'))
  assert.ok(t.includes('瘪嘴'))
})

test('render：没解读过要说清', () => {
  const t = render({ name: '某表情', tags: [], reading: '' })
  assert.ok(t.includes('还没解读过'))
})

test('render：空输入返回空串', () => {
  assert.equal(render(null), '')
})

// ---------- 质量自检 ----------

test('looksThin：太短算薄', () => {
  assert.equal(looksThin('一只猫').thin, true)
})

test('looksThin：只是在描述画面算薄', () => {
  const r = looksThin('这张图展示了一只猫在沙发上，画面很温馨，色调偏暖，构图简单。')
  assert.equal(r.thin, true)
  assert.ok(r.reason.includes('描述画面'))
})

test('looksThin：模型没看懂算薄', () => {
  const r = looksThin('无法确定这个表情的意思。')
  assert.equal(r.thin, true)
})

test('looksThin：正常解读通过', () => {
  const r = looksThin('一只猫瘫在沙发上，累到不想动，摆烂那种。加班到深夜别人问还在忙吗的时候发这个最合适。')
  assert.equal(r.thin, false)
})

test('looksThin：空输入算薄', () => {
  assert.equal(looksThin('').thin, true)
  assert.equal(looksThin(null).thin, true)
})

// ---------- 日期 ----------

test('dayKey：格式 YYYY-MM-DD', () => {
  assert.equal(dayKey(new Date(2026, 11, 3).getTime()), '2026-12-03')
  assert.match(dayKey(), /^\d{4}-\d{2}-\d{2}$/)
})
