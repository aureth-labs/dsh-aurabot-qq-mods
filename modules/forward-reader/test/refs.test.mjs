import { test } from 'node:test'
import assert from 'node:assert/strict'
import { refOfSegment, refOfEntry, refsOfMessage, fetchIdOf } from '../lib/refs.mjs'
import { forwardNode, msgWith } from './harness.mjs'

test('forward 段的 id / res_id / forward_id 都认', () => {
  assert.deepEqual(refOfSegment({ type: 'forward', data: { id: 'a1' } }), { id: 'a1' })
  assert.deepEqual(refOfSegment({ type: 'forward', data: { res_id: 'r1' } }), { id: 'r1' })
  assert.deepEqual(refOfSegment({ type: 'forward', data: { forward_id: 'f1' } }), { id: 'f1' })
  assert.equal(refOfSegment({ type: 'forward', data: {} }), null)
  assert.equal(refOfSegment({ type: 'text', data: { text: 'x' } }), null)
})

test('网关把节点直接塞进 forward 段时不用再拉', () => {
  const ref = refOfSegment({ type: 'forward', data: { content: [forwardNode('甲', 1, '在的')] } })
  assert.equal(ref.id, undefined)
  assert.equal(ref.nodes.length, 1)

  const nodeSeg = refOfSegment({ type: 'node', data: { user_id: 2, nickname: '乙', content: [{ type: 'text', data: { text: '嗯' } }] } })
  assert.equal(nodeSeg.nodes[0].sender.nickname, '乙')
})

test('msg.forwards 里的字符串、引用对象、节点都能认出', () => {
  assert.deepEqual(refOfEntry('fid'), { id: 'fid' })
  assert.deepEqual(refOfEntry({ id: 'fid2' }), { id: 'fid2' })
  assert.deepEqual(refOfEntry({ res_id: 'fid3' }), { id: 'fid3' })
  const node = refOfEntry(forwardNode('丙', 3, 'hi'))
  assert.equal(node.nodes.length, 1)
  assert.equal(refOfEntry(null), null)
})

test('一条消息里多个来源的转发按顺序去重', () => {
  const nodes = [forwardNode('乙', 2, '第二句')]
  const msg = msgWith([{ type: 'forward', data: { id: 'dup' } }], {
    forwards: ['dup', { id: 'only-forwards' }, { nodes }],
  })
  const refs = refsOfMessage(msg)
  assert.equal(refs.length, 3)
  assert.deepEqual(refs.map(fetchIdOf), ['dup', 'only-forwards', ''])
  assert.equal(refs[2].nodes.length, 1)
})

test('没有转发、没有 raw 都不炸', () => {
  assert.deepEqual(refsOfMessage({ text: '你好' }), [])
  assert.deepEqual(refsOfMessage(null), [])
  assert.deepEqual(refsOfMessage({ raw: { message: 'CQ 字符串不解析' } }), [])
})
