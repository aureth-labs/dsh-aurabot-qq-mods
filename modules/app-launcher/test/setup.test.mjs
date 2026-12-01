// 装配层的测试：用一个假的 api + 假的 runner 跑 setup()，检查命令/工具的挂载、主人限制和确认码。
// 不启动任何真进程、也不查 tasklist：CI 跑在 ubuntu 上，真调这两个只会是 ENOENT。
// 跑法：node --test modules/app-launcher/test/setup.test.mjs

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import mod from '../index.mjs'

const PROGRAMS = [
  '# 测试用白名单',
  '测试 = "C:\\Windows\\System32\\qq-mod-test.exe" -flag',
].join('\n')

/** 假 runner：记下被调用时传了什么，按预设返回。 */
function fakeRunner(over = {}) {
  const calls = { running: [], start: [], stop: [] }
  return {
    calls,
    runningMap: async (images) => { calls.running.push([...images]); return over.running || {} },
    startProgram: (entry, opts) => { calls.start.push({ entry, opts }); return over.start || { ok: true, pid: 4321 } },
    stopProgram: async (image) => { calls.stop.push(image); return over.stop || { ok: true } },
  }
}

/** 假 api：只实现这个模块用到的接口，把注册的东西留在外面的表里。 */
function makeApi({ empty = false, settings = {}, hooks = {} } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'app-launcher-'))
  const state = {
    commands: new Map(),
    tool: null,
    rules: [],
    saved: null,
    // empty: true → 模拟「第一次装上，配置里什么都没有」，用来验默认值回写那条路
    settings: empty ? {} : { enabled: true, programs: PROGRAMS, confirmStop: true, rateLimit: 60, ...settings },
  }
  const api = {
    settings: () => state.settings,
    saveSettings: (next) => { state.saved = next; state.settings = next },
    dataDir: () => dataDir,
    isOwner: (id) => String(id) === '10001',
    command: (def) => { state.commands.set(def.name, def) },
    tool: (fn) => { state.tool = fn },
    defineTool: (def) => def,
    // 和宿主的 api.rule(fn) 一致：只收一个函数
    rule: (fn) => { state.rules.push(fn) },
    log: { info: () => {}, warn: () => {}, error: () => {} },
    __appLauncherTestHooks: { exists: () => true, ...hooks },
  }
  return { api, state, cleanup: () => rmSync(dataDir, { recursive: true, force: true }) }
}

const ownerChat = { kind: 'private', isOwner: true, userId: '10001' }
const strangerChat = { kind: 'private', isOwner: false, userId: '20002' }
const fromOwner = { userId: '10001' }

test('默认值写回配置，四个命令都挂上了', () => {
  const { api, state, cleanup } = makeApi({ empty: true })
  try {
    mod.setup(api)
    assert.equal(state.saved.enabled, false)
    assert.match(state.saved.programs, /一行一个/)
    assert.equal(state.saved.rateLimit, 60)
    for (const name of ['程序', '开', '关', '确认']) assert.ok(state.commands.has(name), `缺命令 /${name}`)
  } finally { cleanup() }
})

test('命令只认主人', async () => {
  const { api, state, cleanup } = makeApi()
  try {
    mod.setup(api)
    assert.match(await state.commands.get('开').run('测试', { userId: '20002' }), /只认主人/)
    assert.match(await state.commands.get('程序').run('', { userId: '20002' }), /只认主人/)
    assert.match(await state.commands.get('关').run('测试', { userId: '20002' }), /只认主人/)
  } finally { cleanup() }
})

test('/开 缺参数、别名不存在都给说法，且不启动任何东西', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ hooks: runner })
  try {
    mod.setup(api)
    assert.match(await state.commands.get('开').run('', fromOwner), /要开哪个/)
    assert.match(await state.commands.get('开').run('没有这个', fromOwner), /白名单里没有/)
    assert.equal(runner.calls.start.length, 0)
  } finally { cleanup() }
})

test('/开 只把白名单里那一行原样交出去（路径/参数/工作目录都不是 AI 给的）', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ hooks: runner })
  try {
    mod.setup(api)
    const out = await state.commands.get('开').run('测试', fromOwner)
    assert.match(out, /已启动「测试」（pid 4321）/)
    assert.equal(runner.calls.start.length, 1)
    const { entry } = runner.calls.start[0]
    assert.equal(entry.exe, 'C:\\Windows\\System32\\qq-mod-test.exe')
    assert.deepEqual(entry.args, ['-flag'])
    assert.equal(entry.cwd, 'C:\\Windows\\System32')
  } finally { cleanup() }
})

