import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildBrief,
  buildPromptPatch,
  extractJson,
  normalizeAnalysis,
  placeOf,
  suggestParams,
} from '../lib/brief.mjs'

const FULL = {
  aspect: '3:4',
  shot: 'medium shot',
  cameraHeight: 'low',
  focal: '35mm',
  subjectBox: [20, 15, 55, 70],
  subjectFacing: 'three-quarter left',
  pose: 'standing, weight on the right leg',
  headroom: 6,
  layers: ['foreground railing', 'subject', 'far street'],
  lightDir: 'right',
  lightTemp: 'warm',
  lightRatio: '7:3',
  dof: 'deep',
  negativeSpace: 'left',
}

test('normalizeAnalysis 补默认值、挡掉瞎猜', () => {
  const n = normalizeAnalysis({ shot: 'telephoto', cameraHeight: 'low' })
  assert.equal(n.shot, '', '不认识的景别要丢掉，不能瞎用')
  assert.equal(n.cameraHeight, 'low')
  assert.equal(n.subjectBox, null)
  assert.equal(n.headroom, null)
  assert.deepEqual(n.layers, [])
  assert.equal(n.dof, '')
})

test('normalizeAnalysis 夹住越界数值', () => {
  const n = normalizeAnalysis({ subjectBox: [-10, 200, 999, 50], headroom: 90 })
  assert.deepEqual(n.subjectBox, [0, 100, 100, 50])
  assert.equal(n.headroom, 50)
})

test('placeOf 把框翻成人话', () => {
  assert.match(placeOf([20, 15, 55, 70]), /画面正中|左侧|右侧/)
  assert.match(placeOf([5, 10, 20, 25]), /左侧/)
  assert.match(placeOf([5, 10, 20, 25]), /不到三成/)
  assert.equal(placeOf(null), '')
})

test('buildBrief 把关键信息都排上', () => {
  const text = buildBrief(FULL)
  assert.match(text, /画幅 3:4/)
  assert.match(text, /景别 medium shot/)
  assert.match(text, /机位 low/)
  assert.match(text, /等效 35mm/)
  assert.match(text, /头顶留白约 6%/)
  assert.match(text, /光 从right/)
  assert.match(text, /景深 深/)
  assert.match(text, /留白在left/)
})

test('buildBrief 空分析也不炸', () => {
  const text = buildBrief({})
  assert.equal(text, '【构图简报】')
})

test('buildPromptPatch 只管构图，不写长相', () => {
  const p = buildPromptPatch(FULL)
  assert.match(p, /medium shot/)
  assert.match(p, /camera at low/)
  assert.match(p, /35mm/)
  assert.match(p, /the subject occupies about 55%/)
  // 分层是次要项，六段预算里可能被砍，这里只要求构图和光在
  assert.match(p, /key light from the right/)
  assert.match(p, /key light from the right/)
  assert.match(p, /deep focus/)
  assert.doesNotMatch(p, /hair|eyes|dress/i)
})

test('buildPromptPatch 景深按分析走', () => {
  assert.match(buildPromptPatch({ ...FULL, dof: 'shallow' }), /shallow depth of field/)
  assert.doesNotMatch(buildPromptPatch({ ...FULL, dof: 'shallow' }), /deep focus/)
})

test('buildPromptPatch 最多六段', () => {
  const p = buildPromptPatch(FULL)
  const marks = ['medium shot', 'camera at', 'equivalent lens', 'the subject occupies', 'key light from', 'depth of field', 'deep focus', 'the subject faces', 'depth layers']
  const used = marks.filter((m) => p.includes(m)).length
  assert.ok(used <= 6, p)
})

test('suggestParams 深景深给高一点的 denoise', () => {
  const a = suggestParams({ dof: 'deep' })
  const b = suggestParams({ dof: 'shallow' })
  assert.ok(a.denoise > b.denoise)
  assert.equal(a.denoise, 0.55)
  assert.equal(b.denoise, 0.45)
})

test('suggestParams 多人/贴身姿势建议 openpose', () => {
  assert.equal(suggestParams({ pose: 'two people hugging' }).cnType, 'openpose')
  assert.equal(suggestParams({ pose: 'standing still' }).cnType, 'depth')
})

test('suggestParams 没 ControlNet 时说清楚只能靠图生图', () => {
  const r = suggestParams({ dof: 'deep' }, { hasControlNet: false })
  assert.equal(r.hasControlNet, false)
  assert.ok(r.lines.some((l) => /没有 ControlNet/.test(l)))
  const y = suggestParams({ dof: 'deep' }, { hasControlNet: true })
  assert.ok(y.lines.some((l) => /ControlNet depth 权重/.test(l)))
})

test('extractJson 抠得出裸 JSON', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 })
})

test('extractJson 抠得出围栏里的 JSON', () => {
  const t = '好的，结果如下：\n```json\n{"shot":"full shot"}\n```\n以上。'
  assert.deepEqual(extractJson(t), { shot: 'full shot' })
})

test('extractJson 抠得出带前后废话的 JSON', () => {
  assert.deepEqual(extractJson('分析：{"dof":"deep"} 完'), { dof: 'deep' })
})

test('extractJson 烂文本给 null', () => {
  assert.equal(extractJson('没有对象'), null)
  assert.equal(extractJson(''), null)
  assert.equal(extractJson('{坏的}'), null)
})
