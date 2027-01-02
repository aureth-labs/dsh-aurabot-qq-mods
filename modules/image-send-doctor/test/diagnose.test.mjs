import test from 'node:test'
import assert from 'node:assert/strict'

import {
  attemptFromSend,
  describeImageFile,
  diagnose,
  renderText,
  summarizeOutbound,
} from '../lib/diagnose.mjs'

const T0 = new Date(2027, 0, 2, 18, 0, 0).getTime()
const ev = (category, dt, text, extra = {}) => ({ t: T0 + dt, time: '18:00:00', level: 'info', area: 'imagegen', text, category, ...extra })
const at = (dt, extra = {}) => ({ t: T0 + dt, chatId: 'private:1', note: '[生图] 测试', images: ['base64(10KB)'], count: 1, source: 'imagegen', ...extra })

test('发送失败是最新事件 → send-failed，且提示不会自动补发', () => {
  const report = diagnose({
    events: [
      ev('generated', -20000, '本地画好了一张图（10KB，5s）：x'),
      ev('saved', -18000, '生图已存盘：C:\\a\\x.png', { path: 'C:\\a\\x.png' }),
      ev('send-failed', -1000, '发到 private:1 失败，且无法入队（媒体消息不放进补发队列）：文件消息缺少参数', { reason: 'unqueueable' }),
    ],
    attempts: [at(-17000)],
    gateway: 'connected',
    now: T0,
    minutes: 30,
  })
  assert.equal(report.verdict.code, 'send-failed')
  assert.match(report.verdict.advice, /不会自动进补发队列/)
  assert.equal(report.verdict.eventT, T0 - 1000)
  assert.equal(report.stats.failures, 1)
  const text = renderText(report)
  assert.match(text, /【生图发送医生】/)
  assert.match(text, /结论：发送阶段失败/)
  assert.match(text, /发送动作（1 次）/)
})

test('生成+存盘+发送动作、无失败 → submitted', () => {
  const report = diagnose({
    events: [
      ev('generated', -30000, '本地画好了一张图'),
      ev('saved', -28000, '生图已存盘：x.png'),
    ],
    attempts: [at(-27000)],
    gateway: 'connected',
    now: T0,
    minutes: 30,
  })
  assert.equal(report.verdict.code, 'submitted')
  assert.equal(report.stats.saved, 1)
  assert.equal(report.stats.attempts, 1)
})

test('存盘了但网关断开 → gateway-down；网关正常但没发送动作 → saved-no-attempt', () => {
  const events = [ev('saved', -20000, '生图已存盘：x.png')]
  assert.equal(diagnose({ events, attempts: [], gateway: 'disconnected', now: T0, minutes: 30 }).verdict.code, 'gateway-down')
  assert.equal(diagnose({ events, attempts: [], gateway: 'connected', now: T0, minutes: 30 }).verdict.code, 'saved-no-attempt')
})

test('各失败类别与未知情况', () => {
  const one = (category, text = '出错', extra = {}) =>
    diagnose({ events: [ev(category, -1000, text, extra)], attempts: [], gateway: 'connected', now: T0, minutes: 30 }).verdict
  assert.equal(one('send-uncertain', '发送结果不确定，可能已经发出去了').code, 'send-uncertain')
  assert.match(one('send-uncertain', '发送结果不确定').advice, /别立刻重发/)
  assert.equal(one('send-queued', '已排队补发').code, 'send-queued')
  assert.equal(one('policy-blocked', '出站被策略拦下').code, 'policy-blocked')
  assert.equal(one('gen-failed', '生图失败：超时').code, 'gen-failed')
  const none = diagnose({ events: [], attempts: [], gateway: 'connected', now: T0, minutes: 30 }).verdict
  assert.equal(none.code, 'none')
  assert.match(none.title, /最近 30 分钟/)
})

test('时间窗口过滤 + 网关事件兜底', () => {
  const old = ev('send-failed', -60 * 60 * 1000, '发到 private:1 失败')
  const report = diagnose({
    events: [old, ev('gateway', -1000, 'QQ 网关：stopped', { gateway: 'stopped' })],
    attempts: [],
    gateway: 'unknown',
    now: T0,
    minutes: 30,
  })
  assert.equal(report.gateway, 'stopped')
  assert.equal(report.verdict.code, 'none')
})

test('图片来源只留短描述，不留 base64 和完整路径', () => {
  const big = 'base64://' + 'A'.repeat(4000)
  assert.match(describeImageFile(big), /^base64\(\d+KB\)$/)
  assert.equal(describeImageFile('file:///C:/Users/T/secret/name.png'), 'file:name.png')
  assert.equal(describeImageFile('https://cdn.example.com/a/b.png?x=1'), 'url:cdn.example.com')
  assert.equal(describeImageFile('C:\\Users\\T\\secret\\name.png'), 'path:name.png')

  const segs = [{ type: 'text', data: { text: 'hi' } }, { type: 'image', data: { file: big } }]
  assert.deepEqual(summarizeOutbound(segs), ['base64(3KB)'])

  const attempt = attemptFromSend(segs, { chatId: 'private:1', note: '[生图] 一只猫' }, T0)
  assert.equal(attempt.source, 'imagegen')
  assert.equal(attempt.count, 1)
  assert.equal(attempt.images[0], 'base64(3KB)')
  assert.equal(JSON.stringify(attempt).includes('AAAA'), false)

  assert.equal(attemptFromSend(segs, { chatId: 'private:1', note: '[表情] 开心' }, T0), null)
  assert.equal(attemptFromSend([{ type: 'text', data: { text: 'hi' } }], { chatId: 'private:1' }, T0), null)
})
