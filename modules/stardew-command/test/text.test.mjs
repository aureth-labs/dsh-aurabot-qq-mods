import test from 'node:test'
import assert from 'node:assert/strict'

import {
  inSaveGame,
  trimText,
  toolSignature,
  buildHelp,
  summarizeState,
  parseActionAndArgs,
  describeError,
} from '../lib/text.mjs'
import { SAMPLE_STATE, TITLE_STATE } from './helpers.mjs'

test('inSaveGame：正常状态算在存档里，标题画面不算', () => {
  assert.equal(inSaveGame(SAMPLE_STATE), true)
  assert.equal(inSaveGame(TITLE_STATE), false)
  assert.equal(inSaveGame(''), false)
  assert.equal(inSaveGame('正在加载……'), false)
})

test('trimText：不超长原样返回，超长截断并说明', () => {
  assert.equal(trimText('abc', 10), 'abc')
  const out = trimText('a'.repeat(20), 10)
  assert.ok(out.startsWith('aaaaaaaaaa'))
  assert.ok(out.includes('还有 10 字没显示'))
})

test('toolSignature：必填不加问号，可选加问号', () => {
  const sig = toolSignature({ inputSchema: { properties: { x: {}, y: {}, count: {} }, required: ['x', 'y'] } })
  assert.equal(sig, 'x, y, count?')
  assert.equal(toolSignature({}), '')
})

test('buildHelp：带 query 只留匹配的动作；找不到时 ok=false', () => {
  const tools = [
    { name: 'water_crops', description: '给作物浇水。', inputSchema: { properties: { max: {} } } },
    { name: 'fish', description: '去钓鱼。', inputSchema: { properties: {} } },
  ]
  const all = buildHelp(tools, '先看状态', '')
  assert.equal(all.ok, true)
  assert.ok(all.message.includes('先看状态'))
  assert.ok(all.message.includes('water_crops(max?)'))
  assert.ok(all.message.includes('fish()'))

  const water = buildHelp(tools, '', '水')
  assert.equal(water.ok, true)
  assert.ok(water.message.includes('water_crops'))
  assert.ok(!water.message.includes('fish()'))

  const none = buildHelp(tools, '', '种树')
  assert.equal(none.ok, false)
  assert.ok(none.message.includes('种树'))
})

test('summarizeState：只摘时间、钱、地点这些行', () => {
  const s = summarizeState(SAMPLE_STATE)
  assert.ok(s.includes('时间：第1年秋3日'))
  assert.ok(s.includes('金钱：10858g'))
  assert.ok(s.includes('你站在 (31,36)'))
  assert.ok(!s.includes('铜喷壶'))
})

test('parseActionAndArgs：没有参数/带 JSON 都能解析，坏 JSON 给提示', () => {
  assert.deepEqual(parseActionAndArgs('water_crops'), { action: 'water_crops', args: {} })
  assert.deepEqual(parseActionAndArgs('water_crops {"max":5}'), { action: 'water_crops', args: { max: 5 } })
  assert.ok(parseActionAndArgs('').error)
  assert.ok(parseActionAndArgs('water crops').error)
  assert.ok(parseActionAndArgs('water_crops {bad}').error)
  assert.ok(parseActionAndArgs('water_crops [1,2]').error)
})

test('describeError：超时、连不上各有能照着做的话', () => {
  const t = describeError(Object.assign(new Error('x'), { code: 'timeout' }), { port: 18080, timeoutSeconds: 120 })
  assert.ok(t.includes('120 秒'))
  assert.ok(t.includes('别重复执行'))

  const off = describeError(Object.assign(new Error('x'), { code: 'offline' }), { port: 19000, timeoutSeconds: 60 })
  assert.ok(off.includes('127.0.0.1:19000'))
  assert.ok(off.includes('BlindWhaleFarmer'))
})