test('/开 遇到 exe 不在不会硬启', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ hooks: { ...runner, exists: () => false } })
  try {
    mod.setup(api)
    assert.match(await state.commands.get('开').run('测试', fromOwner), /exe 不在这个位置/)
    assert.equal(runner.calls.start.length, 0)
  } finally { cleanup() }
})

test('关闭要确认：先给确认码，确认后才真关，码一次性', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ hooks: runner })
  try {
    mod.setup(api)
    const asked = await state.commands.get('关').run('测试', fromOwner)
    const id = (asked.match(/确认 (\d{4})/) || [])[1]
    assert.ok(id, '应该返回 4 位确认码：' + asked)
    assert.equal(runner.calls.stop.length, 0, '没确认之前不能真的结束进程')

    assert.match(await state.commands.get('确认').run(id, fromOwner), /已关闭「测试」/)
    assert.deepEqual(runner.calls.stop, ['qq-mod-test.exe'])

    assert.match(await state.commands.get('确认').run(id, fromOwner), /不对|过期/)
    assert.equal(runner.calls.stop.length, 1)
  } finally { cleanup() }
})

test('确认码 5 分钟后过期', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ hooks: runner })
  try {
    mod.setup(api)
    const id = ((await state.commands.get('关').run('测试', fromOwner)).match(/确认 (\d{4})/) || [])[1]
    const realNow = Date.now
    try {
      Date.now = () => realNow() + 6 * 60_000
      assert.match(await state.commands.get('确认').run(id, fromOwner), /过期/)
    } finally { Date.now = realNow }
    assert.equal(runner.calls.stop.length, 0)
  } finally { cleanup() }
})

test('关掉确认开关就直接关；已经没在跑时说法不同', async () => {
  const runner = fakeRunner({ stop: { ok: true, alreadyClosed: true } })
  const { api, state, cleanup } = makeApi({ settings: { confirmStop: false }, hooks: runner })
  try {
    mod.setup(api)
    assert.match(await state.commands.get('关').run('测试', fromOwner), /本来就没在运行/)
    assert.deepEqual(runner.calls.stop, ['qq-mod-test.exe'])
  } finally { cleanup() }
})

test('结束进程失败时把原因带回来', async () => {
  const runner = fakeRunner({ stop: { ok: false, message: '结束 x 失败：拒绝访问（可能需要管理员权限）' } })
  const { api, state, cleanup } = makeApi({ settings: { confirmStop: false }, hooks: runner })
  try {
    mod.setup(api)
    assert.match(await state.commands.get('关').run('测试', fromOwner), /拒绝访问/)
  } finally { cleanup() }
})

test('总开关关着时所有命令只回提示，不碰进程', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ settings: { enabled: false }, hooks: runner })
  try {
    mod.setup(api)
    assert.match(await state.commands.get('开').run('测试', fromOwner), /总开关没开/)
    assert.match(await state.commands.get('关').run('测试', fromOwner), /总开关没开/)
    assert.equal(runner.calls.start.length + runner.calls.stop.length, 0)
  } finally { cleanup() }
})

test('/程序 列出白名单、运行状态和没生效的行', async () => {
  const runner = fakeRunner({ running: { 'qq-mod-test.exe': [777] } })
  const { api, state, cleanup } = makeApi({
    settings: { programs: ['坏行没有等号', '测试 = "C:\\Windows\\System32\\qq-mod-test.exe"'].join('\n') },
    hooks: runner,
  })
  try {
    mod.setup(api)
    const out = await state.commands.get('程序').run('', fromOwner)
    assert.match(out, /运行中 测试/)
    assert.match(out, /没生效/)
    assert.match(out, /少了等号/)
    assert.deepEqual(runner.calls.running[0], ['qq-mod-test.exe'])
  } finally { cleanup() }
})

test('/程序 日志 没有记录时给一句话', async () => {
  const { api, state, cleanup } = makeApi({ hooks: fakeRunner() })
  try {
    mod.setup(api)
    assert.match(await state.commands.get('程序').run('日志', fromOwner), /还没有操作日志/)
  } finally { cleanup() }
})

