import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import mod from '../index.mjs'
import {
  DEFAULTS,
  composePersonaText,
  expandPath,
  hotReloadPersona,
  parsePersonaText,
  personaStatus,
  readPersonaFile,
  runPersonaCommand,
  toolRead,
  toolWrite,
  writePersonaFile,
} from '../lib/persona-file.mjs'

const OWNER = '10000001'

function makeEnv ({ settings = {}, config = { persona: { current: 'dafeiyu' } }, file = true, content } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'persona-file-'))
  const aurabot = join(root, 'plugins-data', 'aurabot')
  const dataDir = join(aurabot, 'modules-data', 'persona-file')
  const personasDir = join(aurabot, 'personas')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(personasDir, { recursive: true })
  const personaPath = join(personasDir, 'dafeiyu.md')
  const original = content ?? '---\nname: 大肥鱼\ntags: [温柔, 爱吃饭]\n---\n\n旧的人设正文。\n'
  if (file) writeFileSync(personaPath, original, 'utf8')
  const state = { ...DEFAULTS, ...settings }
  const listeners = new Map()
  const tools = []
  const commands = new Map()
  const rules = []
  const api = {
    settings: () => state,
    config: () => config,
    dataDir: () => dataDir,
    isOwner: (id) => String(id) === OWNER,
    log: { info () {}, warn () {}, error () {}, debug () {} },
    defineTool: (def) => def,
    tool: (factory) => { tools.push(factory) },
    command: (cmd) => { commands.set(cmd.name, cmd) },
    on: (name, fn) => {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
    },
    rule: (fn) => rules.push(fn),
  }
  return {
    root,
    dataDir,
    personaPath,
    original,
    state,
    api,
    listeners,
    tools,
    commands,
    rules,
    ctx: { settings: state, config, dataDir },
    callPersona: () => (listeners.get('persona') || []).map((fn) => fn('旧人格'))[0],
  }
}

test('解析 --- 文件头与正文，替换正文时保留文件头', () => {
  const raw = '---\nname: 大肥鱼\ntags: [温柔]\n---\n\n旧正文\n'
  const parsed = parsePersonaText(raw)
  assert.equal(parsed.hasHeader, true)
  assert.equal(parsed.header, '---\nname: 大肥鱼\ntags: [温柔]\n---\n\n')
  assert.equal(parsed.body, '旧正文')
  assert.equal(composePersonaText(raw, '新正文'), parsed.header + '新正文\n')
  assert.equal(composePersonaText('没有文件头\n', '新正文'), '新正文\n')
  assert.throws(() => composePersonaText(raw, '   '), /不能为空/)
})

test('展开 ~ 和 %VAR%', () => {
  assert.equal(expandPath('~'), process.env.USERPROFILE || process.env.HOME)
  assert.match(expandPath('~/.dsh/plugins-data/aurabot/personas/dafeiyu.md'), /personas[\\/]dafeiyu\.md$/)
  assert.equal(expandPath('%USERPROFILE%\\.dsh'), process.env.USERPROFILE ? `${process.env.USERPROFILE}\\.dsh` : '%USERPROFILE%\\.dsh')
})

test('留空路径自动定位当前人格文件，找不到当前人格时退回第一张人格卡', () => {
  const env = makeEnv({ config: { persona: { current: 'dafeiyu' } } })
  const got = readPersonaFile(env.ctx)
  assert.equal(got.ok, true)
  assert.equal(got.path, env.personaPath)
  assert.equal(got.source, 'auto')
  assert.equal(got.body, '旧的人设正文。')

  const fallback = readPersonaFile({ ...env.ctx, config: { persona: { current: 'not-exist' } } })
  assert.equal(fallback.ok, true)
  assert.equal(fallback.path, env.personaPath)
})

test('显式绝对路径优先；相对路径报错', () => {
  const env = makeEnv()
  const got = readPersonaFile({ ...env.ctx, settings: { ...env.state, file: env.personaPath } })
  assert.equal(got.ok, true)
  assert.equal(got.source, 'manual')

  const bad = readPersonaFile({ ...env.ctx, settings: { ...env.state, file: 'personas/dafeiyu.md' } })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /绝对路径/)
})

test('未允许写时拒绝写回，原文件不变', () => {
  const env = makeEnv({ settings: { allowWrite: false } })
  const got = writePersonaFile(env.ctx, '新正文')
  assert.equal(got.ok, false)
  assert.match(got.error, /允许修改/)
  assert.equal(readFileSync(env.personaPath, 'utf8'), env.original)
})

