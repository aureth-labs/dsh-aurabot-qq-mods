import test from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, makeSnippet, search } from '../lib/search.mjs'
import { chunkText } from '../lib/text.mjs'

const BOOK = [
  '第一章 荒诞与自杀',
  '真正严肃的哲学问题只有一个，那就是自杀。判断生活是否值得经历，这本身就是在回答哲学的根本问题。',
  '第二章 荒诞的墙',
  '推石头上山，石头又滚下来，西西弗于是知道这徒劳的尽头也是他的快乐。',
  '第三章 荒诞的创作',
  '创作就是活得两次，或者三次。艺术家把他的反抗写进了作品里。',
].join('\n')

const chunks = chunkText(BOOK, { size: 80 })

test('buildIndex：块数、平均长度、倒排都能建起来', () => {
  const index = buildIndex(chunks)
  assert.equal(index.n, chunks.length)
  assert.equal(index.avgdl > 0, true)
  assert.equal(index.postings.has('西西'), true)
})

test('search：命中主题词的那一段排第一', () => {
  const index = buildIndex(chunks)
  const hits = search(index, '西西弗 推石头', { limit: 3 })
  assert.equal(hits.length > 0, true)
  assert.equal(chunks[hits[0].at].text.includes('推石头上山'), true)
})

test('search：搜不到就是空数组', () => {
  const index = buildIndex(chunks)
  assert.deepEqual(search(index, '量子色动力学'), [])
})

test('search：空查询、空索引都不炸', () => {
  assert.deepEqual(search(buildIndex([]), '西西弗'), [])
  assert.deepEqual(search(buildIndex(chunks), '   '), [])
})

test('search：limit 和 minScore 生效', () => {
  const index = buildIndex(chunks)
  assert.equal(search(index, '西西弗 荒诞 创作', { limit: 1 }).length, 1)
  const all = search(index, '西西弗')
  assert.equal(all.length > 0, true)
  assert.equal(search(index, '西西弗', { minScore: 999 }).length, 0)
})

test('makeSnippet：短文本原样，长文本在命中词附近开窗', () => {
  const short = '推石头上山，石头又滚下来。'
  assert.equal(makeSnippet(short, '推石头'), short)

  const long = `${'前面是无关的铺垫。'.repeat(30)}西西弗推石头上山，石头滚落。${'后面还有很长的收尾。'.repeat(30)}`
  const snippet = makeSnippet(long, '西西弗', { width: 120 })
  assert.equal(snippet.includes('西西弗'), true)
  assert.equal(snippet.length <= 124, true)
  assert.equal(snippet.startsWith('…'), true)
})
