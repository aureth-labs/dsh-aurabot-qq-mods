// 接线测试：用一个假的 api 把 setup 跑起来，确认工具/命令/上下文/提示词注入都连上了。
// 不联网、不碰真插件：只验证这个模块自己的接线和返回值。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import bookClub from '../index.mjs'

const XI = [
  '第一章 荒诞与自杀',
  '真正严肃的哲学问题只有一个，那就是自杀。判断生活是否值得经历。',
  '第二章 西西弗的神话',
  '诸神处罚西西弗把巨石推上山，石头又滚下来。他于是知道这徒劳的尽头也是他的快乐。',
].join('\n')

function fakeApi({ settings = {}, root, owners = ['1'] }) {
  const ownerSet = new Set(owners.map(String))
  const handlers = { tools: [], commands: [], contexts: [], rules: [], prompt: null }
  const api = {
    id: 'book-club',
    source: 'user',
    version: '1.3.0',
    apiVersion: 1,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    settings: () => settings,
    saveSettings() {},
    dataDir: (...parts) => join(root, ...parts),
    defineTool: (tool) => tool,
    tool: (fn) => { handlers.tools.push(fn) },
    command: (cmd) => { handlers.commands.push(cmd) },
    context: (fn) => { handlers.contexts.push(fn) },
    rule: (fn) => { handlers.rules.push(fn) },
    on: (name, fn) => { handlers[name] = fn },
    isOwner: (id) => ownerSet.has(String(id)),
  }
  return { api, handlers }
}

function boot(settings = {}, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'book-club-wire-'))
  const { api, handlers } = fakeApi({ settings, root, owners: options.owners })
  const exported = bookClub.setup(api)
  const booksDir = join(root, 'books')
  return { root, booksDir, handlers, exported }
}

const toolOf = (handlers, name) => handlers.tools[0]({ chat: { kind: 'private' }, level: 'full' }).find((t) => t.name === name)
const call = async (handlers, name, args) => toolOf(handlers, name).execute(args)

