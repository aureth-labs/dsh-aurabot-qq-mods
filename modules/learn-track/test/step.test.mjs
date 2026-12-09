// 直接跑：node modules/learn-track/test/step.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LEVELS, isDone, levelOf, nextStep, progressOf, smallEnough } from '../lib/step.mjs'
import { createStore } from '../lib/store.mjs'

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

test('四层是看、仿、自己来、说给人', () => {
  assert.deepEqual(LEVELS.map((l) => l.key), ['see', 'copy', 'solo', 'tell'])
  for (const l of LEVELS) assert.ok(l.label && l.ask)
})

test('还没开始就停在先看懂', () => {
  assert.equal(levelOf({ want: '把话说短' }).key, 'see')
  assert.equal(levelOf({ want: '把话说短', done: [] }).key, 'see')
})

test('过了一层往下走一层', () => {
  assert.equal(levelOf({ want: 'x', done: ['see'] }).key, 'copy')
  assert.equal(levelOf({ want: 'x', done: ['see', 'copy'] }).key, 'solo')
})

test('四层都走完就不再往下走', () => {
  const entry = { want: 'x', done: ['see', 'copy', 'solo', 'tell'] }
  assert.equal(levelOf(entry).key, 'tell')
  assert.equal(isDone(entry), true)
  assert.match(nextStep(entry), /走完了/)
})

test('没说想学什么就直说', () => {
  assert.match(nextStep({}), /想学什么/)
})

test('自己来那层会把上次卡的接上', () => {
  const entry = { want: '把话说短', done: ['see', 'copy'], stuck: ['写到第三句就没词'] }
  const step = nextStep(entry)
  assert.match(step, /凭自己弄一次/)
  assert.match(step, /写到第三句就没词/)
})

test('先看懂那层不带上次卡的', () => {
  const step = nextStep({ want: '把话说短', stuck: ['写到第三句就没词'] })
  assert.doesNotMatch(step, /写到第三句/)
})

test('进度说的是走了几层，不报分数', () => {
  assert.match(progressOf({ want: '把话说短' }), /还没开始/)
  assert.match(progressOf({ want: '把话说短', done: ['see'] }), /走过 1 层/)
  assert.match(progressOf({ want: '把话说短', done: ['see', 'copy', 'solo', 'tell'] }), /都走完了/)
  assert.doesNotMatch(progressOf({ want: '把话说短', done: ['see'] }), /\d+\s*分/)
})

test('小步得像一件事', () => {
  assert.equal(smallEnough('找三条别人怎么收尾'), true)
  assert.equal(smallEnough('学会'), false)
  assert.equal(smallEnough('把整个表达体系全部重来一遍并且每天练到会为止而且不许停'.repeat(2)), false)
})

test('存进去能读出来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'learntrack-'))
  try {
    const st = createStore(dir)
    const a = st.upsert({ want: '把话说短' })
    assert.equal(a.want, '把话说短')
    assert.deepEqual(a.done, [])
    assert.equal(st.load().length, 1)
    const b = st.upsert({ want: '把话说短', done: ['see'] })
    assert.equal(b.id, a.id)
    assert.deepEqual(st.load()[0].done, ['see'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('找一条：全等优先，其次包含', () => {
  const dir = mkdtempSync(join(tmpdir(), 'learntrack-'))
  try {
    const st = createStore(dir)
    st.upsert({ want: '把话说短' })
    st.upsert({ want: '把话说短一点' })
    assert.equal(st.find(st.load(), '把话说短').want, '把话说短')
    assert.equal(st.find(st.load(), '说短一点').want, '把话说短一点')
    assert.equal(st.find(st.load(), '没这条'), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('坏行跳过，不整份丢', () => {
  const dir = mkdtempSync(join(tmpdir(), 'learntrack-'))
  try {
    writeFileSync(join(dir, 'learn.jsonl'), '{"want":"好的那句"}\n这不是json\n{"nope":1}\n', 'utf8')
    const list = createStore(dir).load()
    assert.equal(list.length, 1)
    assert.equal(list[0].want, '好的那句')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

let bad = 0
for (const c of cases) {
  try {
    await c.run()
    console.log('ok   ' + c.name)
  } catch (error) {
    bad += 1
    console.log('FAIL ' + c.name + '\n     ' + (error && error.message))
  }
}
console.log(`\n${cases.length - bad}/${cases.length} passed`)
if (bad) process.exit(1)
