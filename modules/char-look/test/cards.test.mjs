import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureDir, findCard, loadCards, refExists, removeCard, saveCards, upsertCard } from '../lib/cards.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'char-look-'))

test('空目录读到空列表', () => {
  const d = tmp()
  try {
    assert.deepEqual(loadCards(d), [])
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('存了能读回来，字段都在', () => {
  const d = tmp()
  try {
    saveCards(d, [{ name: '林知秋', appearance: '深藏蓝长发', heads: 7.5 }])
    const list = loadCards(d)
    assert.equal(list.length, 1)
    assert.equal(list[0].name, '林知秋')
    assert.equal(list[0].heads, 7.5)
    assert.ok(list[0].ts > 0)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('文件坏了当空的，不炸', () => {
  const d = tmp()
  try {
    writeFileSync(join(d, 'cards.json'), '{ 坏 json', 'utf8')
    assert.deepEqual(loadCards(d), [])
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('upsert 新卡、再 upsert 同一个名字是覆盖不是追加', () => {
  const d = tmp()
  try {
    let list = upsertCard(d, [], { name: '林知秋', appearance: '深藏蓝长发' })
    assert.equal(list.length, 1)
    list = upsertCard(d, list, { name: '林知秋', appearance: '深藏蓝长发，宝石蓝眼睛' })
    assert.equal(list.length, 1)
    assert.match(list[0].appearance, /宝石蓝/u)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('没有名字不许存', () => {
  const d = tmp()
  try {
    assert.throws(() => upsertCard(d, [], { appearance: 'x' }), /名字/u)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('findCard 认名字也认别名', () => {
  const cards = [{ name: '林知秋', aliases: ['林', '大肥鱼'] }]
  assert.equal(findCard(cards, '林知秋').name, '林知秋')
  assert.equal(findCard(cards, '大肥鱼').name, '林知秋')
  assert.equal(findCard(cards, '不认识'), null)
})

test('删卡：删得到就返回 true，删不到 false', () => {
  const d = tmp()
  try {
    const list = upsertCard(d, [], { name: '林知秋' })
    const a = removeCard(d, list, '林知秋')
    assert.equal(a.removed, true)
    assert.equal(a.cards.length, 0)
    const b = removeCard(d, a.cards, '林知秋')
    assert.equal(b.removed, false)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('refExists：绝对路径存在的文件 true，不存在 false，空的或相对路径 null', () => {
  const d = tmp()
  try {
    const f = join(d, 'a.png')
    writeFileSync(f, 'x')
    assert.equal(refExists(f), true)
    assert.equal(refExists(join(d, 'nope.png')), false)
    assert.equal(refExists(''), null)
    assert.equal(refExists('a.png'), null)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
})

test('ensureDir 建好目录', () => {
  const d = join(tmp(), 'nest', 'deeper')
  try {
    ensureDir(d)
    assert.equal(existsSync(d), true)
  } finally {
    rmSync(d.split('nest')[0], { recursive: true, force: true })
  }
})
