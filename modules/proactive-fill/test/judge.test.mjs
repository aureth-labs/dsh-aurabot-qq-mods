// 主动补一句的纯逻辑单测：闸门判定、提示词、输出清洗、质量检查、时间工具。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  DEFAULT_DAILY,
  DEFAULT_IDLE_MS,
  MIN_GAP_MS,
  SEND_GAP_MS,
  dayKey,
  fmtDur,
  gapForSend,
  inQuiet,
  looksProactive,
  nextHourAt,
  parseHour,
  parseSpeak,
  quietWindowOf,
  shouldSpeak,
  speakPrompt,
  splitForSend,
  stripTags,
} from '../lib/judge.mjs'

const at = (h, m = 0) => new Date(2026, 11, 4, h, m, 0, 0).getTime()
const MIN = 60_000
const HOUR = 3600_000

// ---------- 闸门 ----------

const base = {
  now: at(15),
  lastChatAt: at(15) - 3 * HOUR,
  lastOwnerChatAt: at(15) - 4 * HOUR,
  lastProactiveAt: at(15) - 3 * HOUR,
  countToday: 0,
  daily: 3,
  idleMs: 2 * HOUR,
  minGapMs: 90 * MIN,
  awakeFrom: 8,
  awakeTo: 23,
  muted: false,
  enabled: true,
  purposeSilent: true,
}

test('shouldSpeak：冷场够久、额度还有 → 可以说话', () => {
  const r = shouldSpeak(base)
  assert.equal(r.ok, true)
  assert.ok(r.reason.includes('没说话') || r.reason.includes('跳过'))
})

test('shouldSpeak：插件关着 → 不说', () => {
  const r = shouldSpeak({ ...base, enabled: false })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('插件'))
})

test('shouldSpeak：被静音 → 不说', () => {
  const r = shouldSpeak({ ...base, muted: true })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('静音'))
})

test('shouldSpeak：每日上限用完 → 不说', () => {
  const r = shouldSpeak({ ...base, countToday: 3, daily: 3 })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('够了'))
})

test('shouldSpeak：daily=0 → 不说', () => {
  const r = shouldSpeak({ ...base, daily: 0 })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('0'))
})

test('shouldSpeak：刚主动过（不到间隔）→ 不说，给下次时间', () => {
  const r = shouldSpeak({ ...base, lastProactiveAt: at(15) - 30 * MIN })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('刚主动过'))
  assert.ok(r.nextAt > base.now)
})

test('shouldSpeak：正在聊天 → 不插嘴', () => {
  const r = shouldSpeak({ ...base, lastChatAt: at(15) - 30 * MIN })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('刚聊过'))
})

test('shouldSpeak：安静时段 → 不说，下次是安静结束', () => {
  const r = shouldSpeak({
    ...base,
    now: at(2),
    lastChatAt: at(2) - 5 * HOUR,
    lastOwnerChatAt: at(2) - 6 * HOUR,
    lastProactiveAt: at(2) - 5 * HOUR,
  })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('安静时段'))
  assert.equal(new Date(r.nextAt).getHours(), 8)
})

test('shouldSpeak：全天醒着时不会误判安静', () => {
  // 注意 lastProactiveAt / lastChatAt 都要相对 now 算，不能用 base 里 at(15) 的时间
  const r = shouldSpeak({
    ...base,
    now: at(3),
    lastChatAt: at(3) - 5 * HOUR,
    lastOwnerChatAt: at(3) - 6 * HOUR,
    lastProactiveAt: at(3) - 5 * HOUR,
    awakeFrom: 0,
    awakeTo: 24,
  })
  assert.equal(r.ok, true)
})

test('shouldSpeak：从没聊过也算可以说话', () => {
  const r = shouldSpeak({ ...base, lastChatAt: 0, lastOwnerChatAt: 0, lastProactiveAt: 0 })
  assert.equal(r.ok, true)
})

test('shouldSpeak：空输入不炸', () => {
  const r = shouldSpeak({})
  assert.ok(typeof r.ok === 'boolean')
})

// ---------- 提示词 ----------

