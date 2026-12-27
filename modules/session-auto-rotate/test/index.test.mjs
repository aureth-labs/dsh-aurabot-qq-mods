import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import mod from '../index.mjs'
import { inspectSessionUsage } from '../lib/session-inspect.mjs'

function writeMultiFrameSession(root, workspaceDir, sessionId, frameEventLists, tailBytes = 0) {
  const dir = join(root, workspaceDir, sessionId)
  mkdirSync(dir, { recursive: true })
  const chunks = frameEventLists.map((events) => {
    const raw = Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
    const compressed = zstdCompressSync(raw)
    return tailBytes > 0 ? Buffer.concat([compressed, Buffer.alloc(tailBytes, 0xaa)]) : compressed
  })
  const fp = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(fp, Buffer.concat(chunks))
  return fp
}

function createHarness({ sessionsRoot, autonomyConfigPath, dataDir, chats = {}, settings = {}, askImpl, turnRunningMap = {}, archivedSessionIds = [] }) {
  const commands = {}
  const sent = []
  const resetCalls = []
  const dshListeners = {}
  const disposers = []
  const savedSettings = {
    enabled: true,
    thresholdTokens: 450000,
    idleMinutes: 30,
    checkIntervalMinutes: 5,
    includeSystem: true,
    includeWorkroom: true,
    workroomSummary: true,
    notifyOwner: true,
    autonomyApiBase: 'http://127.0.0.1:9999',
    ...settings,
  }

  const api = {
    sessionsRoot,
    autonomyConfigPath,
    settings: () => savedSettings,
    config: () => ({ ownerQQ: '10001' }),
    dataDir: (name) => join(dataDir, name),
    log: { debug() {}, info() {}, warn() {}, error() {} },
    ask: askImpl || (async () => '这是浓缩后的交接摘要。'),
    send: async (chatId, text) => { sent.push({ chatId, text }) },
    later: () => () => {},
    every: () => () => {},
    onDispose: (fn) => disposers.push(fn),
    command: (cmd) => { commands[cmd.name] = cmd },
    core: {
      hub: {
        sessions: () => chats,
        turnRunning: (chatId) => Boolean(turnRunningMap[chatId]),
        resetChat: (chatId) => {
          resetCalls.push(chatId)
          return true
        },
      },
    },
    dsh: {
      get: (name) => (name === 'workspaceRegistry' ? { archivedSessionIds } : null),
      on: (event, fn) => {
        dshListeners[event] = fn
        return () => { delete dshListeners[event] }
      },
    },
  }

  const instance = mod.setup(api)
  return { api, instance, commands, sent, resetCalls, dshListeners, disposers }
}

