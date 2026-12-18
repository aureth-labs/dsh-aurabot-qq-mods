import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dimsOf, peekDims, ratioOf, resolveImage } from '../lib/source.mjs'

// 造一张 4×3 的最小 PNG（只写到 IHDR，够 dimsOf 用）
function png(w, h) {
  const b = Buffer.alloc(33)
  b.writeUInt32BE(0x89504e47, 0)
  b.write('PNG', 1, 'ascii')
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}

test('dimsOf 读 PNG 宽高', () => {
  assert.deepEqual(dimsOf(png(900, 1200)), [900, 1200])
})

test('dimsOf 认不出给 0', () => {
  assert.deepEqual(dimsOf(Buffer.from('nonsense')), [0, 0])
})

test('ratioOf 给最简比例', () => {
  assert.equal(ratioOf(3, 4), '3:4')
  assert.equal(ratioOf(16, 9), '16:9')
  assert.equal(ratioOf(0, 0), '')
})

test('ratioOf 大数字时按近似比例认', () => {
  const r = ratioOf(1664, 2432)
  assert.match(r, /2:3|3:4|约/)
})

test('resolveImage 认网址', () => {
  const r = resolveImage('https://example.com/a.png')
  assert.equal(r.ok, true)
  assert.equal(r.kind, 'url')
  assert.equal(r.url, 'https://example.com/a.png')
})

test('resolveImage 认 data URL', () => {
  const r = resolveImage('data:image/png;base64,AAAA')
  assert.equal(r.ok, true)
  assert.equal(r.kind, 'data')
})

test('resolveImage 读本地文件转 data URL，并带尺寸', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shot-copy-'))
  try {
    const f = join(dir, 'a.png')
    writeFileSync(f, png(3, 4))
    const r = resolveImage(f)
    assert.equal(r.ok, true)
    assert.equal(r.kind, 'file')
    assert.match(r.url, /^data:image\/png;base64,/)
    assert.equal(r.width, 3)
    assert.equal(r.height, 4)
    assert.equal(r.ratio, '3:4')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveImage 文件不存在时说人话', () => {
  const r = resolveImage('Z:\\nope\\x.png')
  assert.equal(r.ok, false)
  assert.match(r.message, /读不到|这不是个文件/)
})

test('resolveImage 不认识的扩展名挡掉', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shot-copy-'))
  try {
    const f = join(dir, 'a.txt')
    writeFileSync(f, 'hello')
    const r = resolveImage(f)
    assert.equal(r.ok, false)
    assert.match(r.message, /png|jpg/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveImage 空输入给用法', () => {
  const r = resolveImage('')
  assert.equal(r.ok, false)
  assert.match(r.message, /网址|路径/)
})

test('resolveImage 光秃秃的文件名不当路径', () => {
  const r = resolveImage('a.png')
  assert.equal(r.ok, false)
  assert.match(r.message, /网址|绝对路径/)
})

test('peekDims 读文件头', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shot-copy-'))
  try {
    const f = join(dir, 'a.png')
    writeFileSync(f, Buffer.concat([png(640, 480), Buffer.alloc(1024)]))
    assert.deepEqual(peekDims(f), [640, 480])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('peekDims 读不到给 0', () => {
  assert.deepEqual(peekDims('Z:\\nope.png'), [0, 0])
})
