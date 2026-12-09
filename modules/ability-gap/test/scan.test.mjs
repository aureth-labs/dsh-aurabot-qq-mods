// 直接跑：node modules/ability-gap/test/scan.test.mjs
import assert from 'node:assert/strict'
import { DIMENSIONS, dimensionOf, hitsDimension } from '../lib/catalog.mjs'
import { answer, describeTable, moduleList, scan } from '../lib/scan.mjs'

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

function fakeApi(items) {
  return { core: { modules: { status: () => items } }, lazy: () => null }
}

test('八格都有说法', () => {
  assert.equal(DIMENSIONS.length, 8)
  for (const item of DIMENSIONS) {
    for (const key of ['key', 'label', 'hint', 'symptom', 'fix', 'words']) {
      assert.ok(item[key], `${item.key} 缺 ${key}`)
    }
  }
})

test('按 key 找得到', () => {
  assert.equal(dimensionOf('memory').label, '记忆')
  assert.equal(dimensionOf('没有这个'), null)
})

test('模块名带关键词算命中', () => {
  assert.equal(hitsDimension('memory-rewrite', dimensionOf('memory')), true)
  assert.equal(hitsDimension('voice-precheck', dimensionOf('perceive')), true)
  assert.equal(hitsDimension('随机名字', dimensionOf('memory')), false)
})

test('内核没给状态时老实说查不了', () => {
  const out = moduleList({ core: { modules: {} } })
  assert.equal(out.ok, false)
})

test('内核抛错也不炸', () => {
  const out = moduleList({ core: { modules: { status() { throw new Error('炸了') } } } })
  assert.equal(out.ok, false)
})

test('字符串数组也能认', () => {
  const out = moduleList(fakeApi(['memory-rewrite', 'digest']))
  assert.equal(out.ok, true)
  assert.equal(out.items.length, 2)
  assert.equal(out.items[0].id, 'memory-rewrite')
})

test('关掉的模块算没有', () => {
  const out = moduleList(fakeApi([{ id: 'memory', status: 'off' }, { id: 'digest', enabled: true }]))
  const ids = out.items.map((x) => x.id)
  assert.equal(ids.length, 2)
  assert.equal(out.items[0].enabled, false)
})

test('空着的格会被标出来', () => {
  const rows = scan(fakeApi([{ id: 'memory-rewrite' }, { id: 'digest' }]))
  assert.equal(rows.ok, true)
  const memory = rows.rows.find((r) => r.key === 'memory')
  const learn = rows.rows.find((r) => r.key === 'learn')
  const express = rows.rows.find((r) => r.key === 'express')
  assert.equal(memory.covered, true)
  assert.equal(learn.covered, true)
  assert.equal(express.covered, false)
})

test('回答里带症状和补法', () => {
  const out = answer(fakeApi([{ id: 'memory-rewrite' }]))
  assert.equal(out.ok, true)
  assert.ok(out.missing.length > 0)
  assert.ok(out.message.includes('空着'))
  assert.ok(out.message.includes('先补'))
})

test('一次最多说几格', () => {
  const out = answer(fakeApi([]), { maxTalk: 2 })
  assert.equal(out.head.length, 2)
  assert.ok(out.message.includes('剩下的还有'))
})

test('八格全满时说实话', () => {
  const all = DIMENSIONS.flatMap((d) => d.words.slice(0, 1).map((w) => ({ id: `${w}-x` })))
  const out = answer(fakeApi(all))
  assert.equal(out.missing.length, 0)
  assert.ok(out.message.includes('真正缺的不是格子'))
})

test('总表把有和空都写出来', () => {
  const out = describeTable(fakeApi([{ id: 'memory-rewrite' }]))
  assert.equal(out.ok, true)
  assert.ok(out.message.includes('有｜记忆'))
  assert.ok(out.message.includes('空｜'))
})

test('查不了的时候不乱编', () => {
  const out = answer({ core: {} })
  assert.equal(out.ok, false)
})

let failed = 0
for (const item of cases) {
  try {
    item.run()
    console.log('✓ ' + item.name)
  } catch (error) {
    failed += 1
    console.error('✗ ' + item.name + '\n  ' + error.message)
  }
}
console.log(`\n${cases.length - failed}/${cases.length} 通过`)
if (failed > 0) process.exitCode = 1
