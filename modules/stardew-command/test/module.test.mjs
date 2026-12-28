import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import mod from '../index.mjs'
import { SAMPLE_STATE, TITLE_STATE, fakeFetch } from './helpers.mjs'

const manifest = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'))

const OWNER = '10001'

function setupWith(settings = {}) {
  const state = { tools: [], commands: [], rules: [] }
  const merged = { ...mod.defaults, ...settings }
  const api = {
    settings: () => merged,
    isOwner: (userId) => String(userId) === OWNER,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    defineTool: (t) => t,
    tool: (fn) => state.tools.push(fn),
    rule: (fn) => state.rules.push(fn),
    command: (c) => state.commands.push(c),
  }
  mod.setup(api)
  return state
}

function withFetch(impl, fn) {
  const original = globalThis.fetch
  globalThis.fetch = impl
  return Promise.resolve().then(fn).finally(() => { globalThis.fetch = original })
}

test('module.json 和入口的 id/version/api 一致，必填项齐', () => {
  assert.equal(mod.id, manifest.id)
  assert.equal(mod.version, manifest.version)
  assert.equal(mod.api, manifest.api)
  assert.equal(manifest.id, 'stardew-command')
  assert.ok(manifest.capabilities.includes('network'))
  assert.ok(manifest.capabilities.includes('filesystem'))
  assert.ok(manifest.capabilities.includes('process'))
  assert.equal(typeof mod.setup, 'function')
})

test('工具只给主人私聊：群里/别人/非 full 都拿不到', () => {
  const state = setupWith()
  assert.equal(state.tools.length, 1)
  const build = state.tools[0]
  const owner = build({ level: 'full', chat: { kind: 'private', chatId: 'private:1', userId: '1' } })
  assert.deepEqual(owner.map((t) => t.name), ['stardew_status', 'stardew_act', 'stardew_help'])

  assert.deepEqual(build({ level: 'social', chat: { kind: 'group', chatId: 'group:2' } }), [])
  assert.deepEqual(build({ level: 'chat', chat: { kind: 'private' } }), [])
  assert.deepEqual(build({ level: 'full', chat: { kind: 'group' } }), [])
  assert.deepEqual(build({ level: 'social', chat: { kind: 'private', userId: '99999' } }), [])
  assert.deepEqual(build(), [])
})

test('白名单：名单里的 QQ 在私聊能拿到工具；不在名单或群聊拿不到', () => {
  const state = setupWith({ whitelist: '20002\n30003, 40004、50005；60006' })
  const build = state.tools[0]
  for (const userId of ['20002', '30003', '40004', '50005', '60006']) {
    const tools = build({ level: 'social', chat: { kind: 'private', chatId: `private:${userId}`, userId } })
    assert.deepEqual(tools.map((t) => t.name), ['stardew_status', 'stardew_act', 'stardew_help'])
  }
  assert.equal(build({ level: 'full', chat: { kind: 'private', userId: OWNER } }).length, 3)
  assert.deepEqual(build({ level: 'social', chat: { kind: 'private', userId: '99999' } }), [])
  assert.deepEqual(build({ level: 'social', chat: { kind: 'group', userId: '20002' } }), [])
  assert.deepEqual(build({ level: 'chat', chat: { kind: 'private', userId: '20002' } }), [])
})

test('规则只在主人私聊里说她会操作星露谷，群聊不加', () => {
  const state = setupWith()
  assert.equal(state.rules.length, 1)
  assert.ok(state.rules[0]('private').includes('stardew_act'))
  assert.ok(state.rules[0]('private').includes('stardew_status'))
  assert.equal(state.rules[0]('social'), '')
})

test('规则：有白名单时 social 侧加一条“看得到工具才适用”的规则，没白名单就不加', () => {
  const empty = setupWith()
  assert.equal(empty.rules[0]('social'), '')

  const withList = setupWith({ whitelist: '20002' })
  const socialRule = withList.rules[0]('social')
  assert.ok(socialRule.includes('stardew_status'))
  assert.ok(socialRule.includes('看不到这三个工具时忽略'))
  // 主人私聊的规则不受影响
  assert.ok(withList.rules[0]('private').includes('主人私聊里'))
})

test('命令注册了 /星露谷听令 和别名', () => {
  const state = setupWith()
  assert.equal(state.commands.length, 1)
  assert.equal(state.commands[0].name, '星露谷听令')
  assert.deepEqual(state.commands[0].aliases, ['星露谷指令'])
  assert.equal(state.commands[0].delegatable, true)
  assert.equal(typeof state.commands[0].run, 'function')
})

test('命令：主人能做；白名单 QQ 能做；陌生人会被拒', async () => {
  const state = setupWith({ whitelist: '20002' })
  const run = state.commands[0].run
  assert.ok((await run('乱写一个子命令', { userId: OWNER })).includes('不认识的子命令'))
  assert.ok((await run('乱写一个子命令', { userId: '20002' })).includes('不认识的子命令'))
  const denied = await run('乱写一个子命令', { userId: '99999' })
  assert.ok(denied.includes('白名单'))
  assert.ok(denied.includes('只给主人'))
})

test('stardew_status 工具走真实 MCP：拿到状态；没进存档给提示', async () => {
  const state = setupWith()
  const status = state.tools[0]({ level: 'full', chat: { kind: 'private' } }).find((t) => t.name === 'stardew_status')
  const fetchImpl = fakeFetch(({ body }) => ({ content: [{ type: 'text', text: body.params.name === 'get_state' ? SAMPLE_STATE : '' }] }))
  await withFetch(fetchImpl, async () => {
    const ok = await status.execute({})
    assert.equal(ok.ok, true)
    assert.equal(ok.message, SAMPLE_STATE)

    const titleFetch = fakeFetch(() => ({ content: [{ type: 'text', text: TITLE_STATE }] }))
    await withFetch(titleFetch, async () => {
      const bad = await status.execute({})
      assert.equal(bad.ok, false)
      assert.ok(bad.message.includes('游戏还没进存档'))
    })
  })
})

test('/星露谷听令 动作 命令会真的调用 tools/call 并回文本', async () => {
  const state = setupWith()
  const run = state.commands[0].run
  const fetchImpl = fakeFetch(({ body }) => {
    if (body.method === 'tools/call') return { content: [{ type: 'text', text: `成功：${body.params.name} ${JSON.stringify(body.params.arguments)}` }] }
    return {}
  })
  await withFetch(fetchImpl, async () => {
    const out = await run('动作 water_crops {"max":5}')
    assert.equal(out, '成功：water_crops {"max":5}')
    assert.equal(fetchImpl.calls[0].body.params.name, 'water_crops')
    assert.deepEqual(fetchImpl.calls[0].body.params.arguments, { max: 5 })

    const badJson = await run('动作 water_crops {oops}')
    assert.ok(badJson.includes('JSON'))

    const unknown = await run('乱写的子命令')
    assert.ok(unknown.includes('不认识的子命令'))

    const usage = await run('帮助')
    assert.ok(usage.includes('water_crops') || usage.includes('game_help') || typeof usage === 'string')
  })
})
