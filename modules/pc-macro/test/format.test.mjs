// format.test.mjs —— 聊天里给人看的文字
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countKinds, describeMacro, formatDuration, formatTime, listLine, stepCount } from '../lib/format.mjs'

test('时长格式', () => {
  assert.equal(formatDuration(0), '0.0 秒')
  assert.equal(formatDuration(1234), '1.2 秒')
  assert.equal(formatDuration(65_000), '1 分 05 秒')
  assert.equal(formatDuration(-5), '0.0 秒')
  assert.equal(formatDuration('abc'), '0.0 秒')
})

test('时间格式：当年不带年份', () => {
  const now = new Date()
  const thisYear = new Date(now.getFullYear(), 0, 5, 8, 7).getTime()
  assert.match(formatTime(thisYear), /^01-05 08:07$/)
  assert.equal(formatTime(0), '')
})

test('统计点击 / 按键 / 滚轮 / 移动', () => {
  const stats = countKinds([
    { e: 'kd' },
    { e: 'ku' },
    { e: 'md' },
    { e: 'mu' },
    { e: 'rd' },
    { e: 'ru' },
    { e: 'wu' },
    { e: 'mm' },
  ])
  assert.deepEqual(stats, { keys: 1, clicks: 2, wheels: 1, moves: 1 })
})

test('步数既吃数组也吃数字', () => {
  assert.equal(stepCount([{ e: 'kd' }, { e: 'ku' }]), 2)
  assert.equal(stepCount(7), 7)
  assert.equal(stepCount(0), 0)
  assert.equal(stepCount(undefined), 0)
})

test('概览里两种 steps 形态都不炸', () => {
  const withArray = describeMacro({
    name: '签到',
    steps: [{ e: 'md' }, { e: 'mu' }],
    durationMs: 2000,
    fg: 'WeChat',
    createdAt: 1_700_000_000_000,
    runs: 2,
    confirmedAt: 0,
  })
  assert.match(withArray, /2 步/)
  assert.match(withArray, /WeChat/)
  assert.match(withArray, /点击 1 次/)
  assert.match(withArray, /没确认|还没确认/)

  const withCount = describeMacro({ name: 'x', steps: 5, durationMs: 1000 })
  assert.match(withCount, /5 步/)
})

test('列表一行：未确认会标出来', () => {
  const line = listLine({ name: '上班签到', steps: 12, durationMs: 3400, confirmedAt: 0 }, 3)
  assert.match(line, /^3\. 上班签到（未确认）/)
  assert.match(line, /12 步/)
  const confirmed = listLine({ name: 'a', steps: 1, durationMs: 1, confirmedAt: 123 }, 1)
  assert.doesNotMatch(confirmed, /未确认/)
})
