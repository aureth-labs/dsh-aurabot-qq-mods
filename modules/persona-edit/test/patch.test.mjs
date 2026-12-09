// 人格自修改的纯逻辑单测：解析、拼装、切段、应用补丁、校验、矛盾检测、备份名。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  applyPatches,
  backupName,
  buildPersonaFile,
  dayKey,
  findContradictions,
  parsePersonaFile,
  renderOverlay,
  splitSections,
  validatePatch,
} from '../lib/patch.mjs'

// ---------- 解析 ----------

const SAMPLE = `---
name: 大肥鱼一号
tags: [仿真, 真人感]
---

你是大肥鱼，一个真实存在的人。

【你的样子】
蓝头发，鱼尾巴。

【说话方式】
短句，口语。`

test('parsePersonaFile：拆出 frontmatter 和正文', () => {
  const r = parsePersonaFile(SAMPLE)
  assert.equal(r.meta.name, '大肥鱼一号')
  assert.deepEqual(r.meta.tags, ['仿真', '真人感'])
  assert.ok(r.body.startsWith('你是大肥鱼'))
  assert.ok(!r.body.includes('---'))
})

test('parsePersonaFile：没有 frontmatter 时整段当正文', () => {
  const r = parsePersonaFile('就是一段话')
  assert.equal(r.meta.name, '')
  assert.deepEqual(r.meta.tags, [])
  assert.equal(r.body, '就是一段话')
})

test('parsePersonaFile：空输入不炸', () => {
  assert.equal(parsePersonaFile('').body, '')
  assert.equal(parsePersonaFile(null).body, '')
})

test('parsePersonaFile：去掉 BOM', () => {
  const r = parsePersonaFile('\uFEFF' + SAMPLE)
  assert.equal(r.meta.name, '大肥鱼一号')
})

test('buildPersonaFile：拼回去能再解析', () => {
  const r = parsePersonaFile(SAMPLE)
  const back = buildPersonaFile(r.meta, r.body)
  const again = parsePersonaFile(back)
  assert.equal(again.meta.name, '大肥鱼一号')
  assert.deepEqual(again.meta.tags, ['仿真', '真人感'])
  assert.equal(again.body, r.body)
})

test('buildPersonaFile：name 里的换行被清掉', () => {
  const f = buildPersonaFile({ name: 'a\nb', tags: [] }, 'body')
  assert.ok(!f.includes('a\nb'))
})

// ---------- 切段 ----------

test('splitSections：按【】切', () => {
  const s = splitSections('前言\n【A】\n内容A\n【B】\n内容B')
  assert.equal(s.length, 3)
  assert.equal(s[0].title, '')
  assert.equal(s[1].title, 'A')
  assert.equal(s[2].title, 'B')
})

test('splitSections：没有【】时返回一段', () => {
  const s = splitSections('就是普通文字')
  assert.equal(s.length, 1)
  assert.equal(s[0].title, '')
})

test('splitSections：空输入', () => {
  assert.deepEqual(splitSections(''), [{ title: '', text: '' }])
})

// ---------- 应用补丁 ----------

test('applyPatches：append 加到末尾', () => {
  const r = applyPatches('原始正文', [{ id: 'p1', kind: 'append', text: '加一句' }])
  assert.ok(r.body.includes('原始正文'))
  assert.ok(r.body.includes('加一句'))
  assert.equal(r.applied.length, 1)
})

test('applyPatches：section 追加到已有段', () => {
  const r = applyPatches(SAMPLE, [{ id: 'p1', kind: 'section', section: '说话方式', text: '不用感叹号' }])
  const sections = splitSections(r.body)
  const hit = sections.find((s) => s.title === '说话方式')
  assert.ok(hit.text.includes('不用感叹号'))
  assert.ok(hit.text.includes('短句'))
})

test('applyPatches：section 段不存在就新建', () => {
  const r = applyPatches(SAMPLE, [{ id: 'p1', kind: 'section', section: '新段', text: '新内容' }])
  assert.ok(r.body.includes('【新段】'))
  assert.ok(r.body.includes('新内容'))
})

test('applyPatches：replace 整段替换', () => {
  const r = applyPatches(SAMPLE, [{ id: 'p1', kind: 'replace', section: '说话方式', text: '改用长句' }])
  const sections = splitSections(r.body)
  const hit = sections.find((s) => s.title === '说话方式')
  assert.ok(hit.text.includes('改用长句'))
  assert.ok(!hit.text.includes('短句'))
})

test('applyPatches：多条补丁依次生效', () => {
  const r = applyPatches('正文', [
    { id: 'a', kind: 'append', text: '第一句' },
    { id: 'b', kind: 'append', text: '第二句' },
  ])
  assert.ok(r.body.includes('第一句'))
  assert.ok(r.body.includes('第二句'))
  assert.equal(r.applied.length, 2)
})

