import test from 'node:test'
import assert from 'node:assert/strict'
import module from '../index.mjs'
import {
  TAG,
  buildMemoryEntry,
  formatList,
  isImportantEvent,
  parseCommand,
  validateEventText,
} from '../lib/important.mjs'

test('validateEventText：折叠空白、拒绝空内容和超长内容', () => {
  assert.deepEqual(validateEventText('  今天\n主人   说了一件大事  '), {
    ok: true,
    text: '今天 主人 说了一件大事',
    length: 12,
  })
  assert.equal(validateEventText(' \n ').ok, false)
  assert.equal(validateEventText('a'.repeat(200)).ok, true)
  assert.equal(validateEventText('a'.repeat(201)).ok, false)
  assert.equal(validateEventText('a'.repeat(11), { maxChars: 10 }).ok, false)
})

test('buildMemoryEntry：永久档、重要度 1、带固定标签', () => {
  const entry = buildMemoryEntry({
    text: '  2026-12-26 主人说下次要好好感谢肥鱼大人 ',
    userId: '1807899137',
    userName: '主人',
    chatId: 'private:1807899137',
    now: 1798290000000,
  })
  assert.deepEqual(entry, {
    text: '2026-12-26 主人说下次要好好感谢肥鱼大人',
    about: '1807899137',
    aboutName: '主人',
    tags: [TAG],
    importance: 1,
    source: 'tool',
    chatId: 'private:1807899137',
    saidAt: 1798290000000,
    status: 'fact',
    tier: 0,
  })
})

test('parseCommand：帮助、列表、带前缀记录和裸内容', () => {
  assert.deepEqual(parseCommand(''), { action: 'help' })
  assert.deepEqual(parseCommand('列表'), { action: 'list', limit: 20 })
  assert.deepEqual(parseCommand('列表 50'), { action: 'list', limit: 50 })
  assert.deepEqual(parseCommand('列表 999'), { action: 'list', limit: 100 })
  assert.deepEqual(parseCommand('记 考试通过'), { action: 'add', text: '考试通过' })
  assert.deepEqual(parseCommand('记录：主人说下次谢谢我'), { action: 'add', text: '主人说下次谢谢我' })
  assert.deepEqual(parseCommand('记一下今天生日'), { action: 'add', text: '今天生日' })
  assert.deepEqual(parseCommand('主人说下次请我吃白米饭'), {
    action: 'add',
    text: '主人说下次请我吃白米饭',
  })
})

test('isImportantEvent / formatList：只留当前用户的有效永久条目，按时间倒序', () => {
  const now = Date.parse('2026-12-28T12:00:00+08:00')
  const items = [
    { id: 'a', text: '旧事', at: now - 2000, about: '1', tags: [TAG], tier: 0 },
    { id: 'b', text: '新事', at: now - 1000, about: '1', tags: [TAG], tier: 0 },
    { id: 'c', text: '别人的', at: now, about: '2', tags: [TAG], tier: 0 },
    { id: 'd', text: '不是永久', at: now, about: '1', tags: [TAG], tier: 3 },
    { id: 'e', text: '已作废', at: now, about: '1', tags: [TAG], tier: 0, invalidAt: now - 1 },
    { id: 'f', text: '被取代', at: now, about: '1', tags: [TAG], tier: 0, supersededBy: 'b' },
    { id: 'g', text: '普通记忆', at: now, about: '1', tags: ['其他'], tier: 0 },
  ]
  assert.equal(isImportantEvent(items[0], { userId: '1', now }), true)
  assert.equal(isImportantEvent(items[2], { userId: '1', now }), false)
  assert.equal(isImportantEvent(items[3], { userId: '1', now }), false)
  const out = formatList(items, { userId: '1', limit: 20, now })
  assert.match(out, /^重要事件（2 条）/)
  assert.ok(out.indexOf('新事') < out.indexOf('旧事'))
  assert.ok(!out.includes('别人的'))
  assert.ok(!out.includes('不是永久'))
  assert.ok(!out.includes('已作废'))
  assert.equal(formatList([], { userId: '1', now }), '还没有记过重要事件。')
})

