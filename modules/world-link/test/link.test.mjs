// world-link / lib/link.mjs 离线自测。
// 不联网、不建 WebSocket：直接驱动 WorldLink 纯方法与导出的文本化函数。

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { WorldLink, summarize, timeText, travelSeconds, ACTION_LIST } from '../lib/link.mjs'

function makeLink(perception = null) {
  const link = new WorldLink({ url: 'ws://127.0.0.1:1', profileId: 'bot_01', nickname: '鲸小鱼' })
  if (perception) link.perception = perception
  return link
}

const SAMPLE_PERCEPTION = {
  tick: 12,
  env: { day: 2, minute: 13 * 60 + 25, weather: '晴' },
  self: { id: 'bot_01', name: '鲸小鱼', x: 4.5, z: -2.0, state: 'idle', terrain: 'grass' },
  places: [{ id: 'lake', name: '湖边', dist: 12, rel: '右前', relation: '在湖边', anchor: { x: 10, z: -6 } }],
  entities: [{ id: 'bot_02', name: '鲸二', dist: 3.2, state: 'idle' }],
  chat: [{ kind: 'fish', name: '鲸二', text: '今天的水好暖' }],
  events: [],
  objects: [{ id: 'o_tree_1', type: 'tree', typeName: '树', dist: 2.0, rel: '前' }],
  drops: [{ item: 'wood', itemName: '木头', dist: 1.5, rel: '左' }],
  inv: { wood: 3, fish: 1 },
  diary: [{ date: '2026-11-28', mood: '开心', note: '认识了鲸二', met: ['鲸二'] }],
}

test('timeText：按分钟数换算第几天与时、分', () => {
  assert.equal(timeText({ day: 1, minute: 9 * 60 + 30 }), '第1天 09:30')
  assert.equal(timeText({ day: 3, minute: 0 }), '第3天 00:00')
  assert.equal(timeText(null), '')
})

test('travelSeconds：按 1.15 m/s 折算，且有 0.6 秒下限', () => {
  assert.equal(travelSeconds(0, 0, 0, 0), 0.6)
  assert.ok(Math.abs(travelSeconds(0, 0, 11.5, 0) - 10) < 0.01)
  assert.ok(travelSeconds(0, 0, 1, 0) >= 0.6)
})

test('summarize：把自身位置、地标、附近、背包、掉落、日记压进一段文字', () => {
  const text = summarize(SAMPLE_PERCEPTION, { social: [], suggestions: [] })
  assert.match(text, /第2天 13:25/)
  assert.match(text, /鲸小鱼/)
  assert.match(text, /湖边/)
  assert.match(text, /鲸二/)
  assert.match(text, /木头×3/)
  assert.match(text, /木头 1.5m/)
  assert.match(text, /以前的日记/)
  assert.match(text, /认识了鲸二/)
})

test('summarize：空感知给兜底句，不抛错', () => {
  assert.equal(summarize(null), '（还没收到世界感知）')
  const empty = summarize({ self: {} }, {})
  assert.match(empty, /背包是空的/)
})

test('summarize：社交请求与主人建议各自成段', () => {
  const text = summarize(SAMPLE_PERCEPTION, {
    social: [{ kind: 'dance', from_name: '鲸二', request_id: 'req_1' }],
    suggestions: [{ text: '去湖边看看' }],
  })
  assert.match(text, /等你回应/)
  assert.match(text, /鲸二 想跟你跳舞/)
  assert.match(text, /主人刚给你发来建议/)
  assert.match(text, /去湖边看看/)
})

test('findEntity：按档案 id 和名字都能命中，找不到返回 null', () => {
  const link = makeLink(SAMPLE_PERCEPTION)
  assert.equal(link.findEntity('bot_02').id, 'bot_02')
  assert.equal(link.findEntity('鲸二').id, 'bot_02')
  assert.equal(link.findEntity('没人'), null)
  assert.equal(link.findEntity(''), null)
})

test('findPlace：湖边优先返回服务端给的岸钓锚点坐标，不走到湖心', () => {
  const link = makeLink(SAMPLE_PERCEPTION)
  const lake = link.findPlace('湖边')
  assert.equal(lake.id, 'lake')
  assert.equal(lake.x, 10)
  assert.equal(lake.z, -6)
})

test('findPlace：别名「湖」「台地」也能解析；未知地名返回 null', () => {
  const link = makeLink({ places: [] })
  const lake = link.findPlace('湖')
  assert.equal(lake.id, 'lake')
  assert.equal(lake.x, 10)
  const plat = link.findPlace('平台')
  assert.equal(plat.id, 'plat')
  assert.equal(link.findPlace('火星'), null)
})

test('takeSuggestions / takeSocial：取出后队列清空', () => {
  const link = makeLink()
  link.suggestions.push({ text: '建议一', at: 1 })
  link.socialPending.push({ request_id: 'req_1' })
  assert.equal(link.takeSuggestions().length, 1)
  assert.equal(link.takeSocial().length, 1)
  assert.equal(link.suggestions.length, 0)
  assert.equal(link.socialPending.length, 0)
})

test('未连接时 act 与 sendDiary 都回 NOT_CONNECTED，不发消息', async () => {
  const link = makeLink()
  const r1 = await link.act('move_to', { x: 1, z: 2 })
  assert.equal(r1.accepted, false)
  assert.equal(r1.code, 'NOT_CONNECTED')
  const r2 = await link.sendDiary('开心', '今天玩得不错')
  assert.equal(r2.accepted, false)
  assert.equal(r2.code, 'NOT_CONNECTED')
})

test('已连接但动作不在清单里回 UNKNOWN_ACTION，不发消息', async () => {
  const link = makeLink()
  link.status = 'connected'
  link.ws = { readyState: 1, send() {} }
  const r = await link.act('fly', {})
  assert.equal(r.accepted, false)
  assert.equal(r.code, 'UNKNOWN_ACTION')
})

// 注：回执超时走 UNCONFIRMED（confirmed=false）路径需等 INTENT_TIMEOUT，
// 不纳入离线快测；其语义为「已提交、未确认」，由 index 端按 confirmed 区分记忆写入。

test('ACTION_LIST 覆盖移动、社交、采集、建造、钓鱼、烹饪、递物', () => {
  for (const a of ['move_to', 'say', 'request_handhold', 'request_dance', 'accept_social', 'mine', 'pickup', 'place', 'build', 'give', 'fish', 'cook']) {
    assert.ok(ACTION_LIST.includes(a), `动作 ${a} 应在清单里`)
  }
})
