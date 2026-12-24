// 文本与排版工具测试（无联网、无文件）
import assert from 'node:assert'
import test from 'node:test'
import { clip, formatEntry, formatSearchMessage, normalize, typeLabel } from '../lib/format.mjs'

test('normalize 统一大小写、全半角并去掉空白与标点', () => {
  assert.equal(normalize(' 云穹港，送货任务！ '), '云穹港送货任务')
  assert.equal(normalize('ＡＢＣ　１２３'), 'abc123')
})

test('typeLabel 认识类型，未知类型原样返回', () => {
  assert.equal(typeLabel('task'), '任务')
  assert.equal(typeLabel('recipe'), '菜谱')
  assert.equal(typeLabel('guide'), '攻略')
  assert.equal(typeLabel('weird'), 'weird')
  assert.equal(typeLabel(''), '资料')
})

test('clip 超长截断并加省略号', () => {
  assert.equal(clip('abcdef', 4), 'abc…')
  assert.equal(clip('abc', 10), 'abc')
})

test('formatEntry 展示标题、id 与字段，不展示元信息', () => {
  const entry = {
    id: 'task:port-delivery-1',
    type: 'task',
    title: '云穹港送货任务',
    aliases: ['送货'],
    fields: { name: '云穹港送货任务', npc: '货栈老板', goods: ['海盐 2 份', '鱼干 1 份'] },
  }
  const text = formatEntry(entry)
  assert.ok(text.includes('【任务】云穹港送货任务'))
  assert.ok(text.includes('id：task:port-delivery-1'))
  assert.ok(text.includes('- npc：货栈老板'))
  assert.ok(text.includes('- goods：海盐 2 份\n鱼干 1 份'))
  assert.ok(!text.includes('- name：'), 'name 是元信息不该重复展示')
})

test('formatEntry 在字数预算内截断长内容', () => {
  const entry = {
    id: 'guide:long',
    type: 'guide',
    title: '长攻略',
    fields: { 内容: '攻略'.repeat(2000) },
  }
  const text = formatEntry(entry, { maxChars: 500 })
  assert.ok(text.length <= 500, `实际长度 ${text.length}`)
  assert.ok(text.includes('截断') || text.endsWith('…'))
})

test('formatSearchMessage 无结果时提示不要编造', () => {
  const msg = formatSearchMessage({ ok: true, total: 0, items: [] }, '不存在的东西')
  assert.ok(msg.includes('没有查到'))
  assert.ok(msg.includes('不要编答案'))
})

test('formatSearchMessage 列出命中并说明总条数', () => {
  const entry = { id: 'task:a', type: 'task', title: '送货任务', fields: { npc: '老板' } }
  const msg = formatSearchMessage({ ok: true, total: 3, items: [entry] }, '送货任务')
  assert.ok(msg.includes('命中 3 条'))
  assert.ok(msg.includes('返回前 1 条'))
  assert.ok(msg.includes('game_guide_get'))
  assert.ok(msg.includes('还有 2 条未列出'))
})
