// 入口解析：填的地址问不通时要能落到内置备用入口上（2026-12-02 serveo 卡死子域名那次）
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { resolveEntryUrl, entryCandidates, resetEntryHint, KNOWN_SEEDS, isSeedUrl } from '../lib/entry.mjs'

// 每个用例都从「没记住任何入口」开始，避免用例之间互相影响
beforeEach(() => resetEntryHint())

function fakeFetch(routes) {
  const calls = []
  const fn = async (url) => {
    calls.push(url)
    const hit = routes.find((r) => url.startsWith(r.match))
    if (!hit) return { ok: false, status: 502, json: async () => ({}) }
    if (hit.throw) throw Object.assign(new Error('ECONNRESET'), { name: 'TypeError' })
    return { ok: true, status: 200, json: async () => hit.body }
  }
  fn.calls = calls
  return fn
}

const OLD = 'https://xiaoyu-world.serveousercontent.com'
const NEW = 'https://dafeiyu-world.serveousercontent.com'
const NGROK = 'https://epilogue-pregame-unscrew.ngrok-free.dev'

test('ws 地址原样返回，不去问入口', async () => {
  const fetchImpl = fakeFetch([])
  assert.equal(await resolveEntryUrl('wss://127.0.0.1:26048', { fetch: fetchImpl }), 'wss://127.0.0.1:26048')
  assert.equal(fetchImpl.calls.length, 0)
})

test('https 地址问得通就用它给的 ws', async () => {
  const fetchImpl = fakeFetch([{ match: NEW, body: { ok: true, ws: 'wss://dafeiyu-world.serveousercontent.com' } }])
  const ws = await resolveEntryUrl(NEW, { fetch: fetchImpl })
  assert.equal(ws, 'wss://dafeiyu-world.serveousercontent.com')
  assert.equal(fetchImpl.calls.length, 1)
  assert.equal(fetchImpl.calls[0], NEW + '/api/entry')
})

test('带 /api/entry 或末尾斜杠也认', async () => {
  const fetchImpl = fakeFetch([{ match: NEW, body: { ok: true, ws: 'wss://x' } }])
  assert.equal(await resolveEntryUrl(NEW + '/api/entry', { fetch: fetchImpl }), 'wss://x')
  assert.equal(await resolveEntryUrl(NEW + '/', { fetch: fakeFetch([{ match: NEW, body: { ok: true, ws: 'wss://y' } }]) }), 'wss://y')
})

test('填的旧地址 502 时落到内置备用入口', async () => {
  const logs = []
  const fetchImpl = fakeFetch([{ match: NEW, body: { ok: true, ws: 'wss://dafeiyu-world.serveousercontent.com' } }])
  const ws = await resolveEntryUrl(OLD, { fetch: fetchImpl, log: (m) => logs.push(m) })
  assert.equal(ws, 'wss://dafeiyu-world.serveousercontent.com')
  assert.deepEqual(fetchImpl.calls, [OLD + '/api/entry', NEW + '/api/entry'])
  assert.equal(logs.length, 1)
  assert.match(logs[0], /xiaoyu-world/)
})

test('填的地址超时/连不上也落到备用入口', async () => {
  const fetchImpl = fakeFetch([{ match: OLD, throw: true }, { match: NEW, body: { ok: true, ws: 'wss://ok' } }])
  assert.equal(await resolveEntryUrl(OLD, { fetch: fetchImpl }), 'wss://ok')
})

test('全都问不通时报错里带每个入口的原因', async () => {
  const fetchImpl = fakeFetch([])
  await assert.rejects(
    () => resolveEntryUrl(OLD, { fetch: fetchImpl }),
    (e) => {
      assert.match(e.message, /xiaoyu-world/)
      assert.match(e.message, /dafeiyu-world/)
      assert.match(e.message, /502/)
      return true
    },
  )
})

test('填了 https 但服务端回 ok:false 时继续试下一个', async () => {
  const fetchImpl = fakeFetch([
    { match: OLD, body: { ok: false, error: '世界还没拿到公网地址' } },
    { match: NEW, body: { ok: true, ws: 'wss://ok2' } },
  ])
  assert.equal(await resolveEntryUrl(OLD, { fetch: fetchImpl }), 'wss://ok2')
})

test('落到备用入口以后，下次重连直接先问它（省掉一次超时）', async () => {
  resetEntryHint()
  await resolveEntryUrl(OLD, { fetch: fakeFetch([{ match: NEW, body: { ok: true, ws: 'wss://ok' } }]) })
  const second = fakeFetch([{ match: NEW, body: { ok: true, ws: 'wss://ok' } }])
  await resolveEntryUrl(OLD, { fetch: second })
  assert.equal(second.calls.length, 1)
  assert.equal(second.calls[0], NEW + '/api/entry')
  resetEntryHint()
})

test('候选列表：不重复、已知入口在前、没填就只问内置的', () => {
  resetEntryHint()
  assert.deepEqual(entryCandidates(NEW), [NEW, OLD, NGROK])
  assert.deepEqual(entryCandidates(OLD), [OLD, NEW, NGROK])
  assert.deepEqual(entryCandidates(''), KNOWN_SEEDS)
  assert.deepEqual(entryCandidates('wss://a.b/c'), ['wss://a.b/c'])
  assert.equal(isSeedUrl(NEW), true)
  assert.equal(isSeedUrl('ws://1.2.3.4:26048'), false)
})

test('非法 scheme 报错，不去乱试', async () => {
  await assert.rejects(() => resolveEntryUrl('http:/bad'), /ws:\/\/ 、wss:\/\/ 或 https:\/\//)
  await assert.rejects(() => resolveEntryUrl(''), /还没填世界地址/)
})
