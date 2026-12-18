// 配置冲突自检的纯逻辑单测：时间组比对、主动模块重叠、记忆写入重叠、存储后端。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  MEMORY_WRITERS,
  PROACTIVE_MODULES,
  TIME_GROUPS,
  checkAll,
  checkMemoryWriters,
  checkProactive,
  checkStorageBackend,
  checkTimeGroup,
  getPath,
  isUnset,
  render,
  sameTime,
  summary,
  toHour,
} from '../lib/audit.mjs'

// ---------- 基础工具 ----------

test('getPath：按点路径读值', () => {
  const o = { a: { b: { c: 1 } } }
  assert.equal(getPath(o, 'a.b.c'), 1)
  assert.equal(getPath(o, 'a.b.x'), undefined)
  assert.equal(getPath(o, 'x.y.z'), undefined)
  assert.equal(getPath(null, 'a'), undefined)
})

test('isUnset：认得各种「没设」', () => {
  assert.equal(isUnset(undefined), true)
  assert.equal(isUnset(null), true)
  assert.equal(isUnset(''), true)
  assert.equal(isUnset('  '), true)
  assert.equal(isUnset(-1), true)
  assert.equal(isUnset(0), false)
  assert.equal(isUnset('23:59'), false)
  assert.equal(isUnset(false), false)
})

test('toHour：各种写法归一', () => {
  assert.equal(toHour('23:59'), 0) // 23:59 表示「到当天结束」→ 归 0
  assert.equal(toHour('06:00'), 6)
  assert.equal(toHour('6'), 6)
  assert.equal(toHour(6), 6)
  assert.equal(toHour(24), 0) // 24 和 0 等价
  assert.equal(toHour('24:00'), 0)
  assert.equal(toHour('23:30'), 23) // 23:30 还是 23
  assert.equal(toHour('乱写'), null)
  assert.equal(toHour(-5), null)
  assert.equal(toHour('25:00'), null)
})

test('toHour：23:59 和 24:00 视为同一个「到当天结束」', () => {
  assert.equal(toHour('23:59'), toHour(24))
  assert.equal(toHour('23:59'), toHour('24:00'))
  assert.equal(toHour('23:58'), 23) // 23:58 不算「到结束」
})

test('sameTime：24 和 0 视为相同', () => {
  assert.equal(sameTime('06:00', 6), true)
  assert.equal(sameTime(24, 0), true)
  assert.equal(sameTime('23:59', 24), true) // 都是「到当天结束」
  assert.equal(sameTime('23:58', 23), true) // 23:58 还是 23 点
  // 23:59 表示「到当天结束」，23:00 表示「23 点整」—— 语义不同，不算相同
  assert.equal(sameTime('23:59', '23:00'), false)
  assert.equal(sameTime('06:00', 7), false)
})

// ---------- 时间组比对 ----------

const wakeGroup = TIME_GROUPS.find((g) => g.id === 'wake')

test('checkTimeGroup：全一致时没冲突', () => {
  const cfg = {
    'ext': { 'real-life': { wakeAt: '06:00' } },
    speakUp: { awakeFrom: 6 },
  }
  const r = checkTimeGroup(wakeGroup, cfg)
  assert.equal(r.length, 0)
})

test('checkTimeGroup：6 点和 7 点不一致 → error（主人遇到的那个）', () => {
  const cfg = {
    'ext': { 'real-life': { wakeAt: '06:00' } },
    speakUp: { awakeFrom: 7 },
  }
  const r = checkTimeGroup(wakeGroup, cfg)
  assert.equal(r.length, 1)
  assert.equal(r[0].level, 'error')
  assert.equal(r[0].code, 'wake-mismatch')
  assert.ok(r[0].title.includes('不一致'))
  assert.ok(r[0].detail.includes('06:00'))
  assert.ok(r[0].detail.includes('7'))
})