test('multi-frame zstd parsing computes contextTokens, lastActivityAt, model, and isRunning', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sar-inspect-'))
  try {
    const now = Date.parse('2026-12-27T12:00:00Z')
    writeMultiFrameSession(
      tmp,
      'ws1',
      'sess-idle',
      [
        [
          { type: 'turn/start', time: now - 40 * 60_000, data: {} },
          { type: 'user/message', time: now - 40 * 60_000, data: { message: { content: 'hi', source: { kind: 'user' } } } },
        ],
        [
          {
            type: 'assistant/message',
            time: now - 39 * 60_000,
            data: {
              message: { content: [{ type: 'text', text: 'hello' }], source: { model: 'gpt-6.3-astra' } },
              usage: { inputTokens: 12000, cacheReadTokens: 450000, outputTokens: 200, totalTokens: 462200 },
            },
          },
          { type: 'turn/end', time: now - 38 * 60_000, data: {} },
        ],
      ],
      4,
    )

    writeMultiFrameSession(tmp, 'ws1', 'sess-running', [
      [
        { type: 'turn/start', time: now - 5 * 60_000, data: {} },
        {
          type: 'assistant/message',
          time: now - 4 * 60_000,
          data: { usage: { inputTokens: 500000, cacheReadTokens: 0, outputTokens: 10 } },
        },
      ],
    ])

    writeMultiFrameSession(tmp, 'ws1', 'sess-stale-running', [
      [
        { type: 'turn/start', time: now - 45 * 60_000, data: {} },
        {
          type: 'assistant/message',
          time: now - 44 * 60_000,
          data: { usage: { inputTokens: 460000, cacheReadTokens: 0, outputTokens: 10 } },
        },
      ],
    ])

    const idle = inspectSessionUsage('sess-idle', { sessionsRoot: tmp, now })
    assert.equal(idle.exists, true)
    assert.equal(idle.contextTokens, 462000)
    assert.equal(idle.inputTokens, 12000)
    assert.equal(idle.cacheReadTokens, 450000)
    assert.equal(idle.lastActivityAt, now - 38 * 60_000)
    assert.equal(idle.isRunning, false)
    assert.equal(idle.model, 'gpt-6.3-astra')

    const running = inspectSessionUsage('sess-running', { sessionsRoot: tmp, now })
    assert.equal(running.isRunning, true)

    const stale = inspectSessionUsage('sess-stale-running', { sessionsRoot: tmp, now })
    assert.equal(stale.isRunning, false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('threshold, idle, and running gates control resetChat accurately', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sar-gates-'))
  try {
    const now = Date.now()
    const make = (sid, tokens, agoMin, running = false) => {
      const t = now - agoMin * 60_000
      const evs = [
        { type: 'turn/start', time: t - 5000, data: {} },
        { type: 'assistant/message', time: t - 1000, data: { usage: { inputTokens: tokens, cacheReadTokens: 0, outputTokens: 10 } } },
      ]
      if (!running) evs.push({ type: 'turn/end', time: t, data: {} })
      writeMultiFrameSession(tmp, 'ws1', sid, [evs])
    }

    make('s-low', 400000, 60)
    make('s-hot', 460000, 10)
    make('s-busy-hub', 460000, 60)
    make('s-busy-log', 460000, 5, true)
    make('s-rotate', 470000, 45)
    make('s-sys-rotate', 480000, 45)

    const chats = {
      'private:1': { sessionId: 's-low', title: '低水位' },
      'private:2': { sessionId: 's-hot', title: '冷却未满' },
      'group:3': { sessionId: 's-busy-hub', title: 'Hub运行中' },
      'group:4': { sessionId: 's-busy-log', title: '日志运行中' },
      'group:5': { sessionId: 's-rotate', title: '该轮换群' },
      'system:job1': { sessionId: 's-sys-rotate', title: '系统大任务' },
    }

    const h = createHarness({
      sessionsRoot: tmp,
      autonomyConfigPath: join(tmp, 'missing.json'),
      dataDir: join(tmp, 'data'),
      chats,
      settings: { includeWorkroom: false },
      turnRunningMap: { 'group:3': true },
    })

    const res = await h.instance.scanAndRotate({ dryRun: false, manual: true, now })
    assert.deepEqual(h.resetCalls, ['group:5', 'system:job1'])
    assert.equal(res.rotated.length, 2)
    assert.equal(h.sent.length, 1)
    assert.match(h.sent[0].text, /该轮换群/)
    assert.match(h.sent[0].text, /系统大任务/)

    // includeSystem: false skips system:*
    const h2 = createHarness({
      sessionsRoot: tmp,
      autonomyConfigPath: join(tmp, 'missing.json'),
      dataDir: join(tmp, 'data2'),
      chats: { 'system:job1': chats['system:job1'] },
      settings: { includeWorkroom: false, includeSystem: false },
    })
    await h2.instance.scanAndRotate({ dryRun: false, manual: true, now })
    assert.deepEqual(h2.resetCalls, [])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('workroom rotation creates session, syncs model, writes handoff, and injects once on pre-step', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sar-workroom-'))
  const origFetch = globalThis.fetch
  try {
    const now = Date.now()
    const oldSid = 'session-old-room-11111111'
    const newSid = 'session-new-room-22222222'
    writeMultiFrameSession(tmp, 'ws1', oldSid, [
      [
        { type: 'turn/start', time: now - 50 * 60_000, data: {} },
        { type: 'user/message', time: now - 50 * 60_000, data: { message: { content: '召回线索应被忽略', source: { kind: 'plugin:dsh-autonomy:recall' } } } },
        { type: 'user/message', time: now - 50 * 60_000, data: { message: { content: '继续整理插画草稿', source: { kind: 'user' } } } },
        {
          type: 'assistant/message',
          time: now - 49 * 60_000,
          data: {
            message: { content: [{ type: 'text', text: '好，第一章已经核对完，接下来准备第二章。' }], source: { model: 'gpt-6.3-astra' } },
            usage: { inputTokens: 20000, cacheReadTokens: 460000, outputTokens: 100 },
          },
        },
        { type: 'turn/end', time: now - 48 * 60_000, data: {} },
      ],
    ])

    const fetchCalls = []
    globalThis.fetch = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null
      fetchCalls.push({ url: String(url), method: init.method || 'GET', body })
      if (String(url).endsWith('/api/dsh-autonomy/state')) {
        return new Response(JSON.stringify({ config: { wakeSession: oldSid, wakeTitle: '自主意识 · 小房间' } }), { status: 200 })
      }
      if (String(url).endsWith('/api/dsh-autonomy/action') && body?.type === 'create-wake-session') {
        return new Response(JSON.stringify({ config: { wakeSession: newSid, wakeTitle: '自主意识 · 小房间' } }), { status: 200 })
      }
      if (String(url).endsWith('/api/dsh-autonomy/action') && body?.type === 'configure') {
        return new Response(JSON.stringify({ config: { wakeSession: newSid } }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    let askCalls = 0
    const dataDir = join(tmp, 'data')
    const h = createHarness({
      sessionsRoot: tmp,
      autonomyConfigPath: join(tmp, 'missing.json'),
      dataDir,
      askImpl: async () => {
        askCalls++
        return '不应被调用'
      },
    })

    const res = await h.instance.scanAndRotate({ dryRun: false, manual: true, now })
    assert.equal(res.rotated.length, 1)
    assert.equal(res.rotated[0].newSessionId, newSid)
    assert.equal(res.rotated[0].hasSummary, true)
    assert.equal(askCalls, 0)
    assert.equal(fetchCalls.length, 3)
    assert.equal(fetchCalls[0].method, 'GET')
    assert.equal(fetchCalls[1].body.type, 'create-wake-session')
    assert.equal(fetchCalls[2].body.type, 'configure')

    const handoffFile = join(dataDir, 'workroom-handoff.json')
    const stored = JSON.parse(readFileSync(handoffFile, 'utf8'))
    assert.equal(stored.sessionId, newSid)
    assert.equal(stored.consumed, false)
    assert.match(stored.summary, /\[\d{2}-\d{2} \d{2}:\d{2}\] 主人：继续整理插画草稿/)
    assert.match(stored.summary, /助手：好，第一章已经核对完，接下来准备第二章。/)
    assert.doesNotMatch(stored.summary, /召回线索应被忽略/)

    const preStep = h.dshListeners['agent/pre-step']
    assert.equal(typeof preStep, 'function')

    // First turn injects once
    const first = await preStep(
      { agent: { session: { id: newSid } }, step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '在吗' }] }] }),
    )
    assert.equal(first.messages.length, 2)
    assert.equal(first.messages[1].source.kind, 'plugin:aurabot:workroom-handoff')
    assert.match(first.messages[1].content[0].text, /上一小房间收尾记录/)
    assert.match(first.messages[1].content[0].text, /继续整理插画草稿/)

    const storedAfter = JSON.parse(readFileSync(handoffFile, 'utf8'))
    assert.equal(storedAfter.consumed, true)

    // Second turn does not inject again
    const second = await preStep(
      { agent: { session: { id: newSid } }, step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '再来一句' }] }] }),
    )
    assert.equal(second.messages.length, 1)
  } finally {
    globalThis.fetch = origFetch
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('archived sessions in workspaceRegistry are skipped during scan and rotation', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sar-archived-'))
  try {
    const now = Date.now()
    const make = (sid, tokens, agoMin) => {
      const t = now - agoMin * 60_000
      writeMultiFrameSession(tmp, 'ws1', sid, [[
        { type: 'turn/start', time: t - 5000, data: {} },
        { type: 'assistant/message', time: t - 1000, data: { usage: { inputTokens: tokens, cacheReadTokens: 0, outputTokens: 10 } } },
        { type: 'turn/end', time: t, data: {} },
      ]])
    }
    make('s-archived', 500000, 120)
    make('s-active', 480000, 60)

    const h = createHarness({
      sessionsRoot: tmp,
      autonomyConfigPath: join(tmp, 'missing.json'),
      dataDir: join(tmp, 'data'),
      chats: {
        'system:old-pet': { sessionId: 's-archived', title: '已归档桌宠' },
        'group:100': { sessionId: 's-active', title: '活跃群' },
      },
      settings: { includeWorkroom: false },
      archivedSessionIds: ['s-archived'],
    })

    const preview = await h.commands['轮换'].run('')
    assert.doesNotMatch(preview, /已归档桌宠/)
    assert.match(preview, /活跃群/)

    const res = await h.instance.scanAndRotate({ dryRun: false, manual: true, now })
    assert.deepEqual(res.rows.map((r) => r.sessionId), ['s-active'])
    assert.deepEqual(h.resetCalls, ['group:100'])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