test('speakPrompt：给具体话头，不是空想', () => {
  const p = speakPrompt({
    ownerName: '主人',
    idleText: '2 小时',
    lastOwnerText: '我最近在学做饭',
    recentTopics: ['某条新闻'],
    memories: ['昨天说要早睡'],
    now: at(15),
  })
  assert.ok(p.includes('我最近在学做饭'))
  assert.ok(p.includes('某条新闻'))
  assert.ok(p.includes('昨天说要早睡'))
  assert.ok(p.includes('2 小时'))
})

test('speakPrompt：明确禁止开场白和请示', () => {
  const p = speakPrompt({ ownerName: '主人' })
  assert.ok(p.includes('不要「在吗」'))
  assert.ok(p.includes('不要问「需要我做什么」'))
})

test('speakPrompt：允许选择不说', () => {
  const p = speakPrompt({ ownerName: '主人' })
  assert.ok(p.includes('[不说]'))
})

test('speakPrompt：时间段会变', () => {
  const morning = speakPrompt({ ownerName: '主人', now: at(8) })
  const night = speakPrompt({ ownerName: '主人', now: at(23) })
  assert.ok(morning.includes('早上'))
  assert.ok(night.includes('深夜'))
})

// ---------- 输出清洗 ----------

test('parseSpeak：正常一句话', () => {
  const r = parseSpeak('刚看完那个视频，挺有意思的。')
  assert.equal(r.speak, true)
  assert.ok(r.text.includes('视频'))
})

test('parseSpeak：[不说] 判定为不说', () => {
  assert.equal(parseSpeak('[不说]').speak, false)
  assert.equal(parseSpeak('[沉默]').speak, false)
})

test('parseSpeak：去掉客套开头', () => {
  const r = parseSpeak('好的，我刚吃完饭。')
  assert.ok(!r.text.startsWith('好的'))
})

test('parseSpeak：去掉引号', () => {
  const r = parseSpeak('「刚吃完饭」')
  assert.equal(r.text, '刚吃完饭')
})

test('parseSpeak：空输入', () => {
  assert.equal(parseSpeak('').speak, false)
  assert.equal(parseSpeak(null).speak, false)
})

test('parseSpeak：超长截断', () => {
  const r = parseSpeak('字'.repeat(1000))
  assert.ok(r.text.length <= 300)
})

test('parseSpeak：剥掉 <say> 标签（实际踩过的坑）', () => {
  const r = parseSpeak('<say>刚刷到空间试验器组合体发射成功的消息</say>')
  assert.equal(r.speak, true)
  assert.ok(!r.text.includes('<say>'))
  assert.ok(!r.text.includes('</say>'))
  assert.ok(r.text.includes('空间试验器'))
})

test('parseSpeak：剥掉没闭合的标签', () => {
  const r = parseSpeak('<say>没闭合的标签')
  assert.ok(!r.text.includes('<say>'))
  assert.ok(r.text.includes('没闭合'))
})

// ---------- 标签剥离 ----------

test('stripTags：成对标签留内容', () => {
  assert.equal(stripTags('<say>正文</say>'), '正文')
  assert.equal(stripTags('<voice>这句话</voice>'), '这句话')
  assert.equal(stripTags('<reply>回复内容</reply>'), '回复内容')
})

test('stripTags：动作标签整个删掉', () => {
  assert.equal(stripTags('<sticker:委屈> 配个表情'), '配个表情')
  assert.equal(stripTags('<poke>戳一下'), '戳一下')
  assert.equal(stripTags('前面<face:1>后面'), '前面后面')
})

test('stripTags：孤立标签也删', () => {
  assert.equal(stripTags('</say>只有闭合'), '只有闭合')
  assert.equal(stripTags('<unknown>未知标签</unknown>'), '未知标签')
})

test('stripTags：正常文字不动', () => {
  assert.equal(stripTags('今天挺冷的'), '今天挺冷的')
  assert.equal(stripTags('1 < 2 和 3 > 2'), '1 < 2 和 3 > 2')
})

test('stripTags：空输入', () => {
  assert.equal(stripTags(''), '')
  assert.equal(stripTags(null), '')
})

// ---------- 拆段 ----------

test('splitForSend：短话不拆', () => {
  assert.deepEqual(splitForSend('一句话。'), ['一句话。'])
})

test('splitForSend：长话按句号拆', () => {
  const long = '第一句说完了一点点内容。第二句也说完了一点点内容。第三句还是说完了一点点内容。'
  const parts = splitForSend(long, { maxChars: 20, maxParts: 3 })
  assert.ok(parts.length >= 2)
  assert.ok(parts.every((p) => p.length > 0))
})