test('checkTimeGroup：只有没设值的字段时不算冲突', () => {
  const cfg = {
    'ext': { 'real-life': { wakeAt: '06:00' }, purpose: { awakeFrom: -1 }, autotelic: { awakeFrom: '' } },
    speakUp: { awakeFrom: 6 },
  }
  const r = checkTimeGroup(wakeGroup, cfg)
  assert.equal(r.length, 0)
})

test('checkTimeGroup：三个不同值报一次（不是三次）', () => {
  const cfg = {
    'ext': { 'real-life': { wakeAt: '06:00' }, purpose: { awakeFrom: 7 }, autotelic: { awakeFrom: 8 } },
    speakUp: { awakeFrom: 6 },
  }
  const r = checkTimeGroup(wakeGroup, cfg)
  assert.equal(r.length, 1)
  assert.equal(r[0].hours.length, 3)
})

test('checkTimeGroup：值解析不了 → warn', () => {
  const cfg = {
    'ext': { 'real-life': { wakeAt: '乱写的时间' } },
    speakUp: { awakeFrom: 6 },
  }
  const r = checkTimeGroup(wakeGroup, cfg)
  assert.ok(r.some((x) => x.code === 'wake-unparsable'))
})

test('checkTimeGroup：24 和 0 不算冲突', () => {
  const sleepGroup = TIME_GROUPS.find((g) => g.id === 'sleep')
  const cfg = {
    'ext': { 'real-life': { sleepAt: '00:00' } },
    speakUp: { awakeTo: 24 },
  }
  const r = checkTimeGroup(sleepGroup, cfg)
  assert.equal(r.length, 0)
})

// ---------- 主动模块重叠 ----------

test('checkProactive：只开一个时没冲突', () => {
  const cfg = { speakUp: { enabled: true }, ext: { purpose: { enabled: false } } }
  assert.equal(checkProactive(cfg).length, 0)
})

test('checkProactive：开两个 → warn', () => {
  const cfg = {
    speakUp: { enabled: true, maxPerDay: 20 },
    ext: { purpose: { enabled: true } },
  }
  const r = checkProactive(cfg)
  assert.equal(r.length, 1)
  assert.equal(r[0].level, 'warn')
  assert.ok(r[0].title.includes('2 个'))
})

test('checkProactive：开三个 → error', () => {
  const cfg = {
    speakUp: { enabled: true, maxPerDay: 20 },
    ext: {
      purpose: { enabled: true },
      'proactive-fill': { enabled: true, daily: 3 },
    },
  }
  const r = checkProactive(cfg)
  assert.equal(r[0].level, 'error')
  assert.ok(r[0].title.includes('3 个'))
})

test('checkProactive：配额加起来会显示', () => {
  const cfg = {
    speakUp: { enabled: true, maxPerDay: 20 },
    ext: { 'proactive-fill': { enabled: true, daily: 3 } },
  }
  const r = checkProactive(cfg)
  assert.ok(r[0].detail.includes('23 条'))
})

test('checkProactive：全关时没冲突', () => {
  const cfg = {
    speakUp: { enabled: false },
    ext: { purpose: { enabled: false }, 'proactive-fill': { enabled: false } },
  }
  assert.equal(checkProactive(cfg).length, 0)
})

// ---------- 记忆写入重叠 ----------

test('checkMemoryWriters：两个不算，三个才报', () => {
  const two = { memory: { enabled: true }, ext: { 'memory-grade': { enabled: true } } }
  assert.equal(checkMemoryWriters(two).length, 0)

  const three = { memory: { enabled: true }, ext: { 'memory-grade': { enabled: true }, 'history-vault': { enabled: true } } }
  const r = checkMemoryWriters(three)
  assert.equal(r.length, 1)
  assert.equal(r[0].level, 'warn')
})

// ---------- 存储后端 ----------

