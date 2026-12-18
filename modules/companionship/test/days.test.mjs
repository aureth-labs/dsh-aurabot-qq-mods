// 养成时间与近况的纯逻辑单测：日期差、天数、节点、周期、身体状态、记录判断。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  FALLBACK_START,
  bodyMemoryText,
  bodyState,
  companionship,
  cyclePhase,
  dayKey,
  daysBetween,
  milestone,
  parseYmd,
  worthRecording,
  ymdOf,
} from '../lib/days.mjs'

// ---------- 日期解析 ----------

test('parseYmd：正常日期', () => {
  assert.ok(parseYmd('2026-11-19') !== null)
  assert.ok(parseYmd('2026-01-01') !== null)
})

test('parseYmd：非法格式返回 null', () => {
  assert.equal(parseYmd('2026/11/19'), null)
  assert.equal(parseYmd('26-11-19'), null)
  assert.equal(parseYmd(''), null)
  assert.equal(parseYmd(null), null)
})

test('parseYmd：非法月日返回 null', () => {
  assert.equal(parseYmd('2026-13-01'), null)
  assert.equal(parseYmd('2026-00-01'), null)
  assert.equal(parseYmd('2026-01-32'), null)
})

test('ymdOf：格式正确', () => {
  assert.equal(ymdOf(new Date(2026, 10, 19).getTime()), '2026-11-19')
  assert.match(ymdOf(), /^\d{4}-\d{2}-\d{2}$/)
})

// ---------- 天数差 ----------

test('daysBetween：同一天是 0', () => {
  assert.equal(daysBetween('2026-11-19', '2026-11-19'), 0)
})

test('daysBetween：跨月', () => {
  assert.equal(daysBetween('2026-11-19', '2026-12-07'), 18)
})

test('daysBetween：跨年', () => {
  assert.equal(daysBetween('2026-12-31', '2027-01-01'), 1)
})

test('daysBetween：非法输入返回 0', () => {
  assert.equal(daysBetween('', '2026-12-07'), 0)
  assert.equal(daysBetween('2026-11-19', null), 0)
})

// ---------- 养成天数 ----------

test('companionship：第一天算第 1 天', () => {
  const r = companionship('2026-11-19', '2026-11-19')
  assert.equal(r.days, 1)
})

test('companionship：真实场景（11-19 到 12-07）', () => {
  const r = companionship('2026-11-19', '2026-12-07')
  assert.equal(r.days, 19)
  assert.ok(r.label.includes('19 天'))
})

test('companionship：超过一个月', () => {
  const r = companionship('2026-11-01', '2026-12-15')
  assert.equal(r.days, 45)
  assert.ok(r.label.includes('个月') || r.label.includes('天'))
})

test('companionship：超过一年', () => {
  const r = companionship('2025-01-01', '2026-01-01')
  assert.ok(r.days >= 366)
  assert.ok(r.label.includes('年'))
})

test('companionship：未来日期返回 0', () => {
  const r = companionship('2026-12-31', '2026-12-07')
  assert.equal(r.days, 0)
  assert.equal(r.label, '还没开始')
})

// ---------- 节点 ----------

test('milestone：第 1 天', () => {
  assert.equal(milestone(1).special, true)
  assert.equal(milestone(1).label, '第一天')
})

test('milestone：第 100 天', () => {
  assert.equal(milestone(100).special, true)
  assert.ok(milestone(100).label.includes('100'))
})

test('milestone：第 200 天', () => {
  assert.equal(milestone(200).special, true)
})

test('milestone：满一年', () => {
  assert.equal(milestone(365).special, true)
  assert.ok(milestone(365).label.includes('一年'))
})

test('milestone：普通日子不特殊', () => {
  assert.equal(milestone(19).special, false)
  assert.equal(milestone(57).special, false)
})

test('milestone：0 或负数不特殊', () => {
  assert.equal(milestone(0).special, false)
  assert.equal(milestone(-5).special, false)
})

// ---------- 周期推算 ----------

test('cyclePhase：经期第 1 天', () => {
  const r = cyclePhase({ anchorYmd: '2026-11-18', cycleLength: 28, periodDays: 5, todayYmd: '2026-11-18' })
  assert.equal(r.phase, 'period')
  assert.equal(r.dayOfCycle, 1)
  assert.ok(r.discomfort.includes('肚子疼'))
})

test('cyclePhase：经期第 5 天', () => {
  const r = cyclePhase({ anchorYmd: '2026-11-18', cycleLength: 28, periodDays: 5, todayYmd: '2026-11-22' })
  assert.equal(r.phase, 'period')
  assert.equal(r.dayOfCycle, 5)
})

test('cyclePhase：经期刚过', () => {
  const r = cyclePhase({ anchorYmd: '2026-11-18', cycleLength: 28, periodDays: 5, todayYmd: '2026-11-24' })
  assert.equal(r.phase, 'post')
})

test('cyclePhase：排卵期', () => {
  const r = cyclePhase({ anchorYmd: '2026-11-18', cycleLength: 28, periodDays: 5, todayYmd: '2026-12-01' })
  assert.equal(r.phase, 'ovulation')
})

test('cyclePhase：黄体期', () => {
  const r = cyclePhase({ anchorYmd: '2026-11-18', cycleLength: 28, periodDays: 5, todayYmd: '2026-12-05' })
  assert.equal(r.phase, 'luteal')
})

test('cyclePhase：经前', () => {
  const r = cyclePhase({ anchorYmd: '2026-11-18', cycleLength: 28, periodDays: 5, todayYmd: '2026-12-14' })
  assert.equal(r.phase, 'premenstrual')
})

