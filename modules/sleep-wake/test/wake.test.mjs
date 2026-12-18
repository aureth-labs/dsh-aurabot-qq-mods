// 睡眠唤醒的纯逻辑单测：紧急度、该不该叫醒、唤醒提示、作息推断。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  GOODNIGHT_WORDS,
  STAGE_CHANCE,
  URGENT_WORDS,
  dayKey,
  hourToClock,
  inferWakeHour,
  shouldReportOnWake,
  shouldWake,
  urgencyOf,
  wakePrompt,
} from '../lib/wake.mjs'

// ---------- 紧急度 ----------

test('urgencyOf：主人比陌生人高', () => {
  const owner = urgencyOf('在吗', { isOwner: true })
  const guest = urgencyOf('在吗', { isOwner: false })
  assert.ok(owner.score > guest.score)
})

test('urgencyOf：纯道别压到最低', () => {
  const r = urgencyOf('晚安', { isOwner: true })
  assert.ok(r.score < 0.1)
  assert.ok(r.reasons.includes('只是道别'))
})

test('urgencyOf：紧急词加分', () => {
  const plain = urgencyOf('你在干嘛呢', { isOwner: true })
  const urgent = urgencyOf('急！快回我', { isOwner: true })
  assert.ok(urgent.score > plain.score)
  assert.ok(urgent.reasons.includes('含紧急词'))
})

test('urgencyOf：连发加分', () => {
  const one = urgencyOf('在吗', { isOwner: true, missedCount: 0 })
  const three = urgencyOf('在吗', { isOwner: true, missedCount: 2 })
  assert.ok(three.score > one.score)
  assert.ok(three.reasons.some((x) => x.includes('连发')))
})

test('urgencyOf：长消息加分', () => {
  // 两句都不含紧急词，只比长度
  const short = urgencyOf('嗯', { isOwner: true })
  const long = urgencyOf('我刚才想跟你说一件事，就是关于昨天那个模块的问题，我觉得可能有点麻烦', { isOwner: true })
  assert.ok(long.score > short.score, `long=${long.score} short=${short.score}`)
})

test('urgencyOf：只有问号减分', () => {
  const q = urgencyOf('？？？', { isOwner: true })
  const normal = urgencyOf('你在吗', { isOwner: true })
  assert.ok(q.score < normal.score)
})

test('urgencyOf：分数在 0~1 之间', () => {
  for (const t of ['', '急', '晚安', '？？？', 'a'.repeat(200)]) {
    const r = urgencyOf(t, { isOwner: true, missedCount: 5 })
    assert.ok(r.score >= 0 && r.score <= 1, `${t}: ${r.score}`)
  }
})

// ---------- 该不该叫醒 ----------

test('shouldWake：刚躺下 5 分钟内主人找，必醒', () => {
  const r = shouldWake({ stage: 'deep', urgency: 0.6, minutesAsleep: 2 })
  assert.equal(r.wake, true)
  assert.equal(r.chance, 1)
})

test('shouldWake：刚躺下但紧急度太低（道别）不醒', () => {
  const r = shouldWake({ stage: 'deep', urgency: 0.05, minutesAsleep: 2 })
  assert.equal(r.wake, false)
})

test('shouldWake：连发达标必醒', () => {
  const r = shouldWake({ stage: 'deep', urgency: 0.3, minutesAsleep: 120, forceAfter: 3, missedCount: 2 })
  assert.equal(r.wake, true)
  assert.ok(r.reason.includes('连发'))
})

test('shouldWake：浅睡 + 高紧急度会醒', () => {
  const r = shouldWake({ stage: 'light', urgency: 0.9, minutesAsleep: 60 })
  assert.equal(r.wake, true)
})

test('shouldWake：深睡 + 低紧急度不醒', () => {
  const r = shouldWake({ stage: 'deep', urgency: 0.2, minutesAsleep: 60 })
  assert.equal(r.wake, false)
})

test('shouldWake：深睡 + 高紧急度能醒（权重更大）', () => {
  const r = shouldWake({ stage: 'deep', urgency: 1.0, minutesAsleep: 60 })
  assert.equal(r.wake, true)
})

test('shouldWake：概率在合理范围', () => {
  for (const stage of ['light', 'deep', 'rem']) {
    for (const u of [0, 0.3, 0.6, 1]) {
      const r = shouldWake({ stage, urgency: u, minutesAsleep: 60 })
      assert.ok(r.chance > 0 && r.chance <= 1, `${stage}/${u}: ${r.chance}`)
    }
  }
})

test('shouldWake：未知阶段用默认值', () => {
  const r = shouldWake({ stage: 'weird', urgency: 0.5, minutesAsleep: 60 })
  assert.ok(r.chance > 0)
})

// ---------- 唤醒提示 ----------

test('wakePrompt：没有漏消息时给一句通用提示', () => {
  const p = wakePrompt({ missed: [] })
  assert.ok(p.includes('被叫醒'))
})

