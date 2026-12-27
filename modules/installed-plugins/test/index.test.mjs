import test from 'node:test'
import assert from 'node:assert/strict'

import mod from '../index.mjs'

const STATUS = [
  { id: 'stickers', name: '表情包', description: '收集和发送表情包', version: '1.0.0', builtin: true, hasUser: false, enabled: true, running: 'builtin' },
  { id: 'sticker-kit', name: '表情进阶', description: '给表情加玩法', version: '1.0.0', builtin: false, hasUser: true, community: true, enabled: true, running: 'user' },
  { id: 'broken', name: '坏插件', description: '启动失败的自写模块', version: '1.0.0', builtin: false, hasUser: true, community: false, enabled: true, running: null, error: 'boom' },
]

function makeHarness({ initialSettings = {}, initialOwner = true, status = STATUS, statusImpl } = {}) {
  const state = { settings: { ...initialSettings }, owner: initialOwner, statusCalls: 0, logs: [] }
  const captured = { toolFactories: [], rules: [], commands: [] }
  const api = {
    settings: () => state.settings,
    defineTool: (definition) => definition,
    tool: (factory) => { captured.toolFactories.push(factory) },
    rule: (fn) => { captured.rules.push(fn) },
    command: (command) => { captured.commands.push(command) },
    log: {
      info: (...args) => state.logs.push(['info', ...args]),
      warn: (...args) => state.logs.push(['warn', ...args]),
      error: (...args) => state.logs.push(['error', ...args]),
      debug: (...args) => state.logs.push(['debug', ...args]),
    },
    core: {
      modules: {
        status: () => {
          state.statusCalls += 1
          return statusImpl ? statusImpl() : status
        },
      },
      hub: {
        turnSendersAllOwner: () => state.owner,
      },
    },
  }
  const exported = mod.setup(api)
  return { state, captured, api, exported }
}

test('module definition matches the repository manifest expectations', async () => {
  const { readFileSync } = await import('node:fs')
  const manifest = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'))
  assert.equal(mod.id, 'installed-plugins')
  assert.equal(mod.name, '已装插件清单')
  assert.equal(mod.version, '1.0.0')
  assert.equal(mod.api, 1)
  assert.equal(typeof mod.setup, 'function')
  assert.equal(manifest.id, mod.id)
  assert.equal(manifest.version, mod.version)
  assert.equal(manifest.api, mod.api)
  assert.equal(manifest.category, 'tool')
  assert.deepEqual(manifest.capabilities, ['plugin-internals'])
  assert.deepEqual(mod.defaults, { enabled: true, includeBuiltin: true, onlyOwner: true, maxListed: 80 })
  const keys = mod.settings.map((s) => s.key)
  assert.deepEqual(keys.sort(), ['enabled', 'includeBuiltin', 'maxListed', 'onlyOwner'])
  assert.ok(mod.settings.some((s) => s.key === 'maxListed' && s.type === 'number' && s.min === 5 && s.max === 200))
  for (const key of keys) assert.ok(key in mod.defaults, `${key} should have a documented default`)
})

test('registers one tool factory, one rule and one owner command; startup is logged', () => {
  const { captured, state } = makeHarness()
  assert.equal(captured.toolFactories.length, 1)
  assert.equal(captured.rules.length, 1)
  assert.equal(captured.commands.length, 1)
  const cmd = captured.commands[0]
  assert.equal(cmd.name, '插件')
  assert.ok(cmd.aliases.includes('已装插件'))
  assert.equal(cmd.delegatable, undefined) // commands default to owner only
  assert.equal(typeof cmd.run, 'function')
  assert.ok(state.logs.some(([level, msg]) => level === 'info' && msg.includes('已装插件清单已启动')))
})

test('tool is listed for normal chats, hidden for system chats and when disabled', () => {
  const { captured, state } = makeHarness()
  const factory = captured.toolFactories[0]
  assert.deepEqual(factory({ chat: { kind: 'system' }, sessionId: 's1' }), [])

  const tools = [].concat(factory({ chat: { kind: 'private', chatId: 'private:1' }, sessionId: 's1' }) || [])
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'list_installed_modules')
  assert.deepEqual(Object.keys(tools[0].properties), ['query', 'scope'])
  assert.deepEqual(tools[0].properties.scope.enum, ['all', 'installed', 'running', 'problems'])
  assert.deepEqual(tools[0].required || [], [])

  state.settings = { ...state.settings, enabled: false }
  assert.deepEqual(factory({ chat: { kind: 'private' }, sessionId: 's1' }), [])
})

