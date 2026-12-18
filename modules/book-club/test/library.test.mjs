import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Library, readBookFile } from '../lib/library.mjs'
import { createState } from '../lib/state.mjs'

function withShelf(files, run) {
  const dir = mkdtempSync(join(tmpdir(), 'book-club-'))
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return run(new Library({ dir, chunkSize: 120 }), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const XI = [
  '第一章 荒诞与自杀',
  '真正严肃的哲学问题只有一个，那就是自杀。判断生活是否值得经历。',
  '第二章 西西弗的神话',
  '诸神处罚西西弗把巨石推上山，石头又滚下来。他于是知道这徒劳的尽头也是他的快乐。',
].join('\n')

test('list：只认 txt/md，按书名排序', () => {
  withShelf({ '局外人.txt': '默尔索。', '西西弗神话.md': XI, 'readme.pdf': '不是书' }, (lib) => {
    const titles = lib.list().map((b) => b.title)
    assert.deepEqual(titles.sort(), ['局外人', '西西弗神话'].sort())
  })
})

test('resolve：精确、模糊、找不到都给得出来', () => {
  withShelf({ '西西弗神话.txt': XI }, (lib) => {
    assert.equal(lib.resolve('西西弗神话').ok, true)
    assert.equal(lib.resolve('《西西弗神话》').ok, true)
    assert.equal(lib.resolve('西西弗').ok, true)
    const miss = lib.resolve('不存在的书')
    assert.equal(miss.ok, false)
    assert.match(miss.error, /没有/)
  })
})

test('load + search：能按原文搜到那一块', () => {
  withShelf({ '西西弗神话.txt': XI }, (lib) => {
    const entry = lib.list()[0]
    const got = lib.load(entry)
    assert.equal(got.ok, true)
    assert.equal(got.book.title, '西西弗神话')
    assert.equal(got.book.chunks.length > 0, true)

    const res = lib.search('巨石 推上山')
    assert.equal(res.ok, true)
    assert.equal(res.hits[0].title, '西西弗神话')
    assert.match(res.hits[0].chunk.text, /巨石|推上山/)
  })
})

test('load：文件没改就用缓存，改了自动重建', async () => {
  withShelf({ '西西弗神话.txt': XI }, (lib, dir) => {
    const entry = lib.list()[0]
    const first = lib.load(entry)
    assert.equal(lib.cache.get(entry.file), first.book)
    // 换个文件内容（mtime 会变）
    writeFileSync(join(dir, '西西弗神话.txt'), '第三章 回到起点\n新写的一段话。')
    const entry2 = lib.list()[0]
    const second = lib.load(entry2)
    assert.equal(second.ok, true)
    assert.equal(second.book.chunks[0].text.includes('新写的一段话'), true)
  })
})

test('chunkAt / percentAt：越界夹到边界，不返回 undefined', () => {
  withShelf({ '西西弗神话.txt': XI }, (lib) => {
    const book = lib.load(lib.list()[0]).book
    assert.equal(lib.chunkAt(book, -5).index, 0)
    assert.equal(lib.chunkAt(book, 9999).index, book.chunks.length - 1)
    assert.equal(lib.percentAt(book, 0).index, 0)
    assert.equal(lib.percentAt(book, 100).index, book.chunks.length - 1)
  })
})

test('readBookFile：超过上限就拒绝，不返回半本书', () => {
  withShelf({ '大书.txt': '字'.repeat(5000) }, (_lib, dir) => {
    const got = readBookFile(join(dir, '大书.txt'), { maxBytes: 100 })
    assert.equal(got.ok, false)
    assert.match(got.error, /超过上限/)
  })
})

test('state：记进度、取最近、超量裁剪', () => {
  const dir = mkdtempSync(join(tmpdir(), 'book-club-state-'))
  try {
    const state = createState(join(dir, 'reading-state.json'), { maxBooks: 2 })
    state.setProgress({ title: '西西弗神话', chunk: 4, total: 10, note: '徒劳的快乐' })
    const got = state.get('西西弗神话')
    assert.equal(got.chunk, 4)
    assert.equal(got.note, '徒劳的快乐')
    assert.equal(state.lastBook().title, '西西弗神话')

    state.setProgress({ title: '局外人', chunk: 1, total: 3 })
    state.setProgress({ title: '鼠疫', chunk: 0, total: 3 })
    assert.equal(Object.keys(state.all()).length, 2, '最多留 2 本')
    assert.equal(state.get('西西弗神话'), null, '最老的那本被挤掉')
    assert.equal(state.recent(2).length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
