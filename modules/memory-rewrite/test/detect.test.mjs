// 直接跑：node modules/memory-rewrite/test/detect.test.mjs
import assert from 'node:assert/strict'
import { describeVerdict, pickCopies, scoreEntry, tone } from '../lib/detect.mjs'
import { acceptable, buildPrompt, cleanRewrite } from '../lib/rewrite.mjs'
import { inspect } from '../lib/sweep.mjs'

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

test('整段资料算照搬', () => {
  const r = scoreEntry({ text: '爸爸出差了' })
  assert.equal(r.verdict, 'copy')
})

test('第三人称转述算照搬', () => {
  const r = scoreEntry({ text: '用户表示希望把抖音视频分享到自己的抖音，而不是QQ' })
  assert.equal(r.verdict, 'copy')
  assert.ok(r.reasons.some((x) => x.includes('第三人称')))
})

test('有我有感觉算自己的话', () => {
  const r = scoreEntry({ text: '我心里一凉，端着那碗白米饭没敢抬眼' })
  assert.equal(r.verdict, 'own')
})

test('半抄半写落在中间', () => {
  const r = scoreEntry({ text: '他说以后就用这个声音，我就把它定下来了' })
  assert.equal(r.verdict, 'mixed')
})

test('照搬度落在 0 到 1 之间', () => {
  const list = ['', '嗯', '用户表示要求', '我抱着尾巴忍，一口都没吃，饿到中午有点晕']
  for (const text of list) {
    const r = scoreEntry({ text })
    assert.ok(r.copy >= 0 && r.copy <= 1, `越界：${text} → ${r.copy}`)
  }
})

test('空输入当成照搬但不炸', () => {
  const r = scoreEntry({})
  assert.equal(typeof r.copy, 'number')
  assert.ok(Number.isFinite(r.copy))
})

test('挑得出该改的那几条', () => {
  const entries = [
    { id: 'a', text: '爸爸出差了' },
    { id: 'b', text: '我心里一凉，端着那碗白米饭没敢抬眼' },
    { id: 'c', text: '用户表示要求记住这件事' },
  ]
  const picked = pickCopies(entries, { limit: 5 })
  const ids = picked.map((x) => x.entry.id)
  assert.ok(ids.includes('a'))
  assert.ok(ids.includes('c'))
  assert.ok(!ids.includes('b'))
})

test('没有 id 的条目不会被挑去改', () => {
  const picked = pickCopies([{ text: '爸爸出差了' }], { limit: 5 })
  assert.equal(picked.length, 0)
})

test('pick 会按 limit 截断', () => {
  const entries = Array.from({ length: 9 }, (_, i) => ({ id: String(i), text: '用户表示要求记住这件事' }))
  assert.equal(pickCopies(entries, { limit: 3 }).length, 3)
})

test('说得出一句判断', () => {
  const words = describeVerdict(scoreEntry({ text: '爸爸出差了' }))
  assert.ok(words.includes('照搬'))
  assert.ok(/\d+%/.test(words))
})

test('去标点后只剩字', () => {
  assert.equal(tone('好，吧！'), '好吧')
})

test('清掉模型加的前缀和引号', () => {
  assert.equal(cleanRewrite('改写后：「我心里一凉，那碗饭没敢动」'), '我心里一凉，那碗饭没敢动')
  assert.equal(cleanRewrite('「我心里一凉」\n多余的解释'), '我心里一凉')
})

test('太短太长都不要', () => {
  assert.equal(acceptable('我心里').ok, false)
  assert.equal(acceptable('我' + '很'.repeat(120)).ok, false)
  assert.equal(acceptable('我心里一凉，端着那碗饭没敢抬眼').ok, true)
})

test('没写到我就不算自己的话', () => {
  const r = acceptable('那天晚上楼下很安静，碗还摆在桌上')
  assert.equal(r.ok, false)
  assert.ok(r.why.includes('自己'))
})

test('提示词里带上关于谁和原条目', () => {
  const prompt = buildPrompt({ text: '爸爸出差了', aboutName: '爸爸' })
  assert.ok(prompt.includes('爸爸出差了'))
  assert.ok(prompt.includes('爸爸'))
  assert.ok(prompt.includes('第一人称'))
})

test('照一条文字给出结论', () => {
  const r = inspect('用户表示希望采用第二种声音')
  assert.equal(r.verdict, 'copy')
  assert.ok(r.message.length > 0)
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
