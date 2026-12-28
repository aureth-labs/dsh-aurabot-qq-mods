import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULTS, SETTINGS, normalizeSettings, whitelistIds, isWhitelisted } from '../lib/settings.mjs'

test('白名单默认是空的：谁都不在白名单里', () => {
  assert.equal(DEFAULTS.whitelist, '')
  const s = normalizeSettings({})
  assert.equal(s.whitelist, '')
  assert.equal(isWhitelisted(s, '20002'), false)
  assert.equal(isWhitelisted(s, ''), false)
})

test('whitelistIds：换行 / 逗号 / 顿号 / 分号 / 空格都能分隔，只留数字', () => {
  const ids = whitelistIds('20002\n30003, 40004、50005；60006 70007\n\n不是号码 abc 20002')
  assert.deepEqual([...ids].sort(), ['20002', '30003', '40004', '50005', '60006', '70007'])
})

test('isWhitelisted 按 QQ 号精确匹配，不做子串', () => {
  const s = { whitelist: '20002\n30003' }
  assert.equal(isWhitelisted(s, '20002'), true)
  assert.equal(isWhitelisted(s, 20002), true)
  assert.equal(isWhitelisted(s, '2000'), false)
  assert.equal(isWhitelisted(s, '99999'), false)
})

test('设置页里有 whitelist 这个 textarea，且默认值有说明', () => {
  const item = SETTINGS.find((x) => x.key === 'whitelist')
  assert.equal(item?.type, 'textarea')
  assert.ok(item.label.includes('白名单'))
  assert.ok(item.hint.includes('留空'))
  assert.ok(Object.prototype.hasOwnProperty.call(DEFAULTS, 'whitelist'))
})

test('normalizeSettings 保留 whitelist 原文，不管它填的是什么', () => {
  const s = normalizeSettings({ whitelist: ' 20002,\n30003 ' })
  assert.equal(s.whitelist, ' 20002,\n30003 ')
  assert.equal(s.port, 18080)
})
