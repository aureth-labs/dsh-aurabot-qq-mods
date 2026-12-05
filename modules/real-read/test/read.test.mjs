// 真读一条的纯逻辑单测：选题、判定读没读、感想真假、去样板文字。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  MIN_READ_CHARS,
  dayKey,
  judgeRead,
  keyOf,
  looksFake,
  notePrompt,
  pickOne,
  stripBoilerplate,
  worthReading,
} from '../lib/read.mjs'

// ---------- 选题 ----------

test('worthReading：正常标题可以读', () => {
  assert.equal(worthReading({ title: '我国成功发射空间试验器组合体', url: 'https://a.com/1' }).ok, true)
})

test('worthReading：纯数字标题不读', () => {
  assert.equal(worthReading({ title: '12345 678', url: 'https://a.com/1' }).ok, false)
})

test('worthReading：太短不读', () => {
  assert.equal(worthReading({ title: '啊', url: 'https://a.com/1' }).ok, false)
})

test('worthReading：推广类不读', () => {
  for (const t of ['双11大促优惠券领取', '下载APP送红包', '注册送好礼']) {
    assert.equal(worthReading({ title: t, url: 'https://a.com/1' }).ok, false, t)
  }
})

test('worthReading：没有链接不读', () => {
  assert.equal(worthReading({ title: '一个正常的标题内容', url: '' }).ok, false)
})

test('worthReading：空输入不炸', () => {
  assert.equal(worthReading(null).ok, false)
  assert.equal(worthReading({}).ok, false)
})

test('pickOne：挑出第一条可读的', () => {
  const items = [
    { title: '123', url: 'https://a.com/1' }, // 太短
    { title: '我国成功发射空间试验器组合体', url: 'https://a.com/2' },
  ]
  const p = pickOne(items)
  assert.equal(p.item.title, '我国成功发射空间试验器组合体')
})

test('pickOne：有热度时按热度降序', () => {
  const items = [
    { title: '低热度的内容标题', url: 'https://a.com/1', hot: '100' },
    { title: '高热度的内容标题', url: 'https://a.com/2', hot: '9999' },
  ]
  assert.equal(pickOne(items).item.title, '高热度的内容标题')
})

test('pickOne：跳过已经读过的', () => {
  const items = [{ title: '我国成功发射空间试验器组合体', url: 'https://a.com/2' }]
  const seen = new Set([keyOf(items[0])])
  assert.equal(pickOne(items, seen), null)
})

test('pickOne：全都不合格时返回 null', () => {
  assert.equal(pickOne([{ title: '1', url: '' }]), null)
  assert.equal(pickOne([]), null)
  assert.equal(pickOne(null), null)
})

test('keyOf：同一条 URL 稳定', () => {
  assert.equal(keyOf({ url: 'https://a.com/x?t=1' }), keyOf({ url: 'https://a.com/x?t=2' }))
})

test('keyOf：微博保留 q 参数（标题就在里面）', () => {
  const a = keyOf({ url: 'https://s.weibo.com/weibo?q=AAA' })
  const b = keyOf({ url: 'https://s.weibo.com/weibo?q=BBB' })
  assert.notEqual(a, b)
})

test('keyOf：没 URL 时退回标题', () => {
  assert.equal(keyOf({ title: 'abc' }), 'abc')
})

// ---------- 判定读没读 ----------

test('judgeRead：正文够长算读过', () => {
  const body = '这是一段正文。'.repeat(50) // 350 字
  const r = judgeRead({ ok: true, text: body })
  assert.equal(r.verdict, 'read')
  assert.ok(r.chars >= MIN_READ_CHARS)
})

test('judgeRead：正文太短算没读到（登录墙）', () => {
  const r = judgeRead({ ok: true, text: '请登录后查看' })
  assert.equal(r.verdict, 'empty')
  assert.ok(r.reason.includes('登录墙') || r.reason.includes('字'))
})

test('judgeRead：打开失败算 failed', () => {
  const r = judgeRead({ ok: false, error: '连接超时' })
  assert.equal(r.verdict, 'failed')
  assert.ok(r.reason.includes('超时'))
})

