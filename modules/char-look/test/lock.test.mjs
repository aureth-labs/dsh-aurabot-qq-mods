import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_BANNED,
  anchorsOf,
  buildLock,
  checkPrompt,
  featuresOf,
  hasWord,
  matchCard,
  norm,
  normalizeCard,
} from '../lib/lock.mjs'

const LIN = {
  name: '林知秋',
  aliases: ['林', '大肥鱼'],
  appearance:
    'waist-length very dark navy-blue hair fading to pale cyan-white at the tips, deep sapphire blue eyes',
  anchors: ['navy-blue hair', 'sapphire blue eyes'],
  heads: 7.5,
  refImage: 'F:\\ref\\lin.png',
}

test('hasWord 英文按词边界，中文按子串', () => {
  assert.equal(hasWord('a chibi girl', 'chibi'), true)
  assert.equal(hasWord('chibiness', 'chibi'), false, 'chibiness 不该算命中')
  assert.equal(hasWord('一个萝莉', '萝莉'), true)
  assert.equal(hasWord('abc', ''), false)
})

test('norm 压掉标点和多余空白', () => {
  assert.equal(norm('  A, B；C  '), 'a b c')
})

test('normalizeCard 补默认值、丢掉空项', () => {
  const c = normalizeCard({ name: ' 林知秋 ', aliases: ['', '林'], heads: '7.5' })
  assert.equal(c.name, '林知秋')
  assert.deepEqual(c.aliases, ['林'])
  assert.equal(c.heads, 7.5)
  assert.deepEqual(c.anchors, [])
})

test('featuresOf：英文挑实词、跳虚词', () => {
  const f = featuresOf(LIN)
  assert.ok(f.includes('navy-blue'))
  assert.ok(f.includes('sapphire'))
  assert.ok(f.includes('eyes'))
  assert.ok(!f.includes('the'), '虚词不该进来')
  assert.ok(!f.includes('very'), 'very 不该进来')
})

test('featuresOf：中文按分句挑', () => {
  const f = featuresOf({ name: 'x', appearance: '深藏蓝长发，宝石蓝眼睛，皮肤很白' })
  assert.equal(f.length, 3)
  assert.ok(f.includes('宝石蓝眼睛'))
})

test('featuresOf：空外观给空表', () => {
  assert.deepEqual(featuresOf({ name: 'x' }), [])
})

test('anchorsOf 只认显式写的硬锚点', () => {
  assert.deepEqual(anchorsOf(LIN), ['navy-blue hair', 'sapphire blue eyes'])
  assert.deepEqual(anchorsOf({ name: 'x', appearance: '深藏蓝长发' }), [])
})

test('buildLock 带上外观、锚点、比例、禁词、参考图', () => {
  const text = buildLock(LIN, { refExists: true })
  assert.match(text, /【角色锁：林知秋】/u)
  assert.match(text, /navy-blue hair/u)
  assert.match(text, /7\.5 头身/u)
  assert.match(text, /chibi/u)
  assert.match(text, /参考图：F:\\ref\\lin\.png（在）/u)
})

test('buildLock 参考图找不到时说清楚', () => {
  assert.match(buildLock(LIN, { refExists: false }), /找不到这个文件/u)
})

test('buildLock 没名字给空串', () => {
  assert.equal(buildLock({ appearance: 'x' }), '')
})

test('checkPrompt：写全了就算通过', () => {
  const good =
    'masterpiece, 1girl, waist-length navy-blue hair fading to pale cyan-white, deep sapphire blue eyes, 7.5 heads tall, black sweater'
  const r = checkPrompt(good, LIN)
  assert.equal(r.ok, true, r.issues.join('；'))
  assert.ok(r.covered >= 60)
})

test('checkPrompt：缺硬锚点要点出来', () => {
  const r = checkPrompt('1girl, black sweater', LIN)
  assert.equal(r.ok, false)
  assert.ok(r.issues.some((x) => x.includes('缺锚点')))
  assert.ok(r.issues.some((x) => x.includes('navy-blue hair')))
})

test('checkPrompt：外观覆盖不够要报', () => {
  const r = checkPrompt('1girl, navy-blue hair, sapphire blue eyes', LIN)
  assert.equal(r.ok, false, '只有两个锚点，覆盖不该够')
  assert.ok(r.issues.some((x) => x.includes('外观覆盖')))
})

test('checkPrompt：只有外观描述、没写锚点时靠覆盖率判', () => {
  const card = { name: 'x', appearance: '深藏蓝长发，宝石蓝眼睛，皮肤很白' }
  const bad = checkPrompt('一个女孩站在窗边', card)
  assert.equal(bad.ok, false)
  assert.ok(bad.issues.some((x) => x.includes('外观覆盖')))
  const good = checkPrompt('深藏蓝长发，宝石蓝眼睛，皮肤很白，站在窗边', card)
  assert.equal(good.ok, true, good.issues.join('；'))
})

test('checkPrompt：出现罗刹词要拦', () => {
  const r = checkPrompt(
    'masterpiece, navy-blue hair, deep sapphire blue eyes, waist-length hair, chibi, 7.5 heads tall',
    LIN,
  )
  assert.equal(r.ok, false)
  assert.ok(r.issues.some((x) => x.includes('禁词')))
  assert.ok(r.issues.some((x) => x.includes('chibi')))
})

test('checkPrompt：中文萝莉也要拦', () => {
  const r = checkPrompt('navy-blue hair, sapphire blue eyes, 一个萝莉', LIN)
  assert.ok(r.issues.some((x) => x.includes('萝莉')))
})

test('checkPrompt：头身比写错了要报', () => {
  const r = checkPrompt('navy-blue hair, sapphire blue eyes, 3 heads tall', LIN)
  assert.ok(r.issues.some((x) => x.includes('比例不对')))
})

test('checkPrompt：头身比写对了不报', () => {
  const r = checkPrompt(
    'navy-blue hair, sapphire blue eyes, waist-length hair, deep sapphire blue eyes, 7.5 heads tall',
    LIN,
  )
  assert.ok(!r.issues.some((x) => x.includes('比例不对')))
})

test('默认禁词表里有萝莉相关的词', () => {
  assert.ok(DEFAULT_BANNED.includes('chibi'))
  assert.ok(DEFAULT_BANNED.includes('萝莉'))
})

test('matchCard：名字比单字别名优先', () => {
  const a = { name: '林知秋', aliases: ['林'] }
  const b = { name: '林', aliases: [] }
  assert.equal(matchCard('画一张林知秋', [b, a]).name, '林知秋')
})

test('matchCard 认不出就是 null', () => {
  assert.equal(matchCard('今天天气不错', [{ name: '林知秋' }]), null)
  assert.equal(matchCard('', [{ name: '林知秋' }]), null)
})
