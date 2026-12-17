import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness, forwardSeg, forwardNode, msgWith } from './harness.mjs'

const A = [forwardNode('甲', 111, '第一句正文'), forwardNode('乙', 222, '第二句正文')]
const CHAT = { chatId: 'group:9' }
const textBlock = (text) => ({ type: 'text', text })

const allText = (content) => (Array.isArray(content) ? content : []).map((part) => part?.text || '').join('\n')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

test('收到转发后，交给她之前把 [合并转发] 换成聊天记录', async () => {
  const h = makeHarness({ onCall: (action) => (action === 'get_forward_msg' ? { messages: A } : {}) })
  assert.equal(await h.message(msgWith([forwardSeg('f1')])), false, '不接管消息')

  const out = await h.prompt([textBlock('[合并转发]')], CHAT)
  const text = allText(out)
  assert.match(text, /\[合并转发的聊天记录 共 2 条/)
  assert.match(text, /甲\(111\)：第一句正文/)
  assert.match(text, /乙\(222\)：第二句正文/)
  assert.doesNotMatch(text, /\[合并转发\]/)
})

test('同一批转发不会被展开第二遍', async () => {
  const h = makeHarness({ onCall: (action) => (action === 'get_forward_msg' ? { messages: A } : {}) })
  await h.message(msgWith([forwardSeg('f1')]))
  await h.prompt([textBlock('[合并转发]')], CHAT)
  const again = await h.prompt([textBlock('[合并转发]')], CHAT)
  assert.equal(allText(again), '[合并转发]', '没有新的转发就保持原样')
})

test('这一轮没出现占位符就不消耗，下一轮还能展开', async () => {
  const h = makeHarness({ onCall: (action) => (action === 'get_forward_msg' ? { messages: A } : {}) })
  await h.message(msgWith([forwardSeg('f2')]))
  const plain = await h.prompt([textBlock('今天吃什么')], CHAT)
  assert.equal(allText(plain), '今天吃什么')

  const out = await h.prompt([textBlock('[合并转发] 你们看这个')], CHAT)
  assert.match(allText(out), /第一句正文/)
})

test('一条消息里两个转发段：都展开，正文只放一次', async () => {
  const h = makeHarness({
    onCall: (action, params) => {
      if (action !== 'get_forward_msg') return {}
      return { messages: params.id === 'fa' ? [forwardNode('甲', 1, 'AAA')] : [forwardNode('乙', 2, 'BBB')] }
    },
  })
  await h.message(msgWith([forwardSeg('fa'), forwardSeg('fb')]))
  const out = await h.prompt([textBlock('[合并转发]\n[合并转发]')], CHAT)
  const text = allText(out)
  assert.equal((text.match(/AAA/g) || []).length, 1)
  assert.equal((text.match(/BBB/g) || []).length, 1)
})

test('拉不到时留「没能读取」的记号，而不是假装转发是空的', async () => {
  const h = makeHarness({ onCall: () => { throw new Error('unknown action: get_forward_msg') } })
  await h.message(msgWith([forwardSeg('f3')]))
  const out = await h.prompt([textBlock('[合并转发]')], CHAT)
  assert.match(allText(out), /\[合并转发·没能读取\]/)
})

test('关掉开关就完全不碰', async () => {
  const h = makeHarness({ settings: { enabled: false }, onCall: (action) => (action === 'get_forward_msg' ? { messages: A } : {}) })
  await h.message(msgWith([forwardSeg('f4')]))
  const out = await h.prompt([textBlock('[合并转发]')], CHAT)
  assert.equal(allText(out), '[合并转发]')
  assert.equal(h.calls.onebot.length, 0)
})

test('别的模块已经展开过的格式不重复展开', async () => {
  const h = makeHarness({ onCall: (action) => (action === 'get_forward_msg' ? { messages: A } : {}) })
  await h.message(msgWith([forwardSeg('f5')]))
  const already = '[合并转发]{甲(111):第一句正文;}'
  const out = await h.prompt([textBlock(already)], CHAT)
  assert.equal(allText(out), already)
})

test('/转发自检：协议端不支持时说清楚怎么办', async () => {
  const h = makeHarness({
    onCall: (action) => {
      if (action === 'get_version_info') return { app_name: 'NapCat.Onebot', app_version: '4.8.2' }
      throw new Error('unknown action: get_forward_msg')
    },
  })
  await h.command('转发自检', '', { chatId: 'private:1', messageId: 'm1' })
  const text = h.calls.replies.at(-1).text
  assert.match(text, /协议端回报：NapCat\.Onebot 4\.8\.2/)
  assert.match(text, /节点 API：不可用/)
  assert.match(text, /升级/)
})

test('/转发自检：能用时报可用，并说明参数名', async () => {
  const h = makeHarness({
    onCall: (action) => {
      if (action === 'get_version_info') return { app_name: 'Lagrange.Core', app_version: '1.2.3' }
      throw new Error('invalid id')
    },
  })
  await h.command('转发自检', '', { chatId: 'private:1', messageId: 'm1' })
  const text = h.calls.replies.at(-1).text
  assert.match(text, /节点 API：可用/)
  assert.doesNotMatch(text, /升级/)
})

test('/转发 <ID> 与引用转发都能展开给主人看', async () => {
  const h = makeHarness({
    onCall: (action) => {
      if (action === 'get_forward_msg') return { messages: A }
      if (action === 'get_msg') return { message: [{ type: 'forward', data: { id: 'quoted-f' } }] }
      return {}
    },
  })
  await h.command('转发', 'typed-id', { chatId: 'private:1', messageId: 'm1' })
  assert.match(h.calls.replies.at(-1).text, /第一句正文/)

  await h.command('转发', '', { chatId: 'private:1', messageId: 'm2', replyId: 'quoted-msg' })
  assert.match(h.calls.replies.at(-1).text, /第二句正文/)
  assert.ok(h.calls.onebot.some((c) => c.action === 'get_msg' && c.params.message_id === 'quoted-msg'))
})

test('/转发 没有任何目标时给用法', async () => {
  const h = makeHarness()
  await h.command('转发', '', { chatId: 'private:1', messageId: 'm1' })
  assert.match(h.calls.replies.at(-1).text, /用法/)
})

test('工具 read_forward 读最近一条；system 会话不给工具', async () => {
  const h = makeHarness({ onCall: (action) => (action === 'get_forward_msg' ? { messages: A } : {}) })
  await h.message(msgWith([forwardSeg('f6')]))
  await flush()

  const result = await h.runTool(0, {}, { chatId: 'group:9', kind: 'group' })
  assert.equal(result.ok, true)
  assert.match(result.message, /第一句正文/)

  assert.deepEqual(h.tools()[0]({ chat: { kind: 'system' } }), [])

  const empty = makeHarness()
  assert.equal((await empty.runTool(0, {}, { chatId: 'private:1', kind: 'private' })).ok, false)
})

test('规则：开着才告诉她有这个本事', async () => {
  const on = makeHarness()
  assert.ok(on.rule().some((line) => line.includes('read_forward')))

  const off = makeHarness({ settings: { enabled: false } })
  assert.deepEqual(off.rule(), [])
})
