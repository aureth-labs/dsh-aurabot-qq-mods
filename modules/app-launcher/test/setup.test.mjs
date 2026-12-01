// 装配层的测试：用一个假的 api 跑 setup()，检查命令/工具的挂载与主人限制。
// 不启动任何真程序：白名单里放一个不存在的 exe，只验证解析、确认码和闸门。
// 跑法：node --test modules/app-launcher/test/setup.test.mjs

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import mod from '../index.mjs'

const PROGRAMS = [
  '# 测试用白名单',
  '测试 = "C:\\Windows\\System32\\qq-mod-test-not-real.exe" -flag',
].join('\n')

/** 假 api：只实现这个模块用到的接口，把注册的东西留在外面的表里。 */
function makeApi(overrides = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'app-launcher-'))
  // empty: true → 模拟「第一次装上，配置里什么都没有」，用来验默认值回写那条路
  const settings = overrides.empty
    ? {}
    : { enabled: true, programs: PROGRAMS, confirmStop: true, rateLimit: 60, ...overrides.settings }
  const state = { commands: new Map(), tool: null, rules: [], saved: null, settings }
  const api = {
    settings: () => state.settings,
    saveSettings: (next) => { state.saved = next; state.settings = next },
    dataDir: () => dataDir,
    isOwner: (id) => String(id) === '10001',
    command: (def) => { state.commands.set(def.name, def) },
    tool: (fn) => { state.tool = fn },
    defineTool: (def) => def,
    rule: (scope, fn) => { state.rules.push({ scope, fn }) },
    log: { info: () => {}, warn: () => {}, error: () => {} },
  }
  return { api, state, cleanup: () => rmSync(dataDir, { recursive: true, force: true }) }
}

const ownerChat = { kind: 'private', isOwner: true, userId: '10001' }
const strangerChat = { kind: 'private', isOwner: false, userId: '20002' }

test('默认值写回配置，四个命令都挂上了', () => {
  const { api, state, cleanup } = makeApi({ empty: true })
  try {
    mod.setup(api)
    assert.equal(state.saved.enabled, false)
    assert.match(state.saved.programs, /一行一个/)
    for (const name of ['程序', '开', '关', '确认']) assert.ok(state.commands.has(name), `缺命令 /${name}`)
  } finally { cleanup() }
})

test('命令只认主人', async () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    const out = await state.commands.get('开').run('测试', { userId: '20002' })
    assert.match(out, /只认主人/)
    const out2 = await state.commands.get('程序').run('', { userId: '20002' })
    assert.match(out2, /只认主人/)
  } finally { cleanup() }
})

test('/开 缺参数、别名不存在都给说法', async () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    assert.match(await state.commands.get('开').run('', { userId: '10001' }), /要开哪个/)
    assert.match(await state.commands.get('开').run('没有这个', { userId: '10001' }), /白名单里没有/)
  } finally { cleanup() }
})

test('/开 遇到 exe 不在不会硬启', async () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    assert.match(await state.commands.get('开').run('测试', { userId: '10001' }), /exe 不在这个位置/)
  } finally { cleanup() }
})

test('关闭要确认，确认码能用且一次性', async () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    const asked = await state.commands.get('关').run('测试', { userId: '10001' })
    const id = (asked.match(/确认 (\d{4})/) || [])[1]
    assert.ok(id, '应该返回 4 位确认码：' + asked)
    const done = await state.commands.get('确认').run(id, { userId: '10001' })
    assert.match(done, /本来就没在运行|已关闭/)
    const again = await state.commands.get('确认').run(id, { userId: '10001' })
    assert.match(again, /不对|过期/)
  } finally { cleanup() }
})

test('确认码不在 5 分钟内用会过期', async () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    const asked = await state.commands.get('关').run('测试', { userId: '10001' })
    const id = (asked.match(/确认 (\d{4})/) || [])[1]
    const realNow = Date.now
    try {
      Date.now = () => realNow() + 6 * 60_000
      assert.match(await state.commands.get('确认').run(id, { userId: '10001' }), /不对|过期/)
    } finally { Date.now = realNow }
  } finally { cleanup() }
})

test('关掉确认开关就直接关', async () => {
  const { api, state, cleanup } = makeApi({ settings: { confirmStop: false } })
  try {
    mod.setup(api)
    assert.match(await state.commands.get('关').run('测试', { userId: '10001' }), /本来就没在运行|已关闭/)
  } finally { cleanup() }
})

test('总开关关着时所有命令只回提示', async () => {
  const { api, state, cleanup } = makeApi({ settings: { enabled: false } })
  try {
    mod.setup(api)
    assert.match(await state.commands.get('开').run('测试', { userId: '10001' }), /总开关没开/)
    assert.match(await state.commands.get('关').run('测试', { userId: '10001' }), /总开关没开/)
  } finally { cleanup() }
})

test('工具只在主人私聊挂出来，执行前再核一次', async () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    assert.deepEqual(state.tool({ chat: { kind: 'group', isOwner: false }, level: 'full' }), [])
    assert.deepEqual(state.tool({ chat: ownerChat, level: 'chat' }), [])
    const tool = state.tool({ chat: ownerChat, level: 'full' })
    assert.equal(tool.name, 'app_launcher')
    assert.deepEqual(tool.required, ['op'])

    const deny = await tool.execute({ op: 'list' }, { chat: strangerChat })
    assert.equal(deny.ok, false)
    assert.match(deny.message, /只认主人/)

    const unknown = await tool.execute({ op: 'reboot' }, { chat: ownerChat })
    assert.match(unknown.message, /不认识的 op/)
  } finally { cleanup() }
})

test('工具清单能列出白名单和解析问题', async () => {
  const { api, state, cleanup } = makeApi({ settings: { programs: '坏行没有等号\n测试 = "C:\\Windows\\System32\\x.exe"' } })
  try {
    mod.setup(api)
    const tool = state.tool({ chat: ownerChat, level: 'full' })
    const r = await tool.execute({ op: 'list' }, { chat: ownerChat })
    assert.equal(r.ok, true)
    assert.match(r.message, /测试/)
    assert.match(r.message, /没生效/)
    assert.match(r.message, /少了等号/)
  } finally { cleanup() }
})

test('工具关闭同样先要确认码', async () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    const tool = state.tool({ chat: ownerChat, level: 'full' })
    const asked = await tool.execute({ op: 'stop', name: '测试' }, { chat: ownerChat })
    assert.equal(asked.needConfirm, true)
    const id = asked.id
    const done = await tool.execute({ op: 'stop', name: '测试', confirm: true, id }, { chat: ownerChat })
    assert.match(done.message, /本来就没在运行|已关闭/)
  } finally { cleanup() }
})

test('注入给模型的规矩里带白名单别名', () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    assert.equal(state.rules.length, 1)
    assert.equal(state.rules[0].scope, 'private')
    assert.match(state.rules[0].fn(), /测试/)
    assert.match(state.rules[0].fn(), /confirm=true/)
  } finally { cleanup() }
})
