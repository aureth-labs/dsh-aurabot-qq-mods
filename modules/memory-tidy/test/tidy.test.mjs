// 直接跑：node modules/memory-tidy/test/tidy.test.mjs
import assert from 'node:assert/strict'
import { describeMissing, judge, isThin, LABELS } from '../lib/dims.mjs'
import { plan, listEntries } from '../lib/plan.mjs'
import { cleanLine, improved, promptOf } from '../lib/fill.mjs'

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

test('只剩事件的条目算薄', () => {
  const r = judge({ text: '爸爸出差了' })
  assert.equal(r.complete, false)
  assert.ok(r.missing.includes('feeling'))
  assert.ok(r.missing.includes('time'))
  assert.ok(r.score < 0.6)
})

test('五样齐的条目算齐', () => {
  const r = judge({ text: '2026-12-08 晚上，爸爸说别熬了，我心里一软，我想着明天早起也得先睡', aboutName: '爸爸' })
  assert.equal(r.complete, true)
  assert.equal(r.score, 1)
})

test('有关于谁也算有人物', () => {
  const r = judge({ text: '那碗饭我吃得特别慢，心里踏实', aboutName: '爸爸' })
  assert.equal(r.has.people, true)
})

test('带年份算有时间', () => {
  const r = judge({ text: '2026年12月9日 我在改说话方式，心里发紧' })
  assert.equal(r.has.time, true)
})

test('说得出缺哪几样', () => {
  const r = judge({ text: '爸爸出差了' })
  const words = describeMissing(r.missing)
  assert.ok(words.includes('缺'))
  assert.ok(words.includes('感受'))
})

test('五样齐时那句话是齐了', () => {
  assert.equal(describeMissing([]), '五样齐了')
})

test('簿不簿按分数线判', () => {
  assert.equal(isThin({ text: '爸爸出差了' }), true)
  assert.equal(isThin({ text: '2026-12-08 晚上，爸爸说别熬了，我心里一软，我想着该早点睡', aboutName: '爸爸' }), false)
})

test('每样都有中文名', () => {
  for (const key of ['people', 'event', 'feeling', 'think', 'time']) {
    assert.ok(LABELS[key], `缺标签：${key}`)
  }
})

function fakeApi(items) {
  return { lazy: () => ({ list: async () => items }) }
}

test('记忆模块没在跑时明说', async () => {
  const out = await listEntries({ lazy: () => null })
  assert.equal(out.ok, false)
})

test('翻库出错不炸', async () => {
  const out = await listEntries({ lazy: () => ({ list: async () => { throw new Error('炸了') } }) })
  assert.equal(out.ok, false)
})

test('排队时最薄的排前面', async () => {
  const out = await plan(fakeApi([
    { id: 'a', text: '爸爸出差了' },
    { id: 'b', text: '2026-12-08 晚上，爸爸说别熬了，我心里一软，我想着该早点睡', aboutName: '爸爸' },
  ]), { limit: 5 })
  assert.equal(out.ok, true)
  assert.equal(out.thin.length, 1)
  assert.equal(out.thin[0].entry.id, 'a')
})

test('都站得住时说都站得住', async () => {
  const out = await plan(fakeApi([
    { id: 'a', text: '2026-12-08 晚上，爸爸说别熬了，我心里一软，我想着该早点睡', aboutName: '爸爸' },
  ]), { limit: 5 })
  assert.ok(out.message.includes('站得住'))
})

test('补完真比原来齐才算补好', () => {
  const ok = improved('爸爸出差了', '爸爸出差那天晚上，我心里空了一块，我想着等他回来再好好说两句')
  assert.equal(ok.ok, true)
})

test('补完没多出一样就不认', () => {
  const bad = improved('爸爸出差了', '爸爸出差那件事')
  assert.equal(bad.ok, false)
})

test('补太长不认', () => {
  const bad = improved('爸爸出差了', '我' + '心里'.repeat(80))
  assert.equal(bad.ok, false)
})

test('清掉前缀和引号', () => {
  assert.equal(cleanLine('补好后：「我心里一软」\n多余'), '我心里一软')
})

test('提示词写明缺哪几样、不许编', () => {
  const p = promptOf({ text: '爸爸出差了' }, ['feeling', 'time'])
  assert.ok(p.includes('感受'))
  assert.ok(p.includes('时间'))
  assert.ok(p.includes('不许'))
})

let failed = 0
for (const item of cases) {
  try {
    await item.run()
    console.log('✓ ' + item.name)
  } catch (error) {
    failed += 1
    console.error('✗ ' + item.name + '\n  ' + error.message)
  }
}
console.log(`\n${cases.length - failed}/${cases.length} 通过`)
if (failed > 0) process.exitCode = 1
