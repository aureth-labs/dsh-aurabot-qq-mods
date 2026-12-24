// 长篇小说阅读模块测试：临时目录、不联网。
// 跑法：AURABOT_PLUGIN_DIR=<插件目录> node --import ./scripts/plugin-env.mjs --test "modules/novel-reader/test/*.test.mjs"

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import mod, { DEFAULTS, normalize } from '../index.mjs'
import { listBooks, splitChapters, chaptersOf, readChapter, searchBook } from '../lib/novel.mjs'

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'novel-reader-'))
  // 文件夹书
  const d = join(root, '某本书')
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, '00_序章.txt'), '序章\n第一章正文内容 甲')
  writeFileSync(join(d, '01_第一幕.txt'), '第一幕\n第二段正文 乙')
  // 单文件书
  writeFileSync(join(root, '单本.txt'), '序章\n楔子的内容\n第一章\n第一章的内容 丙\n第二章 后来\n第二章内容 丁\n')
  return root
}

test('normalize：默认值、maxChars 夹在 2000~30000', () => {
  const n = normalize({})
  assert.equal(n.enabled, true)
  assert.equal(n.dir, DEFAULTS.dir)
  assert.equal(n.maxChars, 12000)
  assert.equal(normalize({ maxChars: 1 }).maxChars, 2000)
  assert.equal(normalize({ maxChars: 999999 }).maxChars, 30000)
})

test('listBooks：认得文件夹书和单文件书', () => {
  const root = makeRoot()
  const books = listBooks(root)
  const names = books.map((b) => b.name).sort()
  assert.deepEqual(names, ['单本', '某本书'].sort())
  const dirBook = books.find((b) => b.kind === 'dir')
  assert.equal(dirBook.chapters, 2)
})

test('splitChapters：按标题行切;没有标题就当全文', () => {
  const chs = splitChapters('序章\nabc\n第一章\nxyz\n第二章 名字\nuvw\n')
  assert.equal(chs.length, 3)
  assert.ok(chs[0].text.includes('abc'))
  assert.ok(chs[2].title.startsWith('第二章'))
  const none = splitChapters('就是一段普通的话')
  assert.equal(none.length, 1)
  assert.equal(none[0].title, '全文')
})

test('chaptersOf / readChapter：按章取正文、越界夹住', () => {
  const root = makeRoot()
  const chs = chaptersOf(root, '某本书')
  assert.equal(chs.length, 2)
  const ch = readChapter(root, '某本书', 2)
  assert.ok(ch.text.includes('乙'))
  assert.equal(ch.total, 2)
  assert.equal(readChapter(root, "单本", 99).index, 3)
})

test('searchBook：搜关键词带章号和上下文，最多 limit 条', () => {
  const root = makeRoot()
  const hits = searchBook(root, '单本', '丙')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].index, 2)
  assert.ok(hits[0].snippet.includes('丙'))
})

// ── fake api ────────────────────────────────────────────────

function fakeApi(initial = {}) {
  let store = { ...mod.defaults, ...initial }
  const data = mkdtempSync(join(tmpdir(), 'novel-data-'))
  const tools = [], cmds = [], rules = []
  const a = {
    id: 'novel-reader',
    settings: () => ({ ...store }),
    saveSettings: (p) => { store = { ...store, ...p } },
    tool: (fn) => tools.push(fn),
    defineTool: (t) => t,
    rule: (fn) => rules.push(fn),
    command: (c) => cmds.push(c),
    dataDir: () => data,
    __tools: tools, __cmds: cmds, __rules: rules,
  }
  return a
}

test('setup：工具只在主人私聊给；/书 能列书', () => {
  const root = makeRoot()
  const a = fakeApi({ dir: root })
  mod.setup(a)
  assert.equal(a.__tools[0]({ level: 'social' }).length, 0)
  assert.equal(a.__tools[0]({ level: 'full' }).length, 4)
  const out = a.__cmds[0].run()
  assert.ok(out.includes('某本书'))
  assert.ok(out.includes('单本'))
})

test('setup：novel_read 读下一章 → novel_summary 写摘要并推进度', async () => {
  const root = makeRoot()
  const a = fakeApi({ dir: root })
  mod.setup(a)
  const tools = a.__tools[0]({ level: 'full' })
  const read = tools.find((t) => t.name === 'novel_read')
  const sum = tools.find((t) => t.name === 'novel_summary')
  const r1 = await read.execute({ book: '某本书' })
  assert.ok(r1.ok)
  assert.ok(r1.message.includes('第 1/2 章'))
  const s1 = await sum.execute({ book: '某本书', chapter: 1, text: '第一幕讲了些啥' })
  assert.ok(s1.ok)
  const r2 = await read.execute({ book: '某本书' })
  assert.ok(r2.message.includes('第 2/2 章'))
})
