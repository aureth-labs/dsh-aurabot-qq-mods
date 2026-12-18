import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bookTitleOf,
  chunkText,
  clip,
  decodeText,
  mentionsTitle,
  normalizeText,
  pickBookByText,
  splitChapters,
  tokenize,
} from '../lib/text.mjs'

test('normalizeText：去 BOM、统一换行、压空行', () => {
  assert.equal(normalizeText('\ufeff第一行\r\n第二行\r\n\r\n\r\n第三行'), '第一行\n第二行\n\n第三行')
})

test('decodeText：UTF-8 原样，GB18030 也能认', () => {
  assert.equal(decodeText(Buffer.from('西西弗神话', 'utf8')), '西西弗神话')
  // 「你好」的 GBK 编码
  assert.equal(decodeText(Buffer.from([0xc4, 0xe3, 0xba, 0xc3])), '你好')
})

test('splitChapters：认章回标题，标题前的内容算前言', () => {
  const text = [
    '书名：测试之书',
    '',
    '第一章 起点',
    '他推开了门。',
    '',
    '第二章 终点',
    '门后面还是门。',
  ].join('\n')
  const chapters = splitChapters(text)
  assert.deepEqual(chapters.map((c) => c.title), ['前言', '第一章 起点', '第二章 终点'])
  assert.equal(chapters[1].start < chapters[2].start, true)
})

test('splitChapters：没有标题就一整章', () => {
  const chapters = splitChapters('只有一段话，没有任何章节标记。\n再一行。')
  assert.deepEqual(chapters.map((c) => c.title), ['正文'])
})

test('chunkText：按大小切块、覆盖全文、顺序递增', () => {
  const text = Array.from({ length: 40 }, (_, i) => `第${i}行，这一段有点长度，用来凑够字数的内容。`).join('\n')
  const chunks = chunkText(text, { size: 120 })
  assert.equal(chunks.length > 1, true)
  for (let i = 0; i < chunks.length; i++) {
    assert.equal(chunks[i].i, i)
    assert.equal(chunks[i].text.length <= 130, true, `第 ${i} 块太长：${chunks[i].text.length}`)
  }
  // 把各块的原文位置拼起来应该能回到原文本（只校验首尾对得上）
  assert.equal(text.slice(chunks[0].start, chunks[0].end).includes('第0行'), true)
  const last = chunks[chunks.length - 1]
  assert.equal(text.slice(last.start, last.end).includes('第39行'), true)
})

test('chunkText：超长单段硬切，不丢字', () => {
  const text = '啊'.repeat(500)
  const chunks = chunkText(text, { size: 200 })
  assert.equal(chunks.length, 3)
  assert.equal(chunks.map((c) => c.text).join('').length, 500)
})

test('tokenize：中文二元组、英文单词，虚词二元组丢掉', () => {
  const tokens = tokenize('西西弗神话与 Le Mythe')
  assert.equal(tokens.includes('西西'), true)
  assert.equal(tokens.includes('弗神'), true)
  assert.equal(tokens.includes('mythe'), true)
  assert.equal(tokenize('我们的这个时代').includes('我们'), false)
  assert.deepEqual(tokenize(''), [])
})

test('bookTitleOf：去扩展名和书名号，下划线变空格', () => {
  assert.equal(bookTitleOf('《西西弗神话》.txt'), '西西弗神话')
  assert.equal(bookTitleOf('C:\\books\\局外人_加缪.md'), '局外人 加缪')
  assert.equal(bookTitleOf(''), '未命名')
})

test('mentionsTitle / pickBookByText：书名号优先，单字不算命中', () => {
  const books = [{ title: '西西弗神话' }, { title: '局外人' }]
  assert.equal(mentionsTitle('在读西西弗神话', '西西弗神话'), true)
  assert.equal(mentionsTitle('随便聊聊', '书'), false)
  assert.equal(pickBookByText('我在看《局外人》', books), '局外人')
  assert.equal(pickBookByText('西西弗神话讲什么', books), '西西弗神话')
  assert.equal(pickBookByText('今天天气不错', books), '')
})

test('clip：短的不动，长的加省略号', () => {
  assert.equal(clip('abc', 10), 'abc')
  assert.equal(clip('abcdef', 4), 'abc…')
  assert.equal(clip('', 4), '')
})
