import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import mod from '../index.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const meta = JSON.parse(readFileSync(join(here, '..', 'module.json'), 'utf8'))
const pad = (n) => String(n).padStart(2, '0')
const stamp = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`

test('module.json 与入口导出一致', () => {
  for (const key of ['id', 'name', 'version', 'api', 'description', 'category', 'tags', 'platforms', 'author', 'license', 'capabilities', 'homepage']) {
    assert.deepEqual(mod[key], meta[key], key)
  }
  assert.equal(mod.id, 'image-send-doctor')
  assert.equal(mod.license, 'MIT')
  assert.deepEqual(mod.capabilities, ['filesystem', 'plugin-internals'])
})

test('setup：读日志出结论、命令、工具（只给主人）、路由、提醒、发送监听', async () => {
  const root = mkdtempSync(join(tmpdir(), 'isd-setup-'))
  const base = join(root, 'aurabot')
  const dataDir = join(base, 'modules-data', 'image-send-doctor')
  const logsDir = join(base, 'logs')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(logsDir, { recursive: true })

  const now = Date.now()
  const dayFile = `aurabot-${stamp(new Date(now)).slice(0, 10)}.log`
  const t = (msAgo) => stamp(new Date(now - msAgo))
  const logText = [
    `${t(5000)} [info] [imagegen] 本地画好了一张图（10KB，5s）：测试`,
    `${t(4000)} [debug] [imagegen] 生图已存盘：C:\\tmp\\x.png`,
    `${t(3000)} [warn] [chat] 发到 private:10001 失败，且无法入队（媒体消息不放进补发队列）： send_private_msg 失败：文件消息缺少参数`,
    `${t(2000)} [info] [onebot] QQ 网关：connected`,
  ].join('\n') + '\n'
  writeFileSync(join(logsDir, dayFile), logText, 'utf8')

  const settings = { enabled: true, windowMinutes: 30, logDays: 2, hintOnFailure: true }
  const regs = { on: {}, commands: [], routes: {}, every: [], later: [], contexts: [], rules: [] }
  let ownerTurn = true
  const api = {
    settings: () => settings,
    dataDir: () => dataDir,
    log: { info() {}, warn() {}, debug() {} },
    on: (name, fn) => {
      regs.on[name] = fn
    },
    every: (ms, fn, name) => regs.every.push({ ms, fn, name }),
    later: (ms, fn) => regs.later.push({ ms, fn }),
    command: (def) => regs.commands.push(def),
    defineTool: (def) => def,
    tool: (fn) => {
      regs.toolHandler = fn
    },
    route: (path, handler, opts) => {
      regs.routes[path] = { handler, opts }
    },
    context: (fn) => regs.contexts.push(fn),
    rule: (fn) => regs.rules.push(fn),
    onDispose: (fn) => {
      regs.dispose = fn
    },
    isOwner: (id) => String(id) === '10001',
    core: {
      onebot: { state: () => 'connected' },
      hub: { turnSendersAllOwner: () => ownerTurn },
      http: { query: (req) => (req && req.query) || {} },
    },
  }

  const ret = mod.setup(api)
  try {
    assert.equal(typeof ret.buildReport, 'function')
    assert.ok(regs.on.send)
    assert.ok(regs.on['onebot/state'])
    assert.equal(regs.commands[0].name, '图诊')
    assert.ok(regs.commands[0].aliases.includes('imagecheck'))
    assert.equal(regs.routes['/report'].opts.access, 'panel')
    assert.equal(regs.contexts.length, 1)

    const cmdText = await regs.commands[0].run('')
    assert.match(cmdText, /【生图发送医生】/)
    assert.match(cmdText, /结论：发送阶段失败/)

    const tool = regs.toolHandler({ chat: { kind: 'private', userId: '10001' }, sessionId: 's1' })
    assert.equal(tool.name, 'image_send_doctor')
    assert.ok(tool.properties && tool.properties.minutes)
    const toolOut = await tool.execute({})
    assert.equal(toolOut.ok, true)
    assert.match(toolOut.message, /发送阶段失败/)

    ownerTurn = false
    assert.deepEqual(regs.toolHandler({ chat: { kind: 'private', userId: '20002' }, sessionId: 's2' }), [])
    ownerTurn = true

    const reportRoute = await regs.routes['/report'].handler({ query: { minutes: '60' } })
    assert.equal(reportRoute.ok, true)
    assert.equal(reportRoute.report.minutes, 60)
    assert.equal(reportRoute.report.verdict.code, 'send-failed')
    assert.equal(reportRoute.dirs.logsDir, logsDir)

    // 主动提醒：同一条异常只提醒一次
    const ownerChat = { chat: { kind: 'private', userId: '10001' } }
    const hint1 = regs.contexts[0](ownerChat)
    assert.match(hint1, /【生图发送医生提醒】/)
    assert.equal(regs.contexts[0](ownerChat), '')
    assert.equal(regs.contexts[0]({ chat: { kind: 'private', userId: '20002' } }), '')

    // send 事件只记图片；state.json 落盘且不含 base64 原文
    const big = 'base64://' + 'A'.repeat(4000)
    regs.on.send([{ type: 'image', data: { file: big } }], { chatId: 'private:10001', note: '[生图] 测试' })
    regs.on.send([{ type: 'text', data: { text: 'hello' } }], { chatId: 'private:10001', note: '文字' })
    assert.equal(regs.later.length, 1)
    regs.later[0].fn()
    assert.ok(existsSync(join(dataDir, 'state.json')))
    const saved = readFileSync(join(dataDir, 'state.json'), 'utf8')
    assert.equal(saved.includes('AAAA'), false)
    assert.match(saved, /base64\(\d+KB\)/)
    const reportAfterSend = await regs.routes['/report'].handler({ query: {} })
    assert.equal(reportAfterSend.report.attempts.length, 1)
    assert.equal(reportAfterSend.report.attempts[0].source, 'imagegen')

    const cleared = await regs.routes['/clear'].handler({})
    assert.equal(cleared.ok, true)
    const reportCleared = await regs.routes['/report'].handler({ query: {} })
    assert.equal(reportCleared.report.attempts.length, 0)

    settings.enabled = false
    assert.match(await regs.commands[0].run(''), /关着呢/)
    assert.equal((await tool.execute({})).ok, false)
  } finally {
    if (regs.dispose) regs.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