test('judgeRead：空输入不炸', () => {
  assert.equal(judgeRead(null).verdict, 'failed')
  assert.equal(judgeRead({}).verdict, 'failed')
})

test('judgeRead：样板文字被剔掉后不够长也算没读到', () => {
  const nav = '首页\n登录\n注册\n下载\n分享\n评论\n点赞\n收藏\n转发\n更多\n返回'
  const r = judgeRead({ ok: true, text: nav })
  assert.equal(r.verdict, 'empty')
})

// ---------- 去样板 ----------

test('stripBoilerplate：去掉导航按钮', () => {
  const t = stripBoilerplate('首页\n这是一段真正的正文内容\n登录\n评论')
  assert.ok(t.includes('这是一段真正的正文内容'))
  assert.ok(!t.includes('首页'))
  assert.ok(!t.includes('登录'))
})

test('stripBoilerplate：去掉纯符号行', () => {
  const t = stripBoilerplate('——\n★★★\n正文在这里')
  assert.equal(t, '正文在这里')
})

test('stripBoilerplate：保留中英文数字', () => {
  const t = stripBoilerplate('ABC 123 中文')
  assert.equal(t, 'ABC 123 中文')
})

// ---------- 感想真假 ----------

test('looksFake：空感想算假装', () => {
  assert.equal(looksFake('').fake, true)
  assert.equal(looksFake('太短').fake, true)
})

test('looksFake：抄标题算假装', () => {
  const title = '我国成功发射空间试验器组合体'
  const note = '我国成功发射空间试验器组合体，这件事很重要，我觉得挺好的。'
  assert.equal(looksFake(note, { title }).fake, true)
  assert.ok(looksFake(note, { title }).reason.includes('标题'))
})

test('looksFake：套话算假装', () => {
  const note = '看完这篇文章，我受益匪浅，深有感触，真是发人深省，值得一看。'
  assert.equal(looksFake(note).fake, true)
  assert.ok(looksFake(note).reason.includes('套话'))
})

test('looksFake：正文有数字但感想没数字，算假装', () => {
  const body = '这次发射用了 3 枚火箭，成本 1200 万。'
  const note = '我看到这个消息的时候停了一下，感觉挺厉害的，没想到能这样。'
  const r = looksFake(note, { body })
  assert.equal(r.fake, true)
  assert.ok(r.reason.includes('数字'))
})

test('looksFake：带具体细节的真感想通过', () => {
  const body = '这次发射用了 3 枚火箭，成本 1200 万。'
  const note = '说的是用 3 枚火箭拼起来发射，我停在那句「成本 1200 万」上，感觉这个数字比想象中低。'
  assert.equal(looksFake(note, { body }).fake, false)
})

test('looksFake：引用原文的通过', () => {
  const note = '它里面有句话「没人愿意先开口」，我看了挺有感觉的，因为我自己也这样。'
  assert.equal(looksFake(note).fake, false)
})

// ---------- 提示词 ----------

test('notePrompt：包含标题、地址、正文，并要求四件事', () => {
  const p = notePrompt({ title: '测试标题', url: 'https://a.com/1', body: '正文内容', platformName: '微博热搜' })
  assert.ok(p.includes('测试标题'))
  assert.ok(p.includes('https://a.com/1'))
  assert.ok(p.includes('正文内容'))
  assert.ok(p.includes('微博热搜'))
  assert.ok(p.includes('四件事') || p.includes('1.'))
  assert.ok(p.includes('不要复述标题'))
})

test('notePrompt：正文超长会截断', () => {
  const p = notePrompt({ title: 't', url: 'u', body: 'x'.repeat(10000) })
  assert.ok(p.length < 6000)
})

// ---------- 日期 ----------

test('dayKey：格式是 YYYY-MM-DD', () => {
  const k = dayKey(new Date(2026, 11, 3, 15, 0, 0).getTime())
  assert.equal(k, '2026-12-03')
})

test('dayKey：默认是今天', () => {
  const k = dayKey()
  assert.match(k, /^\d{4}-\d{2}-\d{2}$/)
})
