// load.test.mjs —— 用假的 api 把入口加载一遍，检查接线（不碰键鼠、不跑 PowerShell）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import mod from '../index.mjs'

const moduleDir = join(fileURLToPath(new URL('..', import.meta.url)))

/** 造一个最小的 api：只实现这个模块用到的那几个方法。 */
function makeApi(overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'pc-macro-load-'))
  const commands = new Map()
  let toolFactory = null
  const api = {
    dir: moduleDir,
    dataDir: () => dataDir,
    settings: () => ({ ...mod.defaults, ...overrides }),
    saveSettings: () => {},
    log: { info() {}, warn() {}, error() {}, debug() {} },
    command: (def) => commands.set(def.name, def),
    tool: (fn) => {
      toolFactory = fn
    },
    rule: () => {},
    onDispose: () => {},
    sendText: () => {},
    defineTool: (def) => def,
  }
  const out = mod.setup(api)
  return {
    api,
    commands,
    out,
    tools: (ctx) => (toolFactory ? toolFactory(ctx) : []),
    cleanup: () => rmSync(dataDir, { recursive: true, force: true }),
  }
}

test('入口能加载，命令和工具都接上了', () => {
  const h = makeApi({ enabled: true })
  try {
    assert.equal(mod.id, 'pc-macro')
    assert.ok(h.commands.has('macro'), '要有 /macro 命令')
    const tools = h.tools({ level: 'full', chat: { kind: 'private' } })
    assert.equal(tools.length, 2)
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      ['pc_macro_list', 'pc_macro_run'],
    )
    assert.equal(h.tools({ level: 'social', chat: { kind: 'group' } }).length, 0, '群里不给工具')
    assert.equal(h.tools({ level: 'full', chat: { kind: 'system' } }).length, 0, 'system 会话不给工具')
    assert.equal(typeof h.out.state, 'function')
  } finally {
    h.cleanup()
  }
})

test('总开关关着：命令明确拒绝，也不给工具', async () => {
  const h = makeApi({ enabled: false })
  try {
    const run = h.commands.get('macro').run
    const rec = await run('rec', { chatId: 'private:1' })
    assert.match(rec, /总开关/)
    const one = await run('run 上班签到', { chatId: 'private:1' })
    assert.match(one, /总开关/)
    assert.equal(h.tools({ level: 'full', chat: { kind: 'private' } }).length, 0)
  } finally {
    h.cleanup()
  }
})

test('群里发 /macro 一律不响应（即使发的人是主人）', async () => {
  const h = makeApi({ enabled: true })
  try {
    const run = h.commands.get('macro').run
    const inGroup = await run('status', { chatId: 'group:123456', kind: 'group' })
    assert.equal(inGroup, '', '群里应该什么都不回，当普通消息处理')
    const inPrivate = await run('status', { chatId: 'private:1', kind: 'private' })
    assert.match(inPrivate, /总开关/)
  } finally {
    h.cleanup()
  }
})

test('list / status 在没有宏的时候给可读的提示', async () => {
  const h = makeApi({ enabled: true })
  try {
    const run = h.commands.get('macro').run
    assert.match(await run('list'), /还没有宏/)
    const status = await run('status')
    assert.match(status, /总开关：开/)
    assert.match(status, /已存 0 条宏/)
    assert.match(await run(''), /键鼠宏/)
    assert.match(await run('不存在'), /不认识/)
  } finally {
    h.cleanup()
  }
})

test('save 没有录制内容时给提示；run 没有这条宏时给提示', async () => {
  const h = makeApi({ enabled: true })
  try {
    const run = h.commands.get('macro').run
    assert.match(await run('save 测试', { chatId: 'private:1' }), /没有刚录好/)
    assert.match(await run('run 不存在', { chatId: 'private:1' }), /没有叫/)
    assert.match(await run('show 不存在'), /没有叫/)
    assert.match(await run('del 不存在'), /没有叫/)
    assert.match(await run('confirm 1234'), /口令不对/)
  } finally {
    h.cleanup()
  }
})
