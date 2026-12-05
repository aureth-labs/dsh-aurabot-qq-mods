// 设置管家的纯逻辑单测：保护名单、密钥过滤、类型校验、配置路径。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  INFRA_PROTECTED,
  PROTECTED,
  buildConfigPatch,
  catalog,
  coerce,
  currentSettings,
  currentSettingsSafe,
  denyReason,
  isSecretKey,
  isWritable,
  schemaOf,
  stripSecrets,
  typeOf,
  validatePatch,
} from '../lib/guard.mjs'

// ---------- 保护名单 ----------

test('isWritable：三个保护模块不许改', () => {
  for (const id of PROTECTED) {
    assert.equal(isWritable(id), false, id)
    assert.ok(denyReason(id).includes('保护名单'), id)
  }
})

test('isWritable：基础设施项不许改', () => {
  for (const id of INFRA_PROTECTED) {
    assert.equal(isWritable(id), false, id)
    assert.ok(denyReason(id).includes('基础设置'), id)
  }
})

test('isWritable：普通模块可以改', () => {
  for (const id of ['idle-paint', 'minigame', 'livin', 'bili-dynamic', 'real-life', 'rss-reader']) {
    assert.equal(isWritable(id), true, id)
    assert.equal(denyReason(id), '', id)
  }
})

test('isWritable：空 id 不行', () => {
  assert.equal(isWritable(''), false)
  assert.equal(isWritable(null), false)
})

// ---------- 密钥过滤 ----------

test('isSecretKey：认得各种写法', () => {
  for (const k of ['apiKey', 'apikey', 'api_key', 'cookie', 'token', 'secret', 'password', 'authorization', 'bearer', 'credential', 'privateKey']) {
    assert.equal(isSecretKey(k), true, k)
  }
})

test('isSecretKey：普通字段不误判', () => {
  for (const k of ['enabled', 'maxLines', 'modePrivate', 'recallCount', 'tokenizer', 'cookiesEnabled']) {
    assert.equal(isSecretKey(k), false, k)
  }
})

test('stripSecrets：递归替换密钥字段', () => {
  const input = {
    enabled: true,
    apiKey: 'sk-secret',
    nested: { token: 'abc', normal: 1 },
    list: [{ cookie: 'x', n: 2 }],
  }
  const out = stripSecrets(input)
  assert.equal(out.enabled, true)
  assert.equal(out.apiKey, '[已隐藏]')
  assert.equal(out.nested.token, '[已隐藏]')
  assert.equal(out.nested.normal, 1)
  assert.equal(out.list[0].cookie, '[已隐藏]')
  assert.equal(out.list[0].n, 2)
})

test('stripSecrets：深层嵌套有上限，不爆栈', () => {
  let deep = { v: 1 }
  for (let i = 0; i < 20; i++) deep = { child: deep }
  const out = stripSecrets(deep)
  assert.ok(JSON.stringify(out).includes('过深'))
})

// ---------- 读取路径 ----------

test('currentSettings：ext 优先，缺了看顶层', () => {
  const cfg = {
    ext: { 'idle-paint': { enabled: true, idleMinutes: 40 } },
    memory: { enabled: true, recallCount: 6 },
  }
  assert.deepEqual(currentSettings('idle-paint', cfg), { enabled: true, idleMinutes: 40 })
  // memory 在顶层
  assert.deepEqual(currentSettings('memory', cfg), { enabled: true, recallCount: 6 })
})

test('currentSettings：ext 和顶层都有时合并，ext 覆盖', () => {
  const cfg = { ext: { voice: { timeout: 60 } }, voice: { apiKey: 'x', timeout: 30 } }
  const s = currentSettings('voice', cfg)
  assert.equal(s.timeout, 60) // ext 优先
  assert.equal(s.apiKey, 'x') // 顶层补上
})

test('currentSettings：都不存在时返回空对象', () => {
  assert.deepEqual(currentSettings('nope', {}), {})
})

test('currentSettingsSafe：把密钥挡掉', () => {
  const cfg = { ext: { 'smart-search': { tavilyApiKey: 'tvly-x', enabled: true } } }
  const s = currentSettingsSafe('smart-search', cfg)
  assert.equal(s.tavilyApiKey, '[已隐藏]')
  assert.equal(s.enabled, true)
})

// ---------- 类型 ----------

test('typeOf：基本类型', () => {
  assert.equal(typeOf(true), 'boolean')
  assert.equal(typeOf(1), 'number')
  assert.equal(typeOf('a'), 'string')
  assert.equal(typeOf([]), 'array')
  assert.equal(typeOf({}), 'object')
  assert.equal(typeOf(null), 'unknown')
})

test('coerce：按现有值类型转换', () => {
  assert.deepEqual(coerce(null, 'true', false), { value: true })
  assert.deepEqual(coerce(null, '0', true), { value: false })
  assert.deepEqual(coerce(null, '42', 10), { value: 42 })
  assert.deepEqual(coerce(null, 'abc', 'x'), { value: 'abc' })
  assert.deepEqual(coerce(null, 'a,b', []), { value: ['a', 'b'] })
})

