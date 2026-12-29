import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCardEdit, buildCard, parseCard, parseProtectedKeywords, PersonaTextError, protectedBlocks, sameProtected,
} from '../lib/persona-text.mjs'

const fill = (text, n = 120) => text + '。' + '这是用来凑够正文长度的句子，写人话，不写说明书。'.repeat(Math.ceil(n / 24))

function card({ protectedText = '【绝对禁止】\n- 禁止 A\n- 禁止 B', extra = '【其他】\n这里还有一段正文。' } = {}) {
  return [
    '---',
    'name: 小墨团',
    'tags: [仿真, 真人感]',
    '---',
    '',
    '【性格】',
    fill('清冷，懒散，嘴硬心软。'),
    '',
    protectedText,
    '',
    extra,
    '',
  ].join('\n')
}

test('解析 frontmatter 与正文；保留卡头字段和名字/标签；没有 frontmatter 也能解析', () => {
  const raw = '\uFEFF---\r\nname: 小墨团\r\ntags: [仿真, 真人感, 甜美]\r\ncustom: keep-me\r\n---\r\n\r\n【性格】\r\n正文第一行。\r\n'
  const p = parseCard(raw)
  assert.equal(p.meta.name, '小墨团')
  assert.deepEqual(p.meta.tags, ['仿真', '真人感', '甜美'])
  assert.match(p.header, /custom: keep-me/)
  assert.equal(p.body.startsWith('【性格】'), true)
  assert.match(buildCard(p, p.body), /custom: keep-me/)
  assert.equal(parseCard('只有正文，没有卡头').header, '')
  assert.equal(parseCard('只有正文').body, '只有正文')
})

test('保护关键词支持逗号、中文逗号、换行，默认是绝对禁止，空串清空', () => {
  assert.deepEqual(parseProtectedKeywords(), ['绝对禁止'])
  assert.deepEqual(parseProtectedKeywords('绝对禁止, 结尾\n锁定，绝对禁止'), ['绝对禁止', '结尾', '锁定'])
  assert.deepEqual(parseProtectedKeywords(''), [])
  assert.deepEqual(parseProtectedKeywords(''), [])
})

test('找出标题包含关键词的整段，且不把普通正文算进去', () => {
  const raw = card()
  const b = protectedBlocks(parseCard(raw).body)
  assert.equal(b.length, 1)
  assert.match(b[0].text, /^【绝对禁止】/)
  assert.match(b[0].text, /- 禁止 B$/)
  assert.equal(protectedBlocks(parseCard(raw).body, []).length, 0)
  const two = parseCard(`${raw}\n【结尾锁】\n- 不能改\n`).body
  assert.equal(protectedBlocks(two, ['绝对禁止', '结尾锁']).length, 2)
  assert.equal(protectedBlocks(two, ['不存在']).length, 0)
})

test('patch：唯一替换成功；找不到、出现多次、改受保护段都被拒绝', () => {
  const raw = card()
  const ok = applyCardEdit(raw, { action: 'patch', oldText: '清冷，懒散，嘴硬心软。', newText: '清冷，懒散，嘴硬心软，别扭。' })
  assert.match(ok.afterBody, /嘴硬心软，别扭/)
  assert.equal(ok.repaired, false)
  assert.throws(() => applyCardEdit(raw, { action: 'patch', oldText: '不存在的话', newText: 'x' }), PersonaTextError)
  assert.throws(() => applyCardEdit(raw, { action: 'patch', oldText: '这是用来凑够', newText: 'x' }), /出现了 \d+ 次/)
  assert.throws(() => applyCardEdit(raw, { action: 'patch', oldText: '- 禁止 A', newText: '- 允许 A' }), /受保护/)
})

test('append：正常追加；新增受保护标题会被拒绝', () => {
  const raw = card()
  const ok = applyCardEdit(raw, { action: 'append', text: '【新段】\n新加的一段。' })
  assert.match(ok.afterBody, /【新段】\n新加的一段。$/)
  assert.throws(() => applyCardEdit(raw, { action: 'append', text: '【绝对禁止】\n- 新规矩' }), /受保护/)
})

test('replace：正常重写；漏掉受保护段会自动补回；改坏受保护段或带卡头会拒绝', () => {
  const raw = card()
  const natural = fill('我是小墨团。') + '\n\n【绝对禁止】\n- 禁止 A\n- 禁止 B\n'
  const ok = applyCardEdit(raw, { action: 'replace', body: natural })
  assert.equal(ok.repaired, false)
  assert.match(ok.afterBody, /【绝对禁止】/)

  const omitted = applyCardEdit(raw, { action: 'replace', body: fill('我是小墨团，重新写一遍。') })
  assert.equal(omitted.repaired, true)
  assert.match(omitted.afterBody, /【绝对禁止】\n- 禁止 A\n- 禁止 B/)

  assert.throws(
    () => applyCardEdit(raw, { action: 'replace', body: `${fill('新正文')}\n\n【绝对禁止】\n- 禁止 A\n- 允许 B` }),
    /受保护/,
  )
  assert.throws(() => applyCardEdit(raw, { action: 'replace', body: '---\nname: x\n---\n正文正文' }), /frontmatter/)
})

test('清空保护关键词后可以改写原本受保护的段落；无改动、空内容、过短、过长会被拒绝', () => {
  const raw = card()
  const noProtect = applyCardEdit(raw, { action: 'patch', oldText: '- 禁止 A', newText: '- 不禁止 A' }, { protectedKeywords: [] })
  assert.equal(protectedBlocks(noProtect.afterBody, []).length, 0)
  assert.throws(() => applyCardEdit(raw, { action: 'replace', body: parseCard(raw).body }), /没有发生实际变化/)
  assert.throws(() => applyCardEdit(raw, { action: 'replace', body: '' }), /需要 body/)
  assert.throws(() => applyCardEdit(raw, { action: 'replace', body: '太短' }, { minBodyChars: 80 }), /低于下限/)
  assert.throws(() => applyCardEdit(raw, { action: 'append', text: 'x'.repeat(40000) }), /超过上限/)
})

test('sameProtected 比较按顺序逐字', () => {
  assert.equal(sameProtected([{ text: 'a' }], [{ text: 'a' }]), true)
  assert.equal(sameProtected([{ text: 'a' }], [{ text: 'b' }]), false)
  assert.equal(sameProtected([{ text: 'a' }], [{ text: 'a' }, { text: 'b' }]), false)
})