test('cyclePhase：下一个周期回到经期', () => {
  const r = cyclePhase({ anchorYmd: '2026-11-18', cycleLength: 28, periodDays: 5, todayYmd: '2026-12-16' })
  assert.equal(r.phase, 'period')
  assert.equal(r.dayOfCycle, 1)
})

test('cyclePhase：没有锚点返回 unknown', () => {
  const r = cyclePhase({ anchorYmd: '', todayYmd: '2026-12-07' })
  assert.equal(r.phase, 'unknown')
})

test('cyclePhase：锚点在未来返回 unknown', () => {
  const r = cyclePhase({ anchorYmd: '2026-12-31', todayYmd: '2026-12-07' })
  assert.equal(r.phase, 'unknown')
})

// ---------- 身体状态 ----------

test('bodyState：都好', () => {
  const r = bodyState({ energy: 80, hunger: 30, bladder: 20 })
  assert.equal(r.level, 'ok')
  assert.equal(r.text, '状态还行')
})

test('bodyState：有点累', () => {
  const r = bodyState({ energy: 35, hunger: 30, bladder: 20 })
  assert.equal(r.level, 'tired')
  assert.ok(r.text.includes('累'))
})

test('bodyState：累到不行', () => {
  const r = bodyState({ energy: 10, hunger: 30, bladder: 20 })
  assert.equal(r.level, 'bad')
  assert.ok(r.text.includes('撑不住'))
})

test('bodyState：饿', () => {
  const r = bodyState({ energy: 80, hunger: 90, bladder: 20 })
  assert.equal(r.level, 'bad')
  assert.ok(r.text.includes('饿'))
})

test('bodyState：憋', () => {
  const r = bodyState({ energy: 80, hunger: 30, bladder: 85 })
  assert.equal(r.level, 'bad')
  assert.ok(r.text.includes('憋'))
})

test('bodyState：多个问题组合', () => {
  const r = bodyState({ energy: 15, hunger: 90, bladder: 85 })
  assert.equal(r.level, 'bad')
  assert.ok(r.text.includes('累'))
  assert.ok(r.text.includes('饿'))
  assert.ok(r.text.includes('憋'))
})

test('bodyState：空输入不炸', () => {
  const r = bodyState({})
  assert.ok(typeof r.level === 'string')
})

// ---------- 记忆文本 ----------

test('bodyMemoryText：组合身体和周期', () => {
  const t = bodyMemoryText({
    body: { level: 'tired', text: '有点累' },
    cycle: { phase: 'period', label: '经期第 2 天', discomfort: '肚子疼' },
    manualDiscomfort: true,
  })
  assert.ok(t.includes('有点累'))
  assert.ok(t.includes('经期第 2 天'))
  assert.ok(t.includes('不舒服'))
})

test('bodyMemoryText：周期 unknown 不写', () => {
  const t = bodyMemoryText({
    body: { level: 'ok', text: '状态还行' },
    cycle: { phase: 'unknown', label: '不知道', discomfort: '' },
  })
  assert.ok(!t.includes('不知道'))
  assert.ok(t.includes('状态还行'))
})

test('bodyMemoryText：什么都没有返回空串', () => {
  assert.equal(bodyMemoryText({}), '')
})

// ---------- 记录判断 ----------

test('worthRecording：第一次记', () => {
  const r = worthRecording({ body: { level: 'ok' } }, null)
  assert.equal(r.write, true)
  assert.ok(r.reason.includes('第一次'))
})

test('worthRecording：和昨天一样不写', () => {
  const r = worthRecording(
    { body: { level: 'ok' }, cycle: { phase: 'luteal', label: '黄体期' } },
    { body: { level: 'ok' }, cycle: { phase: 'luteal', label: '黄体期' } },
  )
  assert.equal(r.write, false)
})

test('worthRecording：周期变了要写', () => {
  const r = worthRecording(
    { body: { level: 'ok' }, cycle: { phase: 'period', label: '经期第 1 天' } },
    { body: { level: 'ok' }, cycle: { phase: 'premenstrual', label: '经前' } },
  )
  assert.equal(r.write, true)
  assert.ok(r.reason.includes('周期'))
})

test('worthRecording：身体状态变了要写', () => {
  const r = worthRecording(
    { body: { level: 'bad' }, cycle: { phase: 'luteal', label: '黄体期' } },
    { body: { level: 'ok' }, cycle: { phase: 'luteal', label: '黄体期' } },
  )
  assert.equal(r.write, true)
  assert.ok(r.reason.includes('状态'))
})

test('worthRecording：不适标记变了要写', () => {
  const r = worthRecording(
    { body: { level: 'ok' }, cycle: { phase: 'luteal', label: '黄体期' }, manualDiscomfort: true },
    { body: { level: 'ok' }, cycle: { phase: 'luteal', label: '黄体期' }, manualDiscomfort: false },
  )
  assert.equal(r.write, true)
  assert.ok(r.reason.includes('不舒服'))
})

test('worthRecording：空输入', () => {
  assert.equal(worthRecording(null, null).write, false)
})

// ---------- 常量 ----------

test('FALLBACK_START：格式正确', () => {
  assert.ok(parseYmd(FALLBACK_START) !== null)
})

test('dayKey：格式', () => {
  assert.equal(dayKey(new Date(2026, 11, 7).getTime()), '2026-12-07')
  assert.match(dayKey(), /^\d{4}-\d{2}-\d{2}$/)
})
