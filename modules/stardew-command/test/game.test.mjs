import test from 'node:test'
import assert from 'node:assert/strict'

import { createGame } from '../lib/game.mjs'
import { SAMPLE_STATE, TITLE_STATE, fakeFetch, simpleServer } from './helpers.mjs'

const SETTINGS = { port: 18080, gameDir: '', timeoutSeconds: 30, maxStateChars: 8000 }

function makeGame(fetchImpl, overrides = {}) {
  return createGame({
    getSettings: () => ({ ...SETTINGS, ...overrides }),
    fetchImpl,
  })
}

test('status：读到存档里的状态，原文返回', async () => {
  const fetchImpl = simpleServer()
  const r = await makeGame(fetchImpl).status()
  assert.equal(r.ok, true)
  assert.equal(r.message, SAMPLE_STATE)
  assert.equal(fetchImpl.calls.length, 1)
  assert.equal(fetchImpl.calls[0].body.params.name, 'get_state')
  assert.deepEqual(fetchImpl.calls[0].body.params.arguments, {})
})

test('status：传 section 会带给 get_state；超长会截断', async () => {
  const long = `${SAMPLE_STATE}\n${'x'.repeat(600)}`
  const fetchImpl = simpleServer({ state: long })
  const r = await makeGame(fetchImpl, { maxStateChars: 500 }).status('箱子')
  assert.equal(r.ok, true)
  assert.ok(r.message.length < long.length + 100)
  assert.ok(r.message.includes('已截断'))
  assert.deepEqual(fetchImpl.calls[0].body.params.arguments, { section: '箱子' })
})

test('status：标题画面给 ok=false 和提示', async () => {
  const r = await makeGame(simpleServer({ state: TITLE_STATE })).status()
  assert.equal(r.ok, false)
  assert.ok(r.message.includes('游戏还没进存档'))
})

test('status：连不上/超时返回能看懂的原因', async () => {
  const offline = await makeGame(async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }) }).status()
  assert.equal(offline.ok, false)
  assert.ok(offline.message.includes('连不上游戏'))

  const timeout = await makeGame(async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }) }).status()
  assert.equal(timeout.ok, false)
  assert.ok(timeout.message.includes('没等到游戏回话'))
})

test('act：把 action/args 原样发给 tools/call，成功就 ok', async () => {
  const fetchImpl = fakeFetch(() => ({ content: [{ type: 'text', text: '成功：给 25 株作物浇水（体力 198 → 169）' }] }))
  const r = await makeGame(fetchImpl).act('water_crops', { max: 5 })
  assert.equal(r.ok, true)
  assert.ok(r.message.includes('成功'))
  assert.equal(fetchImpl.calls[0].body.params.name, 'water_crops')
  assert.deepEqual(fetchImpl.calls[0].body.params.arguments, { max: 5 })
})

test('act：动作名/参数不合法就不发请求', async () => {
  const fetchImpl = simpleServer()
  const game = makeGame(fetchImpl)
  assert.equal((await game.act('water crops', {})).ok, false)
  assert.equal((await game.act('water_crops', [1])).ok, false)
  assert.equal(fetchImpl.calls.length, 0)
})

test('act：模组说“还在执行”要提醒别重复；模组忙要 ok=false', async () => {
  const running = await makeGame(fakeFetch(() => ({ content: [{ type: 'text', text: '已开始：还在执行 water_crops' }] }))).act('water_crops', {})
  assert.equal(running.ok, true)
  assert.ok(running.message.includes('别重复执行'))

  const busyText = '它做完后结果会出现在 get_state 最前面；可以用 get_state 看情况，过一会儿再试，或者 cancel_action 让它停下'
  const busy = await makeGame(fakeFetch(() => ({ content: [{ type: 'text', text: busyText }] }))).act('water_crops', {})
  assert.equal(busy.ok, false)
  assert.ok(busy.message.includes('没被接受'))
})

test('act：isError 变成 ok=false', async () => {
  const r = await makeGame(fakeFetch(() => ({ isError: true, content: [{ type: 'text', text: '失败：水壶空了' }] }))).act('water_crops', {})
  assert.equal(r.ok, false)
  assert.ok(r.message.includes('水壶空了'))
})

test('act：并发的两个动作会排成一前一后，不交叉', async () => {
  const started = []
  const pending = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    started.push(body.params.name)
    await new Promise((resolve) => pending.push(resolve))
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: `ok ${body.params.name}` }] } }) }
  }
  const game = makeGame(fetchImpl)
  const p1 = game.act('water_crops', {})
  const p2 = game.act('harvest_crops', {})
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual(started, ['water_crops'])
  pending[0]()
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual(started, ['water_crops', 'harvest_crops'])
  pending[1]()
  assert.equal((await p1).message, 'ok water_crops')
  assert.equal((await p2).message, 'ok harvest_crops')
})

test('help：列出动作和参数签名，可按关键词过滤', async () => {
  const game = makeGame(simpleServer())
  const all = await game.help()
  assert.equal(all.ok, true)
  assert.ok(all.message.includes('water_crops(max?)'))
  assert.ok(all.message.includes('get_state(full?, section?)'))
  assert.ok(all.message.includes('先看状态再行动'))

  const filtered = await game.help('水')
  assert.equal(filtered.ok, true)
  assert.ok(filtered.message.includes('water_crops'))
  assert.ok(!filtered.message.includes('get_state('))

  const none = await game.help('不存在的东西')
  assert.equal(none.ok, false)
})

test('cancel：调用 cancel_action', async () => {
  const fetchImpl = simpleServer({ action: '成功：已中止 water_crops（跑了 12 秒）' })
  const r = await makeGame(fetchImpl).cancel()
  assert.equal(r.ok, true)
  assert.ok(r.message.includes('已中止'))
  assert.equal(fetchImpl.calls[0].body.params.name, 'cancel_action')
})

test('brief：QQ 命令用的短摘要', async () => {
  const brief = await makeGame(simpleServer()).brief()
  assert.ok(brief.includes('连上了 127.0.0.1:18080'))
  assert.ok(brief.includes('时间：第1年秋3日'))
  assert.ok(!brief.includes('铜喷壶'))

  const title = await makeGame(simpleServer({ state: TITLE_STATE })).brief()
  assert.ok(title.includes('还没进存档'))
})

test('launch：没填游戏目录/目录不对时说清楚，不启动任何东西', async () => {
  const g1 = await makeGame(simpleServer()).launch()
  assert.ok(g1.includes('还没设置游戏目录'))

  const g2 = await makeGame(simpleServer(), { gameDir: 'C:\\definitely-not-a-game-dir-xyz' }).launch()
  assert.ok(g2.includes('没在游戏目录里找到 StardewModdingAPI.exe'))
})