test('applyPatches：坏补丁进 skipped 不炸', () => {
  const r = applyPatches('正文', [
    { kind: 'append', text: '没id' },
    { id: 'ok', kind: 'append', text: '' },
    { id: 'x', kind: 'unknown', text: 'y' },
    { id: 'good', kind: 'append', text: '好的' },
  ])
  assert.equal(r.applied.length, 1)
  assert.equal(r.skipped.length, 3)
  assert.ok(r.body.includes('好的'))
})

test('applyPatches：空补丁列表返回原样', () => {
  const r = applyPatches('正文', [])
  assert.equal(r.body, '正文')
})

test('applyPatches：null 不炸', () => {
  assert.equal(applyPatches('正文', null).body, '正文')
})

// ---------- 校验 ----------

test('validatePatch：正常补丁通过', () => {
  assert.equal(validatePatch({ id: 'ok-1', kind: 'append', text: '内容' }).ok, true)
})

test('validatePatch：id 非法被拒', () => {
  assert.equal(validatePatch({ id: 'ABC', text: 'x' }).ok, false)
  assert.equal(validatePatch({ id: '-abc', text: 'x' }).ok, false)
  assert.equal(validatePatch({ id: '中文', text: 'x' }).ok, false)
})

test('validatePatch：缺 id 被拒', () => {
  assert.equal(validatePatch({ text: 'x' }).ok, false)
})

test('validatePatch：空内容被拒', () => {
  assert.equal(validatePatch({ id: 'a', text: '  ' }).ok, false)
})

test('validatePatch：超长被拒', () => {
  assert.equal(validatePatch({ id: 'a', text: 'x'.repeat(2001) }).ok, false)
})

test('validatePatch：kind 非法被拒', () => {
  assert.equal(validatePatch({ id: 'a', kind: 'weird', text: 'x' }).ok, false)
})

test('validatePatch：section/replace 必须给 section', () => {
  assert.equal(validatePatch({ id: 'a', kind: 'section', text: 'x' }).ok, false)
  assert.equal(validatePatch({ id: 'a', kind: 'replace', text: 'x' }).ok, false)
  assert.equal(validatePatch({ id: 'a', kind: 'section', section: '段', text: 'x' }).ok, true)
})

test('validatePatch：null 不炸', () => {
  assert.equal(validatePatch(null).ok, false)
})

// ---------- 矛盾检测 ----------

test('findContradictions：同一段里说了不许又说可以', () => {
  const body = '【说话方式】\n不许骂人。可以骂人。'
  const r = findContradictions(body)
  assert.equal(r.length, 1)
  assert.equal(r[0].word, '骂人')
  assert.equal(r[0].section, '说话方式')
})

test('findContradictions：不同段之间不算矛盾', () => {
  const body = '【A】\n不许骂人。\n【B】\n可以骂人。'
  assert.equal(findContradictions(body).length, 0)
})

test('findContradictions：只有一边不算', () => {
  assert.equal(findContradictions('【A】\n不许骂人。').length, 0)
  assert.equal(findContradictions('【A】\n可以骂人。').length, 0)
})

test('findContradictions：空输入', () => {
  assert.deepEqual(findContradictions(''), [])
})

// ---------- 渲染 ----------

test('renderOverlay：有补丁时带标题', () => {
  const t = renderOverlay([{ id: 'a', text: '少用感叹号' }])
  assert.ok(t.includes('【我的调整'))
  assert.ok(t.includes('少用感叹号'))
})

test('renderOverlay：没补丁返回空串', () => {
  assert.equal(renderOverlay([]), '')
  assert.equal(renderOverlay(null), '')
})

test('renderOverlay：跳过空内容', () => {
  assert.equal(renderOverlay([{ id: 'a', text: '  ' }]), '')
})

test('renderOverlay：自定义标题', () => {
  const t = renderOverlay([{ id: 'a', text: 'x' }], { header: '【自定义】' })
  assert.ok(t.startsWith('【自定义】'))
})

// ---------- 备份名 ----------

test('backupName：含 id 和时间戳', () => {
  const n = backupName('persona-mwnf6uhk', new Date(2026, 11, 5, 9, 47, 33).getTime())
  assert.equal(n, 'persona-mwnf6uhk.20261205-094733.bak.md')
})

test('backupName：没 id 用默认名', () => {
  assert.ok(backupName('').startsWith('persona.'))
})

// ---------- 日期 ----------

test('dayKey：格式', () => {
  assert.equal(dayKey(new Date(2026, 11, 5).getTime()), '2026-12-05')
  assert.match(dayKey(), /^\d{4}-\d{2}-\d{2}$/)
})