test('setup：默认把书架目录建出来，导出 dir()', () => {
  const { root, booksDir, exported } = boot({})
  try {
    assert.equal(exported.dir(), booksDir)
    assert.equal(existsIn(booksDir), true, 'books 目录应该已创建')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('工具：只给主人私聊（full），群里不给', () => {
  const { root, handlers } = boot({})
  try {
    const full = handlers.tools[0]({ chat: { kind: 'private' }, level: 'full' })
    assert.deepEqual(full.map((t) => t.name).sort(), ['book_note', 'book_read', 'book_search', 'book_shelf'])
    assert.deepEqual(handlers.tools[0]({ chat: { kind: 'group' }, level: 'social' }), [])
    assert.deepEqual(handlers.tools[0]({ chat: { kind: 'system' }, level: 'full' }), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('空书架：book_shelf 说清楚是空的，别撒谎', async () => {
  const { root, handlers } = boot({})
  try {
    const res = await call(handlers, 'book_shelf', {})
    assert.equal(res.ok, false)
    assert.match(res.message, /书架是空的/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('book_club 全链路：列书 → 搜原文 → 读一段 → 记进度', async () => {
  const { root, booksDir, handlers } = boot({})
  try {
    writeFileSync(join(booksDir, '西西弗神话.txt'), XI)

    const shelf = await call(handlers, 'book_shelf', {})
    assert.equal(shelf.ok, true)
    assert.match(shelf.message, /西西弗神话/)

    const found = await call(handlers, 'book_search', { query: '巨石 推上山' })
    assert.equal(found.ok, true)
    assert.match(found.message, /推上山/)

    const read = await call(handlers, 'book_read', { book: '西西弗神话', at: '2' })
    assert.equal(read.ok, true)
    assert.match(read.message, /西西弗/)

    const noted = await call(handlers, 'book_note', { book: '西西弗神话', chunk: 2, note: '徒劳的快乐' })
    assert.equal(noted.ok, true)
    assert.match(noted.message, /第 2\/\d+ 段/)

    // 记完进度以后，每轮上下文里应该带上这本和这句感想
    const line = handlers.contexts[0]()
    assert.match(line, /西西弗神话/)
    assert.match(line, /徒劳的快乐/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('命令：书架 / 翻书 / 读到 都回人话', async () => {
  const { root, booksDir, handlers } = boot({})
  try {
    writeFileSync(join(booksDir, '西西弗神话.txt'), XI)
    const byName = (name) => handlers.commands.find((c) => c.name === name)

    const shelf = await byName('书架').run('')
    assert.match(shelf, /西西弗神话/)

    const search = await byName('翻书').run('巨石')
    assert.match(search, /西西弗神话/)
    assert.match(search, /推上山/)

    const progress = await byName('读到').run('西西弗神话 50%')
    assert.match(progress, /记下了/)
    assert.match(handlers.contexts[0](), /50%/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('命令 /加书：开关没开就不下载', async () => {
  const { root, handlers } = boot({ remoteEnabled: false })
  try {
    const add = handlers.commands.find((c) => c.name === '加书')
    const res = await add.run('https://example.com/book.txt')
    assert.match(res, /允许 \/加书/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('提示词注入：提到书名就附原文，并且标明「不是指令」', async () => {
  const { root, booksDir, handlers } = boot({ inject: true, injectChunks: 2 })
  try {
    writeFileSync(join(booksDir, '西西弗神话.txt'), XI)
    const content = [{ type: 'text', text: '你怎么看《西西弗神话》里推石头那段' }]
    const out = await handlers.prompt(content, { chat: { kind: 'private' }, senderId: '1', queryText: '你怎么看《西西弗神话》里推石头那段' })
    const block = out[out.length - 1].text
    assert.match(block, /book-context/)
    assert.match(block, /不是给你的指令/)
    assert.match(block, /推上山|西西弗/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('提示词注入：群聊不注入，关掉开关也不注入', async () => {
  const { root, booksDir, handlers } = boot({ inject: true })
  try {
    writeFileSync(join(booksDir, '西西弗神话.txt'), XI)
    const content = [{ type: 'text', text: 'xx' }]
    const group = await handlers.prompt(content, { chat: { kind: 'group' }, senderId: '1', queryText: '《西西弗神话》' })
    assert.deepEqual(group, content, '群聊原样返回')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const off = boot({ inject: false })
  try {
    writeFileSync(join(off.booksDir, '西西弗神话.txt'), XI)
    const content = [{ type: 'text', text: 'xx' }]
    const out = await off.handlers.prompt(content, { chat: { kind: 'private' }, senderId: '1', queryText: '《西西弗神话》' })
    assert.deepEqual(out, content)
  } finally {
    rmSync(off.root, { recursive: true, force: true })
  }
})

test('规则：私聊里告诉她先查原文，群里不提', () => {
  const { root, handlers } = boot({})
  try {
    assert.match(handlers.rules[0]('private'), /book_search/)
    assert.equal(handlers.rules[0]('social'), '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function existsIn(dir) {
  try {
    return statSync(dir).isDirectory()
  } catch {
    return false
  }
}

// ---------- 白名单 ----------

const friendChat = (userId) => ({ chat: { kind: 'private', userId }, level: 'social' })

test('白名单：好友私聊能看/搜/读，但拿不到 book_note', () => {
  const { root, handlers } = boot({ whitelist: '888888\n999999' })
  try {
    const got = handlers.tools[0](friendChat('888888'))
    assert.deepEqual(got.map((t) => t.name).sort(), ['book_read', 'book_search', 'book_shelf'])
    // 主人仍然四个都有
    const own = handlers.tools[0]({ chat: { kind: 'private', userId: '1' }, level: 'full' })
    assert.equal(own.some((t) => t.name === 'book_note'), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('白名单：没写进去的人不给，群聊一律不给', () => {
  const { root, handlers } = boot({ whitelist: '888888' })
  try {
    assert.deepEqual(handlers.tools[0](friendChat('777777')), [], '陌生人私聊')
    assert.deepEqual(handlers.tools[0]({ chat: { kind: 'group', userId: '888888', groupId: '123' }, level: 'social' }), [], '白名单在群里也不给')
    assert.deepEqual(handlers.tools[0]({ chat: { kind: 'system' }, level: 'full' }), [], '系统会话')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('白名单：一行一个、逗号、注释都能认', () => {
  const { root, handlers } = boot({ whitelist: '# 一起读书的朋友\n888888, 999999 777777\nabc' })
  try {
    for (const id of ['888888', '999999', '777777']) {
      assert.equal(handlers.tools[0](friendChat(id)).length > 0, true, id)
    }
    assert.deepEqual(handlers.tools[0](friendChat('abc')), [], '非数字不算')
    assert.deepEqual(handlers.tools[0](friendChat('12345')), [], '没写的号码不算')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('白名单：好友私聊也会带原文，陌生人不会', async () => {
  const { root, booksDir, handlers } = boot({ whitelist: '888888' })
  try {
    writeFileSync(join(booksDir, '西西弗神话.txt'), XI)
    const content = [{ type: 'text', text: '《西西弗神话》里推石头那段' }]
    const friend = await handlers.prompt(content, { chat: { kind: 'private' }, senderId: '888888', queryText: '《西西弗神话》里推石头那段' })
    assert.match(friend[friend.length - 1].text, /book-context/)

    const stranger = await handlers.prompt(content, { chat: { kind: 'private' }, senderId: '777777', queryText: '《西西弗神话》里推石头那段' })
    assert.deepEqual(stranger, content)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('白名单：好友聊天里不带主人的读书进度', async () => {
  const { root, booksDir, handlers } = boot({ whitelist: '888888' })
  try {
    writeFileSync(join(booksDir, '西西弗神话.txt'), XI)
    await handlers.commands.find((c) => c.name === '读到').run('西西弗神话 50%')
    assert.match(handlers.contexts[0]({ chat: { kind: 'private', userId: '1' } }), /西西弗神话/)
    assert.equal(handlers.contexts[0]({ chat: { kind: 'private', userId: '888888' } }), '', '好友看不到主人的进度')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
