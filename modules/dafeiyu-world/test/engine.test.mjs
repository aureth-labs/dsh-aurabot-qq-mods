import { test } from 'node:test'
import assert from 'node:assert/strict'

import { deriveState } from '../lib/actions.mjs'
import { decideLocal, paramsFor, cashOf, upkeepOf, adviceCardFor } from '../lib/engine.mjs'
import { SHOP_ITEMS, SELL_PRICES } from '../lib/data.mjs'

/** 一份最小的感知：站在镇里，饿了，兜里有面包，旁边有棵树 */
function perception(over = {}) {
  return {
    self: { x: 0, z: 56, fullness: 40, ...(over.self || {}) },
    env: { day: 3, minute: 9 * 60, weather: '晴' },
    inv: { bread: 1, wood: 4, ...(over.inv || {}) },
    shop: { x: 12, z: 56, dist: 12, wallet: 20, ...(over.shop || {}) },
    objects: [{ id: 'o_tree_1', type: 'tree', item: 'wood', dist: 2, x: 2, z: 56 }],
    drops: [],
    planters: [],
    houses: [],
    entities: [],
    tools: {},
    ...over,
  }
}

test('paramsFor：常用动作都能构造出服务端认的参数', () => {
  const s = deriveState(perception(), {})
  s.goal = { kind: 'wood', zone: 'forest' }

  assert.equal(paramsFor('idle', s, {}).__action, 'idle')
  assert.deepEqual(paramsFor('move_to', s, {}), { x: -54, z: 54, __action: 'move_to' })
  // 感知里有地标时优先用感知坐标（服务端 move_to 只认数字 x、z）
  assert.deepEqual(
    paramsFor('move_to', { ...s, goal: { zone: 'lake' } }, { places: [{ id: 'lake', x: 34, z: -30 }] }),
    { x: 34, z: -30, __action: 'move_to' })
  assert.deepEqual(
    paramsFor('move_to', { ...s, goal: { id: 'coin' } }, { places: [{ id: 'shop', x: 6, z: 58 }] }),
    { x: 6, z: 58, __action: 'move_to' })
  assert.deepEqual(paramsFor('eat', s, {}), { item: 'bread', __action: 'eat' })
  assert.deepEqual(paramsFor('mine', s, {}), { object_id: 'o_tree_1', __action: 'mine' })
  assert.equal(paramsFor('pickup', s, {}).__action, 'pickup')

  const b = paramsFor('build', s, {})
  assert.equal(b.recipe, 'house')
  assert.ok(Number.isFinite(b.x) && Number.isFinite(b.z))
  // 房子满了就不再发 build（否则每轮都被 HOUSE_LIMIT 拒回来）
  assert.equal(paramsFor('build', { ...s, goal: { recipe: 'house' }, houseCount: 4, houseLimit: 4 }, {}), null)
})

test('paramsFor：条件不够时返回 null，不会发空包', () => {
  const s = deriveState(perception({ objects: [] }), {})
  assert.equal(paramsFor('mine', s, {}), null, '旁边没东西就不该发 mine')

  const poor = deriveState(perception({ shop: { x: 12, z: 56, dist: 12, wallet: 1 } }), {})
  assert.equal(paramsFor('buy', poor, {}), null, '钱不够不该发 buy')

  const full = deriveState(perception({ inv: { bread: 3 }, tools: { rod: true } }), {})
  assert.equal(paramsFor('buy', full, {}), null, '兜里还有吃的就别乱花钱')

  const notNear = deriveState(perception(), {})
  notNear.nearestObject = { id: 'o_tree_1', dist: 9, x: 9, z: 56 }
  assert.equal(paramsFor('mine', notNear, {}), null, '距离超过 3 米不该发 mine')
})

test('decideLocal：饿了且有吃的，第一件事是吃', () => {
  const r = decideLocal(perception({ self: { x: 0, z: 56, fullness: 12 } }), { now: 1 })
  assert.equal(r.ok, true)
  assert.equal(r.action.id, 'eat')
  assert.equal(r.action.params.item, 'bread')
  assert.ok(r.goal && r.goal.id, '要带上当前目标')
})

test('decideLocal：空感知不炸，返回一个能执行的兜底', () => {
  const r = decideLocal({}, { now: 1 })
  assert.equal(typeof r.ok, 'boolean')
  if (r.ok) assert.ok(r.action && r.action.id)
  else assert.ok(['NO_WISH', 'NO_PARAMS'].includes(r.code), '失败码要是已知的')
})

test('cashOf：买卖照价目表记账，其余动作不动账', () => {
  const buy = cashOf('buy', { item: 'bread', count: 2 }, {})
  assert.equal(buy.kind, 'sink')
  assert.equal(buy.coins, SHOP_ITEMS.bread * 2)

  const sell = cashOf('sell', { item: 'wood', count: 3 }, {})
  assert.equal(sell.kind, 'faucet')
  assert.equal(sell.coins, SELL_PRICES.wood * 3)

  assert.equal(cashOf('mine', { object_id: 'o_tree_1' }, {}), null)
  assert.equal(cashOf('buy', { item: '不存在的东西' }, {}), null)
})

test('upkeepOf：按名下资产算维护费', () => {
  const none = upkeepOf({})
  assert.equal(none.raw, 0)

  const some = upkeepOf({ houseCount: 2, planterCount: 1 })
  assert.ok(some.raw > 0)
  assert.ok(['house', 'planter', 'lamp_post'].every((k) => k in some.owned))
})

test('心愿卡：能生成、能过期', () => {
  const card = adviceCardFor('去湖边钓鱼', { now: 1000 })
  assert.equal(card.from, '主人')
  assert.ok(Array.isArray(card.actions))
  assert.ok(card.expiresAt > card.createdAt, '卡要有过期时刻')

  const r = decideLocal(perception(), { now: card.expiresAt + 1, advice: [card] })
  assert.ok(r.ok || r.code === 'ADVICE_REFUSED' || r.code === 'NO_PARAMS')
})