test('wakePrompt：有主人消息时列出来', () => {
  const now = Date.now()
  const p = wakePrompt({
    missed: [{ text: '你在吗', isOwner: true, at: now - 5 * 60000 }],
    ownerName: '主人',
    now,
  })
  assert.ok(p.includes('主人'))
  assert.ok(p.includes('你在吗'))
  assert.ok(p.includes('5 分钟前'))
})

test('wakePrompt：不出现「未读」「队列」这种机器话', () => {
  const p = wakePrompt({ missed: [{ text: 'x', isOwner: true, at: Date.now() }] })
  assert.ok(!p.includes('未读'))
  assert.ok(!p.includes('队列'))
  assert.ok(p.includes('刚醒')) // 明确要求她说「刚醒」
})

test('wakePrompt：区分主人和别人', () => {
  const now = Date.now()
  const p = wakePrompt({
    missed: [
      { text: '主人说的话', isOwner: true, at: now },
      { text: '别人说的话', isOwner: false, nickname: '群友', at: now },
    ],
    now,
  })
  assert.ok(p.includes('主人说的话'))
  assert.ok(p.includes('群友'))
})

test('wakePrompt：带睡眠阶段', () => {
  assert.ok(wakePrompt({ missed: [], stage: 'deep' }).includes('深睡'))
  assert.ok(wakePrompt({ missed: [], stage: 'rem' }).includes('做梦'))
  assert.ok(wakePrompt({ missed: [], stage: 'light' }).includes('浅睡'))
})

// ---------- 醒来报告 ----------

test('shouldReportOnWake：主人没找过不报', () => {
  const r = shouldReportOnWake([{ text: 'x', isOwner: false }])
  assert.equal(r.report, false)
})

test('shouldReportOnWake：主人只是道别不报', () => {
  const r = shouldReportOnWake([{ text: '晚安', isOwner: true }])
  assert.equal(r.report, false)
  assert.ok(r.reason.includes('道别'))
})

test('shouldReportOnWake：主人说了正事要报', () => {
  const r = shouldReportOnWake([{ text: '明天几点开会', isOwner: true }])
  assert.equal(r.report, true)
  assert.equal(r.count, 1)
})

test('shouldReportOnWake：空输入不炸', () => {
  assert.equal(shouldReportOnWake([]).report, false)
  assert.equal(shouldReportOnWake(null).report, false)
})

// ---------- 作息推断 ----------

test('inferWakeHour：从主人第一次说话推', () => {
  const now = new Date(2026, 11, 5, 12, 0, 0).getTime()
  const msgs = []
  // 造 5 天，主人分别在 6、7、6、8、7 点第一次说话
  const hours = [6, 7, 6, 8, 7]
  for (let i = 0; i < 5; i++) {
    const d = new Date(2026, 11, 5 - i, hours[i], 30, 0)
    msgs.push({ at: d.getTime(), isOwner: true })
  }
  const r = inferWakeHour(msgs, { days: 7, now })
  assert.ok(r)
  assert.equal(r.hour, 7) // 中位数
  assert.equal(r.sampleCount, 5)
})

test('inferWakeHour：样本不足返回 null', () => {
  const r = inferWakeHour([{ at: Date.now(), isOwner: true }], { days: 7 })
  assert.equal(r, null)
})

test('inferWakeHour：忽略下午和别人的消息', () => {
  const now = new Date(2026, 11, 5, 20, 0, 0).getTime()
  const msgs = [
    { at: new Date(2026, 11, 5, 6, 0).getTime(), isOwner: true },
    { at: new Date(2026, 11, 4, 6, 0).getTime(), isOwner: true },
    { at: new Date(2026, 11, 3, 15, 0).getTime(), isOwner: true }, // 下午，忽略
    { at: new Date(2026, 11, 2, 6, 0).getTime(), isOwner: false }, // 别人，忽略
  ]
  const r = inferWakeHour(msgs, { days: 7, now })
  assert.ok(r)
  assert.equal(r.hour, 6)
})

test('hourToClock：格式正确', () => {
  assert.equal(hourToClock(6), '06:00')
  assert.equal(hourToClock(23), '23:00')
  assert.equal(hourToClock(0), '00:00')
  assert.equal(hourToClock(25), '23:00') // 夹紧
})

// ---------- 常量 ----------

test('常量：紧急词和道别词都不为空', () => {
  assert.ok(URGENT_WORDS.length > 5)
  assert.ok(GOODNIGHT_WORDS.length > 3)
})

test('STAGE_CHANCE：三个阶段都有值且深睡最低', () => {
  assert.ok(STAGE_CHANCE.light > STAGE_CHANCE.rem)
  assert.ok(STAGE_CHANCE.rem > STAGE_CHANCE.deep)
})

test('dayKey：格式', () => {
  assert.equal(dayKey(new Date(2026, 11, 5).getTime()), '2026-12-05')
  assert.match(dayKey(), /^\d{4}-\d{2}-\d{2}$/)
})
