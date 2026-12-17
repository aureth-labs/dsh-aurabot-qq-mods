// 直接跑：node modules/voice-precheck/test/compare.test.mjs
import assert from 'node:assert/strict'
import { describe, judge, keyBits, missingBits, normalize, similarity, toHalfWidth } from '../lib/compare.mjs'

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

test('全角转半角', () => {
  assert.equal(toHalfWidth('ＡＢＣ１２３'), 'ABC123')
})

test('去标点和语气词', () => {
  assert.equal(normalize('嗯，那就这样啦！'), '那就这样')
  assert.equal(normalize('嗯……'), '')
})

test('一模一样就是 1', () => {
  assert.equal(similarity('明天早上八点见', '明天早上八点见'), 1)
})

test('差一点还是很像', () => {
  const score = similarity('明天早上八点见', '明天早上八点钟见')
  assert.ok(score > 0.6, `实际 ${score}`)
})

test('完全两回事就很低', () => {
  const score = similarity('明天早上八点见', '那把伞放门口了')
  assert.ok(score < 0.2, `实际 ${score}`)
})

test('关键信息能挑出来', () => {
  const bits = keyBits('八点在「南门」等，带上 iPhone 和 3 号文件')
  assert.ok(bits.includes('3'))
  assert.ok(bits.includes('iphone'))
  assert.ok(bits.includes('南门'))
})

test('丢了数字要报出来', () => {
  assert.deepEqual(missingBits('三点在 302 开会', '三点在 302 开会'), [])
  const lost = missingBits('三点在 302 开会', '三点开会')
  assert.ok(lost.includes('302'), '房间号没听出来，应该报')
})

test('引号里的地名也要报', () => {
  const lost = missingBits('八点在「南门」等', '在门口等')
  assert.ok(lost.includes('南门'), '地名没听出来，应该报')
})

test('对得上就判能发', () => {
  const result = judge('今天下午三点开会', '今天下午三点开会')
  assert.equal(result.verdict, 'pass')
})

test('丢关键信息就判别发', () => {
  const result = judge('三点在 302 开会', '三点开会')
  assert.equal(result.verdict, 'fail')
  assert.ok(result.reasons.some((r) => r.includes('302')))
})

test('一个字没转出来判别发', () => {
  const result = judge('随便说点什么', '')
  assert.equal(result.verdict, 'fail')
})

test('没给原话只提醒', () => {
  const result = judge('', '今天天气不错')
  assert.equal(result.verdict, 'warn')
})

test('结论那句话是人话', () => {
  const pass = describe(judge('好的', '好的'))
  assert.ok(pass.startsWith('能发'))
  const fail = describe(judge('三点见', ''))
  assert.ok(fail.startsWith('先别发'))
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
