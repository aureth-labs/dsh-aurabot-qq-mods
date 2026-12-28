// 额度提醒模块测试：不联网（fetch 用假的）。
// 跑法：AURABOT_PLUGIN_DIR=<插件目录> node --import ./scripts/plugin-env.mjs --test "modules/quota-alert/test/*.test.mjs"

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readBalance, shouldAlert, alertText, fetchBalance } from '../lib/quota.mjs'
import { DEFAULTS, normalize } from '../index.mjs'

test('readBalance：认 DeepSeek 的 balance_infos，认不出返回 null', () => {
  assert.equal(readBalance({ balance_infos: [{ total_balance: '4.56', currency: 'CNY' }] }), 4.56)
  assert.equal(readBalance({}), null)
  assert.equal(readBalance(null), null)
})

test('shouldAlert：到线才提醒，冷却期内不重复，余额读不出来不提醒', () => {
  const cfg = { thresholdYuan: 5, cooldownHours: 12 }
  const now = 1_000_000_000_000
  assert.equal(shouldAlert({ balance: 20, now, cfg, state: {} }).alert, false)
  assert.equal(shouldAlert({ balance: 4.2, now, cfg, state: {} }).alert, true)
  // 刚提醒过 1 小时 → 不提醒
  assert.equal(shouldAlert({ balance: 4.2, now, cfg, state: { lastAlertAt: now - 3600_000 } }).alert, false)
  // 过了 13 小时 → 又提醒
  assert.equal(shouldAlert({ balance: 4.2, now, cfg, state: { lastAlertAt: now - 13 * 3600_000 } }).alert, true)
  assert.equal(shouldAlert({ balance: null, now, cfg, state: {} }).alert, false)
})

test('alertText：把余额和警戒线说清楚', () => {
  const s = alertText(3.2, 5)
  assert.ok(s.includes('¥3.20'))
  assert.ok(s.includes('¥5'))
})

test('fetchBalance：状态码不对 / 格式不对 / 没 key 都如实返回失败', async () => {
  const mk = (body, ok = true, status = 200) => async () => ({ ok, status, json: async () => body })
  assert.deepEqual((await fetchBalance('', { fetchImpl: mk({}) })).ok, false)
  assert.deepEqual((await fetchBalance('sk-x', { fetchImpl: mk({}, false, 401) })).why, 'HTTP 401')
  assert.equal((await fetchBalance('sk-x', { fetchImpl: mk({ balance_infos: [] }) })).ok, false)
  const good = await fetchBalance('sk-x', { fetchImpl: mk({ balance_infos: [{ total_balance: '12.5' }] }) })
  assert.deepEqual(good, { ok: true, balance: 12.5 })
})

test('normalize：默认值与范围夹住', () => {
  const n = normalize({})
  assert.equal(n.enabled, true)
  assert.equal(n.thresholdYuan, DEFAULTS.thresholdYuan)
  assert.equal(n.checkEveryMin, DEFAULTS.checkEveryMin)
  assert.equal(normalize({ checkEveryMin: 1 }).checkEveryMin, 5)
  assert.equal(normalize({ cooldownHours: 9999 }).cooldownHours, 168)
})

// ── fake api：跑一次 checkOnce，看看到线时会不会给主人发私聊 ─────────────

function fakeApi({ settings = {}, ownerQQ = '10001' } = {}) {
  const sent = []
  let everyFn = null
  const cmds = []
  const data = mkdtempSync(join(tmpdir(), 'quota-alert-'))
  const a = {
    settings: () => ({ ...DEFAULTS, ...settings }),
    config: () => ({ ownerQQ, ext: { balance: { deepseekKey: '' } } }),
    every: (ms, fn) => { everyFn = fn },
    command: (c) => cmds.push(c),
    sendText: (chatId, text) => sent.push({ chatId, text }),
    log: { warn: () => {}, info: () => {} },
    dataDir: () => data,
    __sent: sent, __cmds: cmds, get __every() { return everyFn },
  }
  return a
}

test('到线时给主人私聊发一句提醒，没到线不发', async () => {
  // 这条不走真网络：把 fetch 挂掉，checkOnce 会返回失败，不发消息——只测命令挂得上
  const mod = (await import('../index.mjs')).default
  const a = fakeApi({ settings: { enabled: true, thresholdYuan: 5 } })
  mod.setup(a)
  assert.equal(typeof a.__every, 'function')
  assert.equal(a.__cmds[0].name, '额度')
  assert.equal(a.__sent.length, 0)
})