test('checkStorageBackend：json 存储 → info（memory-grade 那条警告的根因）', () => {
  const cfg = { ext: { 'memory-grade': { storage: 'json' } } }
  const r = checkStorageBackend(cfg)
  assert.equal(r.length, 1)
  assert.equal(r[0].level, 'info')
  assert.ok(r[0].detail.includes('同步'))
})

test('checkStorageBackend：sqlite 不报', () => {
  const cfg = { ext: { 'memory-grade': { storage: 'sqlite' } } }
  assert.equal(checkStorageBackend(cfg).length, 0)
})

test('checkStorageBackend：没配也不报', () => {
  assert.equal(checkStorageBackend({}).length, 0)
})

// ---------- 全套 ----------

test('checkAll：真实场景（6 点 vs 7 点 + 三个主动模块 + json 存储）', () => {
  const cfg = {
    'ext': {
      'real-life': { wakeAt: '06:00', sleepAt: '23:59' },
      purpose: { enabled: true },
      'proactive-fill': { enabled: true, daily: 3 },
      'memory-grade': { storage: 'json' },
    },
    speakUp: { enabled: true, awakeFrom: 7, awakeTo: 24, maxPerDay: 20 },
  }
  const r = checkAll(cfg)
  assert.equal(r.ok, false) // 有 error
  assert.ok(r.errors.some((x) => x.code === 'wake-mismatch'))
  // 三个主动模块（speakUp + purpose + proactive-fill）同时开 → error
  assert.ok(r.errors.some((x) => x.code === 'proactive-overlap'))
  assert.ok(r.infos.some((x) => x.code === 'storage-json'))
})

test('checkAll：两个主动模块只算 warn', () => {
  const cfg = {
    'ext': { 'real-life': { wakeAt: '06:00' }, purpose: { enabled: true } },
    speakUp: { enabled: true, awakeFrom: 6, maxPerDay: 20 },
  }
  const r = checkAll(cfg)
  assert.ok(r.warnings.some((x) => x.code === 'proactive-overlap'))
  assert.equal(r.errors.length, 0)
})

test('checkAll：干净配置返回 ok', () => {
  const cfg = {
    'ext': { 'real-life': { wakeAt: '06:00' }, purpose: { enabled: false } },
    speakUp: { enabled: true, awakeFrom: 6 },
  }
  const r = checkAll(cfg)
  assert.equal(r.ok, true)
  assert.equal(r.errors.length, 0)
})

test('checkAll：空配置不炸', () => {
  const r = checkAll({})
  assert.equal(r.ok, true)
  assert.equal(r.total, 0)
})

// ---------- 渲染 ----------

test('render：没冲突时一句话', () => {
  assert.equal(render({ total: 0 }), '没发现冲突。')
  assert.equal(render(null), '没发现冲突。')
})

test('render：按级别分组', () => {
  const r = checkAll({
    'ext': { 'real-life': { wakeAt: '06:00' } },
    speakUp: { awakeFrom: 7 },
  })
  const t = render(r)
  assert.ok(t.includes('要修'))
  assert.ok(t.includes('不一致'))
})

test('summary：拼成一句话', () => {
  const r = { errors: [1], warnings: [1, 2], infos: [], total: 3 }
  assert.equal(summary(r), '1 个要修、2 个留意')
  assert.equal(summary({ errors: [], warnings: [], infos: [], total: 0 }), '没有冲突')
})

// ---------- 规则表完整性 ----------

test('TIME_GROUPS：两个组，字段都有 path/label/kind', () => {
  assert.equal(TIME_GROUPS.length, 2)
  for (const g of TIME_GROUPS) {
    assert.ok(g.id && g.label)
    for (const f of g.fields) {
      assert.ok(f.path && f.label && f.kind, `${g.id}/${f.path}`)
    }
  }
})

test('PROACTIVE_MODULES / MEMORY_WRITERS：字段完整', () => {
  for (const m of PROACTIVE_MODULES) assert.ok(m.path && m.label, m.path)
  for (const m of MEMORY_WRITERS) assert.ok(m.path && m.label, m.path)
})