test('写正文保留 --- 文件头，并备份旧文件', () => {
  const env = makeEnv({ settings: { allowWrite: true, hotReload: true } })
  const got = writePersonaFile(env.ctx, '新的人设正文。')
  assert.equal(got.ok, true)
  assert.equal(got.mode, 'body')
  assert.equal(readFileSync(env.personaPath, 'utf8'), '---\nname: 大肥鱼\ntags: [温柔, 爱吃饭]\n---\n\n新的人设正文。\n')
  assert.equal(existsSync(got.backup), true)
  assert.equal(readFileSync(got.backup, 'utf8'), env.original)

  const backupsDir = join(env.dataDir, 'backups')
  const backups = readdirSync(backupsDir).filter((name) => name.endsWith('.bak'))
  assert.equal(backups.length, 1)
})

test('raw=true 整份替换；空内容拒绝', () => {
  const env = makeEnv({ settings: { allowWrite: true } })
  const rawText = '---\nname: 测试\ntags: [测试]\n---\n\n另一份完整文件\n'
  const got = writePersonaFile(env.ctx, rawText, { raw: true })
  assert.equal(got.ok, true)
  assert.equal(got.mode, 'raw')
  assert.equal(readFileSync(env.personaPath, 'utf8'), rawText)

  const empty = writePersonaFile(env.ctx, '   ')
  assert.equal(empty.ok, false)
})

test('热加载只返回正文；关闭后不改人格', () => {
  const env = makeEnv({ settings: { hotReload: true } })
  assert.equal(hotReloadPersona(env.ctx), '旧的人设正文。')
  assert.equal(hotReloadPersona({ ...env.ctx, settings: { ...env.state, hotReload: false } }), undefined)
  assert.equal(hotReloadPersona({ ...env.ctx, settings: { ...env.state, file: join(env.root, 'missing.md') } }), undefined)
})

test('状态返回路径、字数、写权限和热加载', () => {
  const env = makeEnv({ settings: { allowWrite: false, hotReload: true } })
  const st = personaStatus(env.ctx)
  assert.equal(st.ok, true)
  assert.equal(st.exists, true)
  assert.equal(st.canWrite, false)
  assert.equal(st.hotReload, true)
  assert.equal(st.chars, '旧的人设正文。'.length)
})

test('工具读返回可复制正文，工具写遵守写权限', () => {
  const env = makeEnv({ settings: { allowWrite: false } })
  const read = toolRead(env.api, {})
  assert.equal(read.ok, true)
  assert.match(read.message, /人设正文（可直接复制到人格面板）/)
  assert.match(read.message, /旧的人设正文。/)
  assert.equal(read.body, '旧的人设正文。')

  const write = toolWrite(env.api, { content: '新正文' })
  assert.equal(write.ok, false)
  assert.match(write.message, /允许修改/)
})

test('命令只允许主人私聊；群聊不返回人设内容', () => {
  const env = makeEnv({ settings: { allowWrite: true } })
  const group = runPersonaCommand(env.api, '', { chatId: 'group:123', userId: OWNER })
  assert.match(group, /只能在主人私聊/)
  assert.doesNotMatch(group, /旧的人设正文/)

  const other = runPersonaCommand(env.api, '', { chatId: 'private:999', userId: '999' })
  assert.match(other, /只有主人/)

  const ok = runPersonaCommand(env.api, '', { chatId: `private:${OWNER}`, userId: OWNER })
  assert.match(ok, /人设正文/)
  assert.match(ok, /旧的人设正文。/)

  const wrote = runPersonaCommand(env.api, '改 新的正文', { chatId: `private:${OWNER}`, userId: OWNER })
  assert.match(wrote, /已写入人设文件/)
  assert.equal(readFileSync(env.personaPath, 'utf8').endsWith('新的正文\n'), true)
})

test('入口只给主人私聊挂工具，并接上 persona 热加载与命令', () => {
  const env = makeEnv({ settings: { allowWrite: false, hotReload: true } })
  mod.setup(env.api)
  assert.equal(env.tools.length, 1)

  const owner = env.tools[0]({ chat: { kind: 'private', userId: OWNER }, level: 'full' })
  assert.deepEqual(owner.map((tool) => tool.name), ['persona_file_read', 'persona_file_write'])
  assert.deepEqual(env.tools[0]({ chat: { kind: 'private', userId: '999' }, level: 'full' }), [])
  assert.deepEqual(env.tools[0]({ chat: { kind: 'group', userId: OWNER }, level: 'social' }), [])
  assert.deepEqual(env.tools[0]({ chat: { kind: 'private', userId: OWNER }, level: 'social' }), [])

  assert.equal(env.callPersona(), '旧的人设正文。')
  assert.equal(env.rules[0]('private').includes('persona_file_read'), true)
  assert.equal(env.rules[0]('social'), '')
  const command = env.commands.get('人设文件')
  assert.equal(typeof command.run, 'function')
  assert.equal(command.sensitive, true)
  const reply = command.run('状态', { chatId: `private:${OWNER}`, userId: OWNER })
  assert.match(reply, /人设文件：/)
})
