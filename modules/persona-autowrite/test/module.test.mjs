import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import definition from '../index.mjs'

const FILL = '这一句只是为了把正文写得足够长，超过最少八十个字，避免校验时报太短。'.repeat(2)
const BASE = [
  '---',
  'name: 小墨团',
  'tags: [仿真, 真人感]',
  '---',
  '',
  '【性格】',
  '清冷，懒散。',
  '甲句一号。',
  FILL,
  '',
  '【绝对禁止】',
  '- 禁止 A',
  '- 禁止 B',
  '',
].join('\n')

function harness(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'persona-autowrite-module-'))
  const cardDir = join(root, 'card')
  const dataRoot = join(root, 'data')
  mkdirSync(cardDir, { recursive: true })
  mkdirSync(dataRoot, { recursive: true })
  const file = join(cardDir, 'character.md')
  writeFileSync(file, BASE, 'utf8')
  const settings = {
    ...definition.defaults,
    enabled: true,
    allowWrite: true,
    ownerPlugin: 'aurabot',
    personaFile: file,
    ...overrides,
  }
  const config = { dryRun: false }
  const commands = new Map()
  let toolFactory = null
  let ruleFn = null
  const api = {
    dataDir: (...parts) => {
      mkdirSync(dataRoot, { recursive: true })
      return join(dataRoot, ...parts)
    },
    settings: () => settings,
    config: () => config,
    log: { info() {}, warn() {}, debug() {} },
    defineTool: (def) => def,
    tool: (fn) => { toolFactory = fn },
    rule: (fn) => { ruleFn = fn },
    command: (cmd) => { commands.set(cmd.name, cmd) },
  }
  const exported = definition.setup(api)
  return { root, file, settings, config, commands, getToolFactory: () => toolFactory, getRule: () => ruleFn, exported, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('默认关闭；全部配置好并 /人格卡 确认后，才在主人私聊里出现工具和规则', async () => {
  const h = harness({ enabled: false })
  try {
    assert.equal(h.commands.has('人格卡'), true)
    assert.deepEqual(h.getToolFactory()({ chat: { kind: 'private' }, level: 'full' }), [])
    assert.equal(h.getRule()('private'), '')

    const confirmText = await h.commands.get('人格卡').run('确认', { userId: '10001' })
    assert.match(confirmText, /已确认绑定/)
    assert.match(confirmText, /工具开关还没开/)
    h.settings.enabled = true
    const tools = h.getToolFactory()({ chat: { kind: 'private', chatId: 'private:10001' }, level: 'full', sessionId: 's' })
    assert.equal(tools.length, 1)
    assert.equal(tools[0].name, 'persona_card_file')
    assert.match(h.getRule()('private'), /persona_card_file/)
    assert.match(h.getRule()('private'), /绝对禁止/)
    assert.equal(h.getRule()('social'), '')
    assert.equal(h.getRule()('private').includes(h.root), false, '规则里不应暴露本机绝对路径')

    assert.deepEqual(h.getToolFactory()({ chat: { kind: 'group' }, level: 'full' }), [])
    assert.deepEqual(h.getToolFactory()({ chat: { kind: 'private' }, level: 'social' }), [])

    const read = await tools[0].execute({ action: 'read' })
    assert.equal(read.ok, true)
    assert.match(read.message, /我是小墨团|小墨团|【绝对禁止】/)
    const edit = await tools[0].execute({ action: 'patch', oldText: '甲句一号。', newText: '甲句一号改。' })
    assert.equal(edit.ok, true)
    assert.match(readFileSync(h.file, 'utf8'), /甲句一号改。/)
    assert.equal(h.exported.status().backups, 1)
  } finally {
    h.cleanup()
  }
})

test('写入开关关着时只读：工具仍在，但写动作拒绝；规则说明只能读', async () => {
  const h = harness()
  try {
    h.settings.allowWrite = false
    await h.commands.get('人格卡').run('确认')
    const tools = h.getToolFactory()({ chat: { kind: 'private' }, level: 'full' })
    assert.equal(tools.length, 1)
    assert.match(h.getRule()('private'), /action=read/)
    assert.match(h.getRule()('private'), /写入开关现在关着|不能改/)
    const read = await tools[0].execute({ action: 'read' })
    assert.equal(read.ok, true)
    const write = await tools[0].execute({ action: 'patch', oldText: '甲句一号。', newText: '甲句一号改。' })
    assert.equal(write.ok, false)
    assert.match(write.message, /写入开关/)
    assert.match(readFileSync(h.file, 'utf8'), /甲句一号。/)
    h.settings.allowWrite = true
  } finally {
    h.cleanup()
  }
})

test('未确认时工具和规则都没有；改所属插件后确认失效；状态/撤销命令可用', async () => {
  const h = harness()
  try {
    assert.equal(h.getToolFactory()({ chat: { kind: 'private' }, level: 'full' }).length, 0)
    assert.equal(h.getRule()('private'), '')
    await h.commands.get('人格卡').run('确认')
    h.settings.ownerPlugin = 'another-plugin'
    assert.deepEqual(h.getToolFactory()({ chat: { kind: 'private' }, level: 'full' }), [])
    assert.equal(h.getRule()('private'), '')
    const status = await h.commands.get('人格卡').run('状态')
    assert.match(status, /路径已确认：否/)
    assert.match(status, /another-plugin/)
    const confirmAgain = await h.commands.get('人格卡').run('确认')
    assert.match(confirmAgain, /已确认绑定/)
    const tool = h.getToolFactory()({ chat: { kind: 'private' }, level: 'full' })[0]
    await tool.execute({ action: 'append', text: '【新段】\n加一句。' })
    const undo = await h.commands.get('人格卡').run('撤销')
    assert.match(undo, /已恢复最近一份备份/)
    assert.equal(readFileSync(h.file, 'utf8'), BASE)
  } finally {
    h.cleanup()
  }
})
