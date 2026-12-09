// 直接跑：node modules/longtext-digest/test/digest.test.mjs
import assert from 'node:assert/strict'
import { splitParagraphs, scoreParagraph, pickTop } from '../lib/split.mjs'
import { classify, extractPoints, verdictOf, splitSentences } from '../lib/extract.mjs'
import { cleanLine, draftOf, promptOf, usable } from '../lib/keep.mjs'
import { digest } from '../lib/flow.mjs'

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

test('空行切段', () => {
  const out = splitParagraphs('第一段在这里。\n\n第二段也在这里。')
  assert.equal(out.length, 2)
})

test('没有空行按行切', () => {
  const out = splitParagraphs('第一行。\n第二行。')
  assert.equal(out.length, 2)
})

test('超长段落按句号再切', () => {
  const long = '这句话有十个字。'.repeat(30)
  const out = splitParagraphs(long, { maxLen: 40 })
  assert.ok(out.length > 3)
  for (const block of out) assert.ok(block.length <= 60, `没切开：${block.length}`)
})

test('带重点词的段分高', () => {
  const a = scoreParagraph('重点是先切段再挑句子。')
  const b = scoreParagraph('今天天气还行，随便说说。')
  assert.ok(a.score > b.score)
})

test('寒暄段扣分', () => {
  const r = scoreParagraph('嗯')
  assert.ok(r.score < 0)
})

test('广告段扣分', () => {
  const r = scoreParagraph('点链接下单有优惠，限时领取')
  assert.ok(r.score < 0)
})

test('挑出来的是分高的那几段', () => {
  const text = '嗯。\n\n今天天气还行。\n\n最关键的是：先切段再挑句子，别通篇复述。\n\n点链接下单有优惠。'
  const top = pickTop(text, 1)
  assert.equal(top.length, 1)
  assert.ok(top[0].paragraph.includes('最关键'))
})

test('句子切得开', () => {
  const out = splitSentences('先看有没有字。再看脸和动作！最后看接哪句话？')
  assert.equal(out.length, 3)
})

test('规则句算值得照着做', () => {
  const r = classify('先切段，再挑句子，不要通篇复述。')
  assert.equal(r.kind, 'rule')
  assert.equal(r.worth, 3)
})

test('带因果的算知识', () => {
  const r = classify('分层的用处是决定谁先被想起来。')
  assert.ok(r.kind === 'knowledge' || r.kind === 'rule')
  assert.ok(r.worth >= 2)
})

test('广告直接算废话', () => {
  const r = classify('点链接下单有优惠')
  assert.equal(r.worth, 0)
})

test('太短的算废话', () => {
  const r = classify('嗯')
  assert.equal(r.worth, 0)
})

test('抽句子会去重', () => {
  const points = extractPoints('先切段再挑句子，不要通篇复述。先切段再挑句子，不要通篇复述。这是另一句该记住的规则，第一遍就做对。')
  const texts = points.map((p) => p.sentence)
  assert.equal(new Set(texts).size, texts.length)
})

test('整篇全是废话时判定不用学', () => {
  const v = verdictOf('嗯嗯。\n\n好的好的。\n\n点链接下单有优惠。')
  assert.equal(v.worth, false)
})

test('整篇有规则时判定值得学', () => {
  const v = verdictOf('先说第一件事：长文要先切段，不要通篇复述。第二件事：挑出来的句子要先补上感受，再入库。')
  assert.equal(v.worth, true)
  assert.ok(v.why.includes('句'))
})

test('草稿五样齐全', () => {
  const draft = draftOf({ sentence: '先切段再挑句子。', kind: 'rule' }, { aboutName: '爸爸', when: '2026-12-09' })
  for (const key of ['人物', '事件', '感受', '想法', '时间']) {
    assert.ok(draft.includes(key), `缺 ${key}`)
  }
  assert.ok(draft.includes('2026-12-09'))
})

test('提示词带上要点和关于谁', () => {
  const p = promptOf({ sentence: '先切段再挑句子。' }, { aboutName: '爸爸' })
  assert.ok(p.includes('先切段再挑句子'))
  assert.ok(p.includes('爸爸'))
  assert.ok(p.includes('第一人称'))
})

test('清掉前缀引号换行', () => {
  assert.equal(cleanLine('改写后：「我当时就愣住了」\n多余的话'), '我当时就愣住了')
})

test('够不够格入库', () => {
  assert.equal(usable('我').ok, false)
  assert.equal(usable('那天他说的话').ok, false)
  assert.equal(usable('我听着心里一紧，怕自己又只会抄').ok, true)
})

test('digest 只挑不记，并给出判断', () => {
  const text = '嗯。\n\n这段讲的是记忆分层：最底下压的该是最不能动的，不是最要紧的。\n\n先切段，再挑句子，不要通篇复述。'
  const out = digest(text)
  assert.equal(out.ok, true)
  assert.ok(out.message.includes('值得学'))
  assert.ok(out.top.length >= 1)
  assert.ok(out.picked.length >= 1)
})

test('digest 空输入不炸', () => {
  const out = digest('   ')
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