function fakeApi(memory, settings = { enabled: true, maxChars: 200 }) {
  const state = { rule: null, provider: null, command: null }
  const api = {
    settings: () => settings,
    rule: (fn) => { state.rule = fn },
    tool: (fn) => { state.provider = fn },
    defineTool: (def) => def,
    command: (def) => { state.command = def },
    use: (id) => (id === 'memory' ? memory : null),
    log: { warn() {} },
  }
  module.setup(api)
  return state
}

function makeMemory() {
  const calls = []
  const items = []
  return {
    calls,
    items,
    add(entry) {
      calls.push(entry)
      items.push({ id: String(items.length + 1), at: entry.saidAt, ...entry })
      return { ok: true, message: '✓' }
    },
    list(q) {
      assert.equal(q, '')
      return items
    },
  }
}

test('工具只在主人私聊挂出，写入参数正确，列表能读回', async () => {
  const memory = makeMemory()
  const state = fakeApi(memory)
  assert.match(state.rule('private'), /important_event_add/)
  assert.equal(state.rule('social'), undefined)
  assert.deepEqual(state.provider({ chat: { kind: 'group', chatId: 'group:1', userId: '1' }, level: 'full' }), [])
  assert.deepEqual(state.provider({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'social' }), [])

  const tools = state.provider({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full' })
  assert.deepEqual(tools.map((t) => t.name), ['important_event_add', 'important_event_list'])
  const saved = await tools[0].execute({ text: '  今天记一条重要的事 ' })
  assert.equal(saved.ok, true)
  assert.equal(memory.calls.length, 1)
  assert.equal(memory.calls[0].tier, 0)
  assert.equal(memory.calls[0].about, '1')
  assert.equal(memory.calls[0].chatId, 'private:1')
  assert.deepEqual(memory.calls[0].tags, [TAG])

  const listed = await tools[1].execute({})
  assert.equal(listed.ok, true)
  assert.match(listed.message, /今天记一条重要的事/)
})

test('命令：仅主人私聊、记录、列表、拒绝群聊和超长', async () => {
  const memory = makeMemory()
  const state = fakeApi(memory)
  const cmd = state.command
  assert.equal(cmd.sensitive, true)
  assert.match(await cmd.run('', { chatId: 'private:1', userId: '1', nickname: '主人' }), /重要事件用法/)
  assert.equal(await cmd.run('记 x', { chatId: 'group:2', userId: '1' }), '重要事件只在主人私聊里记，群里不展开。')
  assert.match(await cmd.run('记 今天主人夸了我', { chatId: 'private:1', userId: '1', nickname: '主人' }), /已记进重要事件/)
  assert.match(await cmd.run('列表', { chatId: 'private:1', userId: '1' }), /今天主人夸了我/)
  assert.match(await cmd.run('a'.repeat(201), { chatId: 'private:1', userId: '1' }), /太长了/)
  assert.equal(memory.calls.length, 1)
})

test('记忆模块不在或入口关闭时给出说明，不假装记上', async () => {
  const state = fakeApi(null)
  const tools = state.provider({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full' })
  const result = await tools[0].execute({ text: '测试' })
  assert.equal(result.ok, false)
  assert.match(result.message, /记不进去/)
  assert.match(await state.command.run('记 测试', { chatId: 'private:1', userId: '1' }), /记不进去/)

  const off = fakeApi(makeMemory(), { enabled: false, maxChars: 200 })
  assert.equal(off.rule('private'), undefined)
  assert.deepEqual(off.provider({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full' }), [])
  assert.match(await off.command.run('列表', { chatId: 'private:1', userId: '1' }), /关着/)
})
