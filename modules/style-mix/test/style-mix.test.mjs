// 双平台风格融合模块测试：不打网络、不写文件。
// 跑法：AURABOT_PLUGIN_DIR=<插件目录> node --import ./scripts/plugin-env.mjs --test "modules/style-mix/test/*.test.mjs"

import test from 'node:test'
import assert from 'node:assert/strict'
import mod, { DEFAULTS, normalize, covers, buildRule, summary } from '../index.mjs'

test('normalize：缺省补默认；scope 非法回落 all；enabled 只有显式 false 才算关', () => {
  const a = normalize({})
  assert.equal(a.enabled, true)
  assert.equal(a.scope, 'all')
  assert.equal(a.qqStyle, DEFAULTS.qqStyle)
  assert.equal(normalize({ scope: '乱写' }).scope, 'all')
  assert.equal(normalize({ enabled: false }).enabled, false)
})

test('normalize：单个字段最多 2000 字，超了截断', () => {
  const long = '甲'.repeat(5000)
  const s = normalize({ qqStyle: long })
  assert.equal(s.qqStyle.length, 2000)
})

test('covers：all 全管、private 只管私聊、social 只管群聊和别人', () => {
  assert.equal(covers('all', 'private'), true)
  assert.equal(covers('all', 'social'), true)
  assert.equal(covers('private', 'social'), false)
  assert.equal(covers('social', 'private'), false)
  assert.equal(covers('social', 'social'), true)
})

test('buildRule：开着时有 QQ 口吻、抖音口吻、怎么掺和示例', () => {
  const r = buildRule(DEFAULTS, 'private')
  assert.ok(r.includes('说话风格'))
  assert.ok(r.includes(DEFAULTS.qqStyle))
  assert.ok(r.includes(DEFAULTS.douyinStyle))
  assert.ok(r.includes('怎么掺'))
  assert.ok(r.includes('- 吃没吃 别又拿面包糊弄'))
})

test('buildRule：关了就返回空串；scope 不管这种聊天也返回空串', () => {
  assert.equal(buildRule({ ...DEFAULTS, enabled: false }, 'private'), '')
  assert.equal(buildRule({ ...DEFAULTS, scope: 'private' }, 'social'), '')
  assert.ok(buildRule({ ...DEFAULTS, scope: 'private' }, 'private'))
})

test('buildRule：全空的档案不注入空壳规则', () => {
  const empty = { enabled: true, scope: 'all', qqStyle: '', douyinStyle: '', mixRule: '', examples: '' }
  assert.equal(buildRule(empty, 'private'), '')
})

test('summary：有开关状态、两边口吻和例子条数', () => {
  const t = summary(DEFAULTS, { note: '（测试）' })
  assert.ok(t.includes('开着'))
  assert.ok(t.includes('QQ：'))
  assert.ok(t.includes('例子：4 条'))
  assert.ok(t.includes('（测试）'))
})

// ── fake api ────────────────────────────────────────────────

function fakeApi(initial = {}) {
  let store = { ...mod.defaults, ...initial }
  const handlers = { rules: [], commands: [] }
  const api = {
    id: 'style-mix',
    settings: () => ({ ...store }),
    saveSettings: (patch) => { store = { ...store, ...patch } },
    config: () => ({ enabled: true, dryRun: false, ownerName: '测试主人' }),
    rule: (fn) => { handlers.rules.push(fn) },
    command: (c) => { handlers.commands.push(c) },
    __handlers: handlers,
    __store: () => store,
  }
  return api
}

test('setup：rule 跟着设置走，/风格 关 之后就不注入了', () => {
  const api = fakeApi()
  mod.setup(api)
  const rule = api.__handlers.rules[0]
  assert.ok(rule('private').includes('说话风格'))
  const cmd = api.__handlers.commands[0]
  assert.equal(cmd.name, '风格')
  const out = cmd.run('关')
  assert.ok(out.includes('关'))
  assert.equal(api.__store().enabled, false)
  assert.equal(rule('private'), '')
})

test('setup：/风格 看 有摘要；/风格 重置 恢复默认', () => {
  const api = fakeApi({ qqStyle: '改过的', enabled: false })
  mod.setup(api)
  const cmd = api.__handlers.commands[0]
  const look = cmd.run('')
  assert.ok(look.includes('改过的'))
  assert.ok(look.includes('测试主人'))
  cmd.run('重置')
  assert.equal(api.__store().qqStyle, DEFAULTS.qqStyle)
  assert.equal(api.__store().enabled, true)
})