test('tool returns the live inventory to the owner and checks permission at execute time', async () => {
  const { captured, state } = makeHarness({ initialSettings: { maxListed: 80 } })
  const tool = captured.toolFactories[0]({ chat: { kind: 'group' }, sessionId: 's1' })
  assert.equal(tool.properties.query.type, 'string')

  const asOwner = await tool.execute({})
  assert.equal(asOwner.ok, true)
  assert.match(asOwner.message, /^已装插件清单（Aurabot 模块）：共 3 个/)
  assert.match(asOwner.message, /表情进阶（sticker-kit） · 社区安装/)
  assert.match(asOwner.message, /表情包（stickers） · 内置/)
  assert.match(asOwner.message, /坏插件（broken）.*启动失败/)
  assert.equal(state.statusCalls, 1)

  // Permission is evaluated when the tool runs, not when the factory built it.
  state.owner = false
  const denied = await tool.execute({})
  assert.equal(denied.ok, false)
  assert.match(denied.message, /只有主人/)
  assert.equal(state.statusCalls, 1) // no inventory read when denied

  state.owner = true
  const filtered = await tool.execute({ query: '表情', scope: 'installed' })
  assert.equal(filtered.ok, true)
  assert.match(filtered.message, /共 1 个/)
  assert.match(filtered.message, /sticker-kit/)
  assert.equal(filtered.message.includes('（stickers）'), false)
})

test('turning onlyOwner off allows non-owner queries; enabled off is enforced at execute time', async () => {
  const { captured, state } = makeHarness({ initialSettings: { onlyOwner: false }, initialOwner: false })
  const tool = captured.toolFactories[0]({ chat: { kind: 'group' }, sessionId: 's2' })
  const allowed = await tool.execute({ scope: 'problems' })
  assert.equal(allowed.ok, true)
  assert.match(allowed.message, /共 1 个/)
  assert.match(allowed.message, /坏插件/)
  assert.equal(allowed.message.includes('表情包（stickers）'), false)

  state.owner = true
  state.settings = { enabled: false, onlyOwner: false }
  const off = await tool.execute({})
  assert.equal(off.ok, false)
  assert.match(off.message, /关着/)
})

test('read errors are returned as a failed tool result instead of throwing', async () => {
  const { captured } = makeHarness({ statusImpl: () => { throw new Error('status unavailable') } })
  const tool = captured.toolFactories[0]({ chat: { kind: 'private' }, sessionId: 's1' })
  const result = await tool.execute({})
  assert.equal(result.ok, false)
  assert.match(result.message, /读取已装插件清单失败：status unavailable/)
})

test('missing api.core.modules.status is reported clearly', async () => {
  const { captured, api } = makeHarness()
  api.core.modules = {}
  const tool = captured.toolFactories[0]({ chat: { kind: 'private' }, sessionId: 's1' })
  const result = await tool.execute({})
  assert.equal(result.ok, false)
  assert.match(result.message, /不支持读取已装插件清单/)
})

test('the rule tells her to look it up and distinguish builtin / installed', () => {
  const { captured, state } = makeHarness()
  const ruleFn = captured.rules[0]
  const rule = ruleFn()
  assert.match(rule, /list_installed_modules/)
  assert.match(rule, /别凭印象/)
  assert.match(rule, /内置模块/)
  assert.match(rule, /社区安装/)
  assert.match(rule, /Aurabot 的模块/)

  state.settings = { ...state.settings, enabled: false }
  assert.equal(ruleFn(), '')
})

test('command lists modules, filters by keyword, and respects settings', async () => {
  const { captured, state } = makeHarness()
  const cmd = captured.commands[0]

  const all = await cmd.run('')
  assert.match(all, /^已装插件清单（Aurabot 模块）：共 3 个/)
  assert.match(all, /自己装的（2 个）/)
  assert.match(all, /内置模块（1 个）/)

  const filtered = await cmd.run('表情')
  assert.match(filtered, /^匹配「表情」的已装插件（Aurabot 模块）：共 2 个/)
  assert.match(filtered, /sticker-kit/)
  assert.match(filtered, /stickers/)
  assert.equal(filtered.includes('坏插件'), false)

  const noMatch = await cmd.run('完全没有的词')
  assert.match(noMatch, /没有找到匹配的插件。/)

  state.settings = { ...state.settings, includeBuiltin: false }
  const noBuiltin = await cmd.run('')
  assert.equal(noBuiltin.includes('内置模块（'), false)
  assert.equal(noBuiltin.includes('（stickers）'), false)
  assert.match(noBuiltin, /共 2 个/)

  state.settings = { ...state.settings, enabled: false }
  assert.equal(await cmd.run(''), '已装插件清单是关的')
})

test('exported read() gives other modules the same rendered snapshot', async () => {
  const { exported, state } = makeHarness()
  const result = exported.read({ query: '表情' })
  assert.equal(result.ok, true)
  assert.match(result.message, /共 2 个/)
  assert.equal(state.statusCalls, 1)

  state.settings = { ...state.settings, includeBuiltin: false }
  const noBuiltin = exported.read({ query: '表情' })
  assert.match(noBuiltin.message, /共 1 个/)
  assert.equal(noBuiltin.message.includes('（stickers）'), false)
})
