import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyMessage, accountLine, dailyReportText } from '../lib/rules.mjs'

test('签到请求：直接说、带斜杠、明确请求都认', () => {
  for (const text of ['签到', ' 签到 ', '/签到', '／签到', '米游社签到', '/米游社签到', 'mys签到', '原神签到', '崩铁签到', '绝区零签到', '未定签到', '星布谷地签到']) {
    assert.equal(classifyMessage(text), 'sign', `应识别为签到：${text}`)
  }
  for (const text of ['帮我签到', '给我签到', '能不能帮我签到', '可以帮我签到吗', '帮我补个签到', '可以给我签到吗', '麻烦签到']) {
    assert.equal(classifyMessage(text), 'sign', `应识别为签到请求：${text}`)
  }
})

test('绑定请求：只认绑定米游社', () => {
  for (const text of ['绑定米游社', '/绑定米游社', '米游社绑定', '帮我绑定米游社', '麻烦给我绑定米游社']) {
    assert.equal(classifyMessage(text), 'bind', `应识别为绑定：${text}`)
  }
})

test('普通聊天不误伤：模糊的、过去式的、聊到签到的不接管', () => {
  for (const text of ['', '你好', '今天天气不错', '我签到过了', '签到的事情明天再说', '签到了吗', '绑定', '可以签到吗', '能不能签到', '签到吗', '你签到没']) {
    assert.equal(classifyMessage(text), null, `不该识别：${text}`)
  }
})

test('结果一行：已签 / 新签 / 失败 / 昵称回落', () => {
  assert.equal(
    accountLine('123', [
      { game: '原神', ok: true, already: false },
      { game: '崩铁', ok: true, already: true },
      { game: '绝区零', ok: false, message: '未登录' },
    ], '小鲸鱼'),
    '小鲸鱼(123)：原神✓ 崩铁今天已签 绝区零✗(未登录)',
  )
  assert.equal(accountLine('123', [{ game: '原神', nickname: '旅行者', ok: true, already: true }], ''), '旅行者(123)：原神今天已签')
  assert.equal(accountLine('123', [], ''), '123(123)：没有可签的角色')
})

test('每日汇总：一条消息里放表头 + 每个账号一行，失败账号带原因', () => {
  const when = new Date(2026, 11, 23, 8, 0)
  const text = dailyReportText([
    { qq: '1', ok: 2, total: 2, items: [{ game: '原神', nickname: '甲', ok: true, already: false }, { game: '崩铁', nickname: '甲', ok: true, already: true }] },
    { qq: '2', ok: 1, total: 2, items: [{ game: '原神', nickname: '乙', ok: true, already: false }, { game: '崩铁', nickname: '乙', ok: false, message: '未登录' }] },
    { qq: '3', ok: 0, total: 0, error: '网络不通', items: [] },
  ], when)
  assert.equal(text, [
    '米游社签到（12-23 08:00）：3 个账号，3/4 个游戏签好',
    '甲(1)：原神✓ 崩铁今天已签',
    '乙(2)：原神✓ 崩铁✗(未登录)',
    '3：网络不通',
  ].join('\n'))
  assert.equal(text.split('\n').length, 4, '整条汇总只有 4 行，不该再多拆')
})
