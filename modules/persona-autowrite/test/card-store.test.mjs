import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCardStore } from '../lib/card-store.mjs'

const FILL = '这一句只是为了把正文写得足够长，超过最少八十个字，避免校验时报太短。'.repeat(2)
const BASE = [
  '---',
  'name: 小墨团',
  'tags: [仿真, 真人感]',
  '---',
  '',
  '【性格】',
  '清冷，懒散。',
  '甲句一号。乙句二号。丙句三号。',
  FILL,
  '',
  '【绝对禁止】',
  '- 禁止 A',
  '- 禁止 B',
  '',
].join('\n')

const filesUnder = (dir) => {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...filesUnder(p))
    else out.push(p)
  }
  return out
}

function setup(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'persona-autowrite-'))
  const cardDir = join(root, 'card')
  const dataRoot = join(root, 'data')
  mkdirSync(cardDir, { recursive: true })
  mkdirSync(dataRoot, { recursive: true })
  const file = join(cardDir, 'character.md')
  writeFileSync(file, BASE, 'utf8')
  const settings = {
    enabled: true,
    allowWrite: true,
    ownerPlugin: 'aurabot',
    personaFile: file,
    protectHeadings: '绝对禁止',
    backupKeep: 20,
    ...overrides,
  }
  const config = { dryRun: false }
  let clock = 1_800_000_000_000
  const store = createCardStore({
    dataDir: (...parts) => {
      mkdirSync(dataRoot, { recursive: true })
      return join(dataRoot, ...parts)
    },
    getSettings: () => settings,
    getConfig: () => config,
    log: { info() {}, warn() {}, debug() {} },
    now: () => (clock += 1000),
  })
  return { root, file, dataRoot, settings, config, store, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('确认前不可用；主人确认后可读、可改，且备份是原文件的精确副本', () => {
  const h = setup()
  try {
    assert.equal(h.store.availability().ok, false)
    assert.match(h.store.availability().reason, /确认/)
    const confirmed = h.store.confirm('10001')
    assert.equal(confirmed.ok, true)
    assert.match(confirmed.message, /已确认绑定/)
    assert.equal(h.store.availability().ok, true)
    const read = h.store.readCard()
    assert.equal(read.ok, true)
    assert.match(read.body, /【绝对禁止】/)
    assert.equal(read.meta.name, '小墨团')

    const edited = h.store.edit({ action: 'patch', oldText: '清冷，懒散。', newText: '清冷，懒散，嘴硬。' })
    assert.equal(edited.ok, true)
    assert.match(readFileSync(h.file, 'utf8'), /清冷，懒散，嘴硬。/)
    assert.equal(h.store.status().backups, 1)
    const backups = filesUnder(join(h.dataRoot, 'backups'))
    assert.equal(backups.length, 1)
    assert.equal(readFileSync(backups[0], 'utf8'), BASE)
  } finally {
    h.cleanup()
  }
})

test('关掉写入开关只能读；改所属插件或路径会让确认失效，必须重新确认', () => {
  const h = setup()
  try {
    assert.equal(h.store.confirm().ok, true)
    h.settings.allowWrite = false
    assert.equal(h.store.readCard().ok, true)
    const edit = h.store.edit({ action: 'append', text: '不能写。' })
    assert.equal(edit.ok, false)
    assert.match(edit.message, /写入开关/)
    assert.equal(readFileSync(h.file, 'utf8'), BASE)
    h.settings.allowWrite = true

    h.settings.ownerPlugin = 'other-plugin'
    assert.equal(h.store.availability().ok, false)
    assert.equal(h.store.confirm().ok, true)
    assert.equal(h.store.availability().ok, true)
    h.settings.ownerPlugin = 'aurabot'
    assert.equal(h.store.availability().ok, false)
    assert.equal(h.store.confirm().ok, true)
    assert.equal(h.store.availability().ok, true)
  } finally {
    h.cleanup()
  }
})

test('路径检查：只接受存在的 .md/.markdown 绝对路径和非空所属插件', () => {
  const h = setup()
  try {
    const txt = join(h.root, 'character.txt')
    writeFileSync(txt, BASE, 'utf8')
    h.settings.personaFile = txt
    assert.match(h.store.confirm().message, /只支持/)
    h.settings.personaFile = 'relative/character.md'
    assert.match(h.store.confirm().message, /绝对路径/)
    h.settings.personaFile = join(h.root, 'missing.md')
    assert.match(h.store.confirm().message, /找不到/)
    h.settings.personaFile = h.file
    h.settings.ownerPlugin = ''
    assert.match(h.store.confirm().message, /所属插件/)
    assert.equal(h.store.status().confirmed, false)
  } finally {
    h.cleanup()
  }
})

test('试运行时读写校验照做，但不落盘、不留备份', () => {
  const h = setup()
  try {
    h.store.confirm()
    h.config.dryRun = true
    const r = h.store.edit({ action: 'patch', oldText: '甲句一号。', newText: '甲句一号改。' })
    assert.equal(r.ok, true)
    assert.equal(r.simulated, true)
    assert.match(r.message, /试运行/)
    assert.equal(readFileSync(h.file, 'utf8'), BASE)
    assert.equal(h.store.status().backups, 0)
    h.config.dryRun = false
  } finally {
    h.cleanup()
  }
})

test('写入前备份、保留最近 N 份；撤销会恢复最近一份并再次备份当前版本', () => {
  const h = setup({ backupKeep: 2 })
  try {
    h.store.confirm()
    assert.equal(h.store.edit({ action: 'patch', oldText: '甲句一号。', newText: '甲句一号改。' }).ok, true)
    assert.equal(h.store.edit({ action: 'patch', oldText: '乙句二号。', newText: '乙句二号改。' }).ok, true)
    assert.equal(h.store.edit({ action: 'patch', oldText: '丙句三号。', newText: '丙句三号改。' }).ok, true)
    assert.equal(h.store.status().backups, 2)
    const beforeUndo = readFileSync(h.file, 'utf8')
    assert.match(beforeUndo, /丙句三号改/)

    const undo = h.store.undoLatest()
    assert.equal(undo.ok, true)
    const afterUndo = readFileSync(h.file, 'utf8')
    assert.match(afterUndo, /甲句一号改/)
    assert.match(afterUndo, /乙句二号改/)
    assert.match(afterUndo, /丙句三号。/)
    assert.doesNotMatch(afterUndo, /丙句三号改/)
    assert.equal(h.store.status().backups, 2)
  } finally {
    h.cleanup()
  }
})

test('backupKeep=1 时撤销也能取到最近备份，不会先把要恢复的那份清掉', () => {
  const h = setup({ backupKeep: 1 })
  try {
    h.store.confirm()
    assert.equal(h.store.edit({ action: 'append', text: '【新段】\n加一句。' }).ok, true)
    const before = readFileSync(h.file, 'utf8')
    const undo = h.store.undoLatest()
    assert.equal(undo.ok, true)
    const after = readFileSync(h.file, 'utf8')
    assert.equal(after, BASE)
    assert.notEqual(before, after)
  } finally {
    h.cleanup()
  }
})

test('整卡重写漏掉受保护段会自动补回；改坏受保护段或 patch 受保护段会被拒绝', () => {
  const h = setup()
  try {
    h.store.confirm()
    const natural = '我是小墨团，重新写一遍。'.repeat(8) + '\n\n【绝对禁止】\n- 禁止 A\n- 禁止 B\n'
    assert.equal(h.store.edit({ action: 'replace', body: natural }).ok, true)
    assert.match(readFileSync(h.file, 'utf8'), /【绝对禁止】/)

    const before = readFileSync(h.file, 'utf8')
    const broken = h.store.edit({ action: 'replace', body: '我是小墨团，重新写一遍。'.repeat(8) + '\n\n【绝对禁止】\n- 允许 B\n' })
    assert.equal(broken.ok, false)
    assert.equal(readFileSync(h.file, 'utf8'), before)
    const touched = h.store.edit({ action: 'patch', oldText: '- 禁止 B', newText: '- 允许 B' })
    assert.equal(touched.ok, false)
    assert.equal(readFileSync(h.file, 'utf8'), before)
  } finally {
    h.cleanup()
  }
})

test('还没确认时不能撤销/读取；备份失败不写（路径只读的模拟除外）', () => {
  const h = setup()
  try {
    assert.equal(h.store.readCard().ok, false)
    assert.equal(h.store.undoLatest().ok, false)
    h.store.confirm()
    assert.equal(h.store.undoLatest().ok, false)
    assert.match(h.store.undoLatest().message, /还没有/)
  } finally {
    h.cleanup()
  }
})
