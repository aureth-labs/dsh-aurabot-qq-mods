import { strict as assert } from 'node:assert'
import test from 'node:test'

import { collect, resolveGroup, summarize } from '../lib/collect.mjs'
import {
  buildSummaryPrompt, clampLimit, clampWindow, formatTime, formatTranscript,
  isAllowed, looksLikeGroupId, parseArg, parseGroupList, trimForTool, withinWindow,
} from '../lib/parse.mjs'

test('parseGroupList：换行/逗号/空格都认，去重，非数字丢掉', () => {
  assert.deepEqual(parseGroupList('123456789\n987654321, 555555\nabc 123456789'), ['123456789', '987654321', '555555'])
  assert.deepEqual(parseGroupList(''), [])
  assert.deepEqual(parseGroupList(undefined), [])
  assert.deepEqual(parseGroupList('12'), [], '太短的当不了群号')
})

test('isAllowed：空名单表示不限制', () => {
  assert.equal(isAllowed([], '123456789'), true)
  assert.equal(isAllowed(['123456789'], '123456789'), true)
  assert.equal(isAllowed(['123456789'], '987654321'), false)
})

test('parseArg：群名可以带空格，末尾数字当条数', () => {
  assert.deepEqual(parseArg('123456789'), { query: '123456789', limit: 0 })
  assert.deepEqual(parseArg('123456789 30'), { query: '123456789', limit: 30 })
  assert.deepEqual(parseArg('鲸海王宫'), { query: '鲸海王宫', limit: 0 })
  assert.deepEqual(parseArg('鲸海王宫 20'), { query: '鲸海王宫', limit: 20 })
  assert.deepEqual(parseArg('肥鱼 培训班 12'), { query: '肥鱼 培训班', limit: 12 })
  assert.equal(parseArg('  '), null)
})

test('clampLimit / clampWindow：夹到合理区间', () => {
  assert.equal(clampLimit(0), 50, '0 用默认值')
  assert.equal(clampLimit('abc'), 50)
  assert.equal(clampLimit(5), 10, '下限 10')
  assert.equal(clampLimit(999), 200, '上限 200')
  assert.equal(clampLimit(80), 80)
  assert.equal(clampWindow(-5), 0)
  assert.equal(clampWindow(99999), 1440)
})

test('withinWindow：0 表示不限时间', () => {
  const now = Date.now()
  assert.equal(withinWindow(now - 3600_000, now, 0), true)
  assert.equal(withinWindow(now - 10 * 60_000, now, 30), true)
  assert.equal(withinWindow(now - 61 * 60_000, now, 30), false)
  assert.equal(withinWindow(0, now, 30), false, '没有时间的不要')
})

test('looksLikeGroupId', () => {
  assert.equal(looksLikeGroupId('123456789'), true)
  assert.equal(looksLikeGroupId('dy8ea14c6ab0'), true, '抖音群')
  assert.equal(looksLikeGroupId('群名'), false)
  assert.equal(looksLikeGroupId('123'), false)
  assert.equal(looksLikeGroupId('dy-zz'), false)
})

test('formatTime：HH:MM，坏时间不抛', () => {
  assert.match(formatTime(Date.now()), /^\d{2}:\d{2}$/)
  assert.equal(formatTime(0), '--:--')
  assert.equal(formatTime('oops'), '--:--')
})

test('formatTranscript：空消息丢掉，单条截断，只留最后 limit 条', () => {
  const items = [
    { at: 0, name: '甲', text: '  ' },
    { at: 1000, name: '乙', text: 'x'.repeat(300) },
    { at: 2000, name: '她', text: '在的', self: true },
  ]
  const out = formatTranscript(items, { limit: 10, maxChars: 20 })
  assert.equal(out.split('\n').length, 2)
  assert.match(out, /乙：x{20}…/)
  assert.match(out, /她：在的/)
})

test('buildSummaryPrompt：带上群名、条数、格式要求', () => {
  const p = buildSummaryPrompt({ title: '鲸海王宫', transcript: '[10:00] 甲：在', count: 1, style: 'paragraph' })
  assert.match(p, /群「鲸海王宫」最近的 1 条消息/)
  assert.match(p, /一段通顺的话/)
  const q = buildSummaryPrompt({ title: 'X', transcript: 't', count: 2 })
  assert.match(q, /分条要点/)
})

test('trimForTool：超长截断并留提示', () => {
  assert.equal(trimForTool('abc', 10), 'abc')
  assert.match(trimForTool('x'.repeat(30), 10), /^x{10}\n…/)
})

// ---- collect / resolveGroup：用假的 api 跑真实分支 ----