test('splitForSend：段数超了并进最后一段，不丢内容', () => {
  const long = '甲'.repeat(50) + '。' + '乙'.repeat(50) + '。' + '丙'.repeat(50) + '。' + '丁'.repeat(50) + '。'
  const parts = splitForSend(long, { maxChars: 20, maxParts: 2 })
  assert.ok(parts.length <= 2)
  const total = parts.join('').replace(/。/g, '').length
  assert.ok(total >= 190) // 内容基本都在
})

test('splitForSend：没标点的长文本硬切', () => {
  const parts = splitForSend('字'.repeat(200), { maxChars: 50, maxParts: 3 })
  assert.equal(parts.length, 3)
  assert.ok(parts[0].length <= 50)
})

test('splitForSend：空输入返回空数组', () => {
  assert.deepEqual(splitForSend(''), [])
  assert.deepEqual(splitForSend(null), [])
})

test('gapForSend：带抖动，随序号递增', () => {
  const a = gapForSend(0)
  const b = gapForSend(2)
  assert.ok(a >= 3000)
  assert.ok(b > a)
})

// ---------- 质量检查 ----------

test('looksProactive：正常的话通过', () => {
  assert.equal(looksProactive('刚看完那个视频，挺有意思的。').ok, true)
})

test('looksProactive：开场白被拒', () => {
  for (const s of ['在吗', '在不在', '忙吗', '打扰一下', '方便吗']) {
    assert.equal(looksProactive(s).ok, false, s)
  }
})

test('looksProactive：请示/客服腔被拒', () => {
  for (const s of ['需要我做什么吗', '要不要我帮你看看', '有什么可以帮你的']) {
    assert.equal(looksProactive(s).ok, false, s)
  }
})

test('looksProactive：应答式被拒', () => {
  assert.equal(looksProactive('好的，我知道了。').ok, false)
})

test('looksProactive：空输入被拒', () => {
  assert.equal(looksProactive('').ok, false)
  assert.equal(looksProactive(null).ok, false)
})

// ---------- 时间工具 ----------

test('parseHour：各种写法', () => {
  assert.equal(parseHour(8), 8)
  assert.equal(parseHour('23'), 23)
  assert.equal(parseHour('07:30'), 7)
  assert.equal(parseHour(24), 0)
  assert.equal(parseHour('乱写', 9), 9)
})

test('quietWindowOf：醒着窗口的补集', () => {
  const a = quietWindowOf(8, 23)
  assert.deepEqual([a.full, a.start, a.end], [false, '23:00', '08:00'])
  const b = quietWindowOf(7, 24)
  assert.deepEqual([b.full, b.start, b.end], [false, '00:00', '07:00'])
  assert.equal(quietWindowOf(0, 24).full, true)
  assert.equal(quietWindowOf(9, 9).full, true)
})

test('inQuiet：普通和跨天区间', () => {
  assert.equal(inQuiet(at(23), 23, 8), true)
  assert.equal(inQuiet(at(3), 23, 8), true)
  assert.equal(inQuiet(at(12), 23, 8), false)
  assert.equal(inQuiet(at(3), 5, 5), false)
})

test('nextHourAt：严格晚于 now', () => {
  const t = nextHourAt(at(23), 8)
  assert.equal(new Date(t).getDate(), 5)
  assert.equal(new Date(t).getHours(), 8)
})

test('fmtDur：人话', () => {
  assert.equal(fmtDur(30_000), '30 秒')
  assert.equal(fmtDur(5 * MIN), '5 分钟')
  assert.equal(fmtDur(2 * HOUR), '2 小时')
  assert.equal(fmtDur(2 * HOUR + 10 * MIN), '2 小时 10 分钟')
  assert.equal(fmtDur(26 * HOUR), '1 天 2 小时')
})

test('dayKey：格式', () => {
  assert.equal(dayKey(new Date(2026, 11, 4).getTime()), '2026-12-04')
  assert.match(dayKey(), /^\d{4}-\d{2}-\d{2}$/)
})

test('常量：默认值合理', () => {
  assert.equal(DEFAULT_DAILY, 3)
  assert.equal(MIN_GAP_MS, 90 * MIN)
  assert.equal(DEFAULT_IDLE_MS, 2 * HOUR)
})
