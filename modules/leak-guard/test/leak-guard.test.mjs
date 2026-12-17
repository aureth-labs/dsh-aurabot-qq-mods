import { test } from 'node:test'
import assert from 'node:assert/strict'
import mod from '../index.mjs'
import { analyze } from '../lib/patterns.mjs'
import { filterMessage, inScope } from '../lib/apply.mjs'

const G = { chatId: 'group:123456789' }
const P = { chatId: 'private:123' }
const text = (s) => [{ type: 'text', data: { text: s } }]

function setup(over = {}) {
	const hooks = {}, logs = [], rules = []
	const settings = { ...mod.defaults, ...over }
	mod.setup({
		on: (k, fn) => { hooks[k] = fn },
		rule: (fn) => rules.push(fn),
		log: { info: (line) => logs.push(line) },
		settings: () => settings,
	})
	return { hooks, logs, rules, settings }
}

test('五类内部的话都能认出来', () => {
	assert.deepEqual(analyze('用户说：你今天怎么这么冷淡'), ['echo'])
	assert.deepEqual(analyze('用户说「帮我看看这个」'), ['echo'])
	assert.deepEqual(analyze('我需要保持冷淡，不能太主动'), ['strategy'])
	assert.deepEqual(analyze('维持人设比较重要'), ['strategy'])
	assert.deepEqual(analyze('好感度15/100'), ['score'])
	assert.deepEqual(analyze('好感度：3'), ['score'])
	assert.deepEqual(analyze('按系统提示里说的，先别回'), ['meta'])
	assert.deepEqual(analyze('TypeError: Cannot read properties of undefined'), ['stack'])
	assert.deepEqual(analyze('at Object.<anonymous> (index.mjs:12:3)'), ['stack'])
})

test('后台分节标题也能认出来', () => {
	assert.deepEqual(analyze('【这些别学】别人发的 AI 味发言'), ['block'])
	assert.deepEqual(analyze('【真人怎么说的】评论区里真人说得有意思的话'), ['block'])
	assert.deepEqual(analyze('【本条请求来源·程序校验】管理者（程序已核验）'), ['block'])
	assert.deepEqual(analyze('（现在是 2026-12-14 22:44 周一）'), ['block'])
	assert.deepEqual(analyze('[memsearch] Recall available if needed.'), ['block'])
	assert.deepEqual(analyze('【目的】问罚款那事的结果\n【需求】关心'), ['block'])
})

test('日常聊天不误伤', () => {
	for (const s of [
		'今天好冷 我得多穿点',
		'主人说：晚上吃面',
		'他说：明天早点来',
		'我要保持冷静 别急',
		'这游戏 100/100 好评',
		'白米饭管够就行',
		'规则是什么来着',
		'她说她喜欢猫',
		'【注意】今晚停电',
		'（现在是晚上八点）',
		'我现在的状态就是困',
	]) assert.deepEqual(analyze(s), [], s)
})

test('关掉某一类就不管它', () => {
	assert.deepEqual(analyze('用户说：随便', { off: ['echo'] }), [])
	assert.deepEqual(analyze('好感度15/100', { off: ['echo', 'score'] }), [])
})

test('自定义关键词按原样拦，特殊字符不炸', () => {
	assert.deepEqual(analyze('这段有暗号 (x+y)', { extra: '(x+y)' }), ['extra'])
	assert.deepEqual(analyze('普通一句话', { extra: '(x+y)' }), [])
})

test('只删中招的那一段，别的照发', () => {
	const segs = [
		{ type: 'text', data: { text: '好感度15/100' } },
		{ type: 'text', data: { text: '今天挺冷的 多穿点' } },
	]
	const r = filterMessage(segs, { mode: 'strip' })
	assert.equal(r.block, false)
	assert.deepEqual(r.segments, [segs[1]])
	assert.deepEqual(r.hits, ['score'])
	assert.equal(r.dropped, 1)
})

test('全都被删掉就整条不发', () => {
	const r = filterMessage(text('用户说：写个周报'), { mode: 'strip' })
	assert.equal(r.block, true)
	assert.equal(r.dropped, 1)
})

test('block 模式一条中招就整条拦', () => {
	const segs = [
		{ type: 'text', data: { text: '在的' } },
		{ type: 'text', data: { text: '我需要保持冷淡' } },
	]
	const r = filterMessage(segs, { mode: 'block' })
	assert.equal(r.block, true)
	assert.deepEqual(r.hits, ['strategy'])
})

test('语音的备注中招，这条语音也不发', () => {
	const segs = [
		{ type: 'record', data: { file: 'base64://x' } },
		{ type: 'text', data: { text: '嗯嗯' } },
	]
	const r = filterMessage(segs, { mode: 'strip', note: '用户说：快回我' })
	assert.deepEqual(r.segments, [segs[1]])
	assert.equal(r.dropped, 1)
})

test('干净的消息原样放过，不是数组也不炸', () => {
	const segs = text('晚上吃白饭')
	assert.deepEqual(filterMessage(segs, {}), { block: false, segments: segs, hits: [], dropped: 0 })
	assert.equal(filterMessage(null, {}).block, false)
	assert.equal(filterMessage(undefined, {}).hits.length, 0)
})

test('聊天范围：留空全部，填了就只认这几个', () => {
	assert.equal(inScope('group:1', ''), true)
	assert.equal(inScope('group:1', 'group:1'), true)
	assert.equal(inScope('private:9', 'group:1'), false)
	assert.equal(inScope('group:123', 'group:1, private:9'), false)
})

test('接线：send 命中才改，试运行不拦，关掉不管', () => {
	const a = setup()
	assert.equal(a.hooks.send(text('好感度15/100'), G), null, '整条都是内部的话就不发')
	assert.equal(a.hooks.send(text('晚上吃点啥'), G), undefined)
	assert.deepEqual(
		a.hooks.send([{ type: 'text', data: { text: '用户说：晚安' } }, { type: 'text', data: { text: '我先睡了' } }], G),
		[{ type: 'text', data: { text: '我先睡了' } }],
	)
	const b = setup({ mode: 'block' })
	assert.equal(b.hooks.send(text('用户说：再见'), G), null)
	const c = setup({ dryRun: true })
	assert.equal(c.hooks.send(text('用户说：再见'), G), undefined)
	assert.ok(c.logs.some((l) => l.includes('试运行')))
	const d = setup({ on: false })
	assert.equal(d.hooks.send(text('用户说：再见'), G), undefined)
	const e = setup({ chats: 'group:999' })
	assert.equal(e.hooks.send(text('用户说：再见'), G), undefined)
})

test('规则里说清了不念内部的话', () => {
	const { rules } = setup()
	const rule = rules[0]('social')
	assert.equal(rule, rules[0]('private'))
	for (const word of ['用户说', '好感度', '报错', '堆栈']) assert.ok(rule.includes(word), word)
})