test('限速：窗口内超过上限就拒', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ settings: { rateLimit: 2 }, hooks: runner })
  try {
    mod.setup(api)
    await state.commands.get('开').run('测试', fromOwner)
    await state.commands.get('开').run('测试', fromOwner)
    assert.match(await state.commands.get('开').run('测试', fromOwner), /操作太频繁/)
    assert.equal(runner.calls.start.length, 2)
  } finally { cleanup() }
})

test('工具只在主人私聊挂出来（宿主里 level=full 就是主人私聊）', async () => {
  const { api, state, cleanup } = makeApi({ hooks: fakeRunner() })
  try {
    mod.setup(api)
    // 群里 / 白名单里的别人私聊 / 没有工具的会话，一律不给
    assert.deepEqual(state.tool({ chat: { kind: 'group', userId: '1098' }, level: 'group-full' }), [])
    assert.deepEqual(state.tool({ chat: strangerChat, level: 'social' }), [])
    assert.deepEqual(state.tool({ chat: ownerChat, level: 'chat' }), [])

    const tool = state.tool({ chat: ownerChat, level: 'full' })
    assert.equal(tool.name, 'app_launcher')
    assert.deepEqual(tool.required, ['op'])
    assert.match((await tool.execute({ op: 'reboot' }, {})).message, /不认识的 op/)
    assert.match((await tool.execute({ op: 'start' }, {})).message, /要开哪个程序/)
    // execute 的第二个参数是 DSH 的执行信息，不是 chat：身份只认挂工具时那个闭包
    assert.equal((await tool.execute({ op: 'list' }, { chat: strangerChat })).ok, true)
  } finally { cleanup() }
})

test('工具 start / stop 走的是同一套闸门', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ hooks: runner })
  try {
    mod.setup(api)
    const tool = state.tool({ chat: ownerChat, level: 'full' })
    const started = await tool.execute({ op: 'start', name: '测试' }, { chat: ownerChat })
    assert.equal(started.ok, true)
    assert.deepEqual(runner.calls.start[0].entry.args, ['-flag'])

    const asked = await tool.execute({ op: 'stop', name: '测试' }, { chat: ownerChat })
    assert.equal(asked.needConfirm, true)
    assert.equal(runner.calls.stop.length, 0)

    const done = await tool.execute({ op: 'stop', name: '测试', confirm: true, id: asked.id }, { chat: ownerChat })
    assert.equal(done.ok, true)
    assert.deepEqual(runner.calls.stop, ['qq-mod-test.exe'])
  } finally { cleanup() }
})

test('工具用别人点开的确认码会被挡回来', async () => {
  const runner = fakeRunner()
  const { api, state, cleanup } = makeApi({ hooks: runner })
  try {
    mod.setup(api)
    const tool = state.tool({ chat: ownerChat, level: 'full' })
    const asked = await tool.execute({ op: 'stop', name: '测试' }, { chat: ownerChat })
    const wrong = await tool.execute({ op: 'stop', name: '别的', confirm: true, id: asked.id }, { chat: ownerChat })
    assert.equal(wrong.ok, false)
    assert.match(wrong.message, /对应的是「测试」/)
    assert.equal(runner.calls.stop.length, 0)
  } finally { cleanup() }
})

test('注入给模型的规矩只给主人私聊，且带白名单别名', () => {
  const { api, state, cleanup } = makeApi({ hooks: fakeRunner() })
  try {
    mod.setup(api)
    // 宿主的 api.rule 只收一个 fn(kind, cfg)：注册时就该是一个函数，不是 (kind, fn) 两参
    assert.equal(state.rules.length, 1)
    assert.equal(typeof state.rules[0], 'function')
    const rule = state.rules[0]
    assert.match(rule('private'), /测试/)
    assert.match(rule('private'), /confirm=true/)
    assert.equal(rule('social'), '')
    assert.equal(rule('group-owner'), '')
  } finally { cleanup() }
})

test('总开关关着时不往私聊里注入规矩', () => {
  const { api, state, cleanup } = makeApi({ settings: { enabled: false }, hooks: fakeRunner() })
  try {
    mod.setup(api)
    assert.equal(state.rules[0]('private'), '')
  } finally { cleanup() }
})
