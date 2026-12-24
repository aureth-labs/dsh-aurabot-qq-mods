// 检索打分测试
import assert from 'node:assert'
import test from 'node:test'
import { normalize } from '../lib/format.mjs'
import { findEntry, searchEntries } from '../lib/search.mjs'

const mk = (id, type, title, text, aliases = []) => ({
  id,
  type,
  title,
  aliases,
  fields: {},
  text,
  norm: normalize(text),
  source: 'data/test.json',
})

const entries = [
  mk('task:port-delivery-1', 'task', '云穹港送货任务', '云穹港送货任务 送货 海盐 2 份 货栈老板 码头', ['送货']),
  mk('recipe:海风炖鱼', 'recipe', '海风炖鱼', '海风炖鱼 厨艺 10 级 鲜鱼 海盐', ['炖鱼']),
  mk('level:厨艺等级在哪看', 'level', '厨艺等级在哪看', '厨艺等级在哪看 角色菜单 生活技能 厨艺', ['厨艺等级']),
  mk('guide:云穹港', 'guide', '云穹港任务路线一次讲清', '云穹港 任务路线 送货 灯塔', []),
]

test('空查询报错并给出提示', () => {
  const r = searchEntries(entries, '   ')
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('query 不能为空'))
})

test('按名称精确命中排第一', () => {
  const r = searchEntries(entries, '云穹港送货任务')
  assert.equal(r.ok, true)
  assert.equal(r.items[0].id, 'task:port-delivery-1')
})

test('别名命中', () => {
  const r = searchEntries(entries, '炖鱼')
  assert.equal(r.items[0].id, 'recipe:海风炖鱼')
})

test('kind 过滤只看指定类型', () => {
  const r = searchEntries(entries, '云穹港', { kind: 'guide' })
  assert.equal(r.ok, true)
  assert.ok(r.items.length >= 1)
  assert.ok(r.items.every((e) => e.type === 'guide'))
})

test('limit 限制返回条数但 total 仍是命中总数', () => {
  const r = searchEntries(entries, '云穹港 送货 任务', { limit: 1 })
  assert.equal(r.items.length, 1)
  assert.ok(r.total >= 2)
})

test('单字也能查（如「鱼」）', () => {
  const r = searchEntries(entries, '鱼')
  assert.equal(r.ok, true)
  assert.ok(r.items.length >= 1)
})

test('findEntry 支持 id、标题、别名与「类型:名称」', () => {
  assert.equal(findEntry(entries, 'task:port-delivery-1').id, 'task:port-delivery-1')
  assert.equal(findEntry(entries, '海风炖鱼').id, 'recipe:海风炖鱼')
  assert.equal(findEntry(entries, '送货').id, 'task:port-delivery-1')
  assert.equal(findEntry(entries, 'task:云穹港送货任务').id, 'task:port-delivery-1')
  assert.equal(findEntry(entries, '不存在的条目'), null)
  assert.equal(findEntry(entries, ''), null)
})