test('coerce：类型不对要报错', () => {
  assert.ok(coerce(null, 'maybe', true).error)
  assert.ok(coerce(null, 'abc', 1).error)
  assert.ok(coerce(null, { a: 1 }, {}).error) // 嵌套对象不许整体改
})

test('coerce：有声明时按声明校验范围', () => {
  const decl = { type: 'number', min: 1, max: 10 }
  assert.deepEqual(coerce(decl, 5, undefined), { value: 5 })
  assert.ok(coerce(decl, 0, undefined).error)
  assert.ok(coerce(decl, 99, undefined).error)
})

test('coerce：select 只认列出的选项', () => {
  const decl = { type: 'select', options: [{ value: 'light' }, { value: 'normal' }] }
  assert.deepEqual(coerce(decl, 'normal', undefined), { value: 'normal' })
  assert.ok(coerce(decl, 'weird', undefined).error)
})

test('coerce：password 一律拒绝', () => {
  assert.ok(coerce({ type: 'password' }, 'x', undefined).error)
})

// ---------- 修改校验 ----------

test('validatePatch：保护模块直接拒绝', () => {
  const r = validatePatch('memory', { recallCount: 10 }, { recallCount: 6 })
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('保护名单'))
})

test('validatePatch：密钥字段拒绝', () => {
  const r = validatePatch('smart-search', { tavilyApiKey: 'x' }, { tavilyApiKey: 'old', enabled: true })
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('敏感字段'))
})

test('validatePatch：不存在的键拒绝，并列出可用的', () => {
  const r = validatePatch('idle-paint', { notAKey: 1 }, { enabled: true, idleMinutes: 40 })
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('notAKey'))
  assert.ok(r.error.includes('enabled'))
})

test('validatePatch：类型对得上就通过', () => {
  const r = validatePatch('idle-paint', { idleMinutes: 60, enabled: false }, { enabled: true, idleMinutes: 40 })
  assert.equal(r.ok, true)
  assert.deepEqual(r.clean, { idleMinutes: 60, enabled: false })
})

test('validatePatch：类型对不上拒绝', () => {
  const r = validatePatch('idle-paint', { idleMinutes: 'abc' }, { idleMinutes: 40 })
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('数字'))
})

test('validatePatch：空补丁拒绝', () => {
  assert.equal(validatePatch('idle-paint', {}, {}).ok, false)
  assert.equal(validatePatch('idle-paint', null, {}).ok, false)
  assert.equal(validatePatch('idle-paint', [], {}).ok, false)
})

test('validatePatch：声明里有的键，即使当前没有也允许', () => {
  const schema = [{ key: 'newField', type: 'switch', label: '新开关' }]
  const r = validatePatch('idle-paint', { newField: true }, {}, schema)
  assert.equal(r.ok, true)
  assert.deepEqual(r.clean, { newField: true })
})

// ---------- 写回路径 ----------

test('buildConfigPatch：统一写 ext', () => {
  const p = buildConfigPatch('idle-paint', { idleMinutes: 60 }, { ext: { 'idle-paint': { enabled: true } } })
  assert.deepEqual(p, { ext: { 'idle-paint': { enabled: true, idleMinutes: 60 } } })
})

test('buildConfigPatch：模块原本不存在时新建', () => {
  const p = buildConfigPatch('brand-new', { x: 1 }, {})
  assert.deepEqual(p, { ext: { 'brand-new': { x: 1 } } })
})

// ---------- 清单 ----------

test('catalog：分成可改和锁住两组', () => {
  const status = [
    { id: 'idle-paint', name: '闲置画画', enabled: true, running: 'user' },
    { id: 'memory', name: '记忆', enabled: true, running: 'builtin', builtin: true },
    { id: 'security', name: '安全', enabled: true },
  ]
  const cfg = { ext: { 'idle-paint': { enabled: true, idleMinutes: 40 } } }
  const { writable, locked } = catalog(status, cfg)
  assert.deepEqual(writable.map((m) => m.id), ['idle-paint'])
  assert.deepEqual(locked.map((m) => m.id), ['memory', 'security'])
  assert.ok(locked[0].reason.includes('保护名单'))
  assert.ok(locked[1].reason.includes('基础设置'))
})

test('catalog：空输入不炸', () => {
  assert.deepEqual(catalog(null, {}), { writable: [], locked: [] })
  assert.deepEqual(catalog([], {}), { writable: [], locked: [] })
})

test('schemaOf：从 status 里取设置声明', () => {
  const status = [{ id: 'x', settings: [{ key: 'a', type: 'switch' }] }]
  assert.equal(schemaOf(status, 'x').length, 1)
  assert.deepEqual(schemaOf(status, 'nope'), [])
  assert.deepEqual(schemaOf(null, 'x'), [])
})