const makeApi = ({ archive = [], days = [], log = {}, sessions = [], names = {} } = {}) => ({
  core: {
    hub: {
      recentMessagesOf: () => archive,
      chatLogDays: () => days,
      chatLogOf: (day) => log[day] || [],
      sessions: () => sessions,
      groupName: (id) => names[id] || '',
    },
  },
})

const group = '123456789'

test('collect：优先用原话档案，按时间正序', () => {
  const api = makeApi({
    archive: [
      { at: 3000, role: 'assistant', text: '我也在' },
      { at: 1000, role: 'user', name: '甲', text: '在吗' },
    ],
  })
  const r = collect(api, group, { limit: 10 })
  assert.equal(r.from, 'archive')
  assert.deepEqual(r.items.map((i) => i.text), ['在吗', '我也在'])
  assert.equal(r.items[1].self, true)
})

test('collect：档案空时退回聊天流水，跳过忘掉的和其他群', () => {
  const api = makeApi({
    days: ['2026-12-09', '2026-12-10'],
    log: {
      '2026-12-10': [
        { t: 1000, chatId: `group:${group}`, who: '甲', text: '昨天的' },
        { t: 2000, chatId: `group:${group}`, who: '乙', text: '忘掉的', forgottenAt: 1 },
        { t: 3000, chatId: 'group:999999999', who: '丙', text: '别的群' },
        { t: 4000, chatId: `group:${group}`, who: 'bot', text: '她的回复' },
      ],
    },
  })
  const r = collect(api, group, { limit: 10 })
  assert.equal(r.from, 'log')
  assert.deepEqual(r.items.map((i) => i.text), ['昨天的', '她的回复'])
  assert.equal(r.items[1].name, '她')
})

test('collect：window 过滤掉太旧的消息', () => {
  const old = Date.now() - 3 * 3600_000
  const api = makeApi({ archive: [{ at: old, role: 'user', name: '甲', text: '三小时前' }] })
  assert.equal(collect(api, group, { window: 60 }).items.length, 0)
  assert.equal(collect(api, group, { window: 0 }).items.length, 1)
})

test('collect：群号不合法时返回空', () => {
  const r = collect(makeApi(), 'abc', {})
  assert.equal(r.items.length, 0)
  assert.equal(r.chatId, '')
})

test('collect：hub 抛错也不崩，当成没消息', () => {
  const api = { core: { hub: { recentMessagesOf: () => { throw new Error('boom') }, chatLogDays: () => { throw new Error('boom') } } } }
  assert.deepEqual(collect(api, group, {}).items, [])
})

test('resolveGroup：纯数字直接认群号，群名按标题匹配', () => {
  const api = makeApi({
    sessions: [{ chatId: 'group:111111111', title: '鲸海王宫' }, { chatId: 'group:222222222', title: '肥鱼培训班' }],
    names: { 111111111: '鲸海王宫' },
  })
  assert.deepEqual(resolveGroup(api, '111111111'), { id: '111111111', title: '鲸海王宫' })
  assert.deepEqual(resolveGroup(api, '肥鱼'), { id: '222222222', title: '肥鱼培训班' })
  assert.equal(resolveGroup(api, ''), null)
})

test('抖音群：dy 开头的 id 直接认，群名按 sha1 算回 chatId', () => {
  const api = makeApi({ sessions: [] })
  assert.deepEqual(resolveGroup(api, 'dy8ea14c6ab0'), { id: 'dy8ea14c6ab0', title: 'dy8ea14c6ab0' })
  // 插件中枢的 chatId 就是 group:dy + sha1(群名) 前 10 位
  assert.deepEqual(resolveGroup(api, '鲸海王宫'), { id: 'dyd6fcc86537', title: '鲸海王宫' })
  assert.deepEqual(resolveGroup(api, '鱼群'), { id: 'dy4dea254e78', title: '鱼群' })
})

test('collect：抖音群的 chatId 也能取流水', () => {
  const api = makeApi({
    days: ['2026-12-10'],
    log: { '2026-12-10': [{ t: Date.now(), chatId: 'group:dy8ea14c6ab0', who: '甲', text: '在吗' }] },
  })
  const out = collect(api, 'dy8ea14c6ab0', { limit: 10 })
  assert.equal(out.chatId, 'group:dy8ea14c6ab0')
  assert.equal(out.items.length, 1)
})

test('summarize：模型给空结果时降级成原话，不抛错', async () => {
  const items = [{ at: 1000, name: '甲', text: '在吗' }]
  const api = { ask: async () => '' }
  const out = await summarize(api, { items, prompt: 'x' })
  assert.match(out, /概括失败/)
  assert.match(out, /甲：在吗/)
})
