// store.test.mjs —— 宏的校验与存取（不碰键鼠、不碰 PowerShell）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_STEPS,
  createStore,
  isValidName,
  parseRecording,
  sanitizeStep,
  sanitizeSteps,
} from '../lib/store.mjs'

test('宏名只收安全字符', () => {
  assert.equal(isValidName('上班签到'), true)
  assert.equal(isValidName('morning_run-1'), true)
  assert.equal(isValidName(''), false)
  assert.equal(isValidName('带 空格'), false)
  assert.equal(isValidName('a/b'), false)
  assert.equal(isValidName('x'.repeat(25)), false)
})

test('单步校验：事件名白名单 + 数字范围', () => {
  assert.deepEqual(sanitizeStep({ e: 'kd', t: 10, vk: 65 }), { e: 'kd', t: 10, vk: 65 })
  assert.deepEqual(sanitizeStep({ e: 'md', t: 20, x: 100, y: 200 }), { e: 'md', t: 20, x: 100, y: 200 })
  assert.deepEqual(sanitizeStep({ e: 'wu', t: 30, x: 1, y: 2, d: -120 }), { e: 'wu', t: 30, x: 1, y: 2, d: -120 })

  assert.equal(sanitizeStep({ e: 'exec', t: 1 }), null, '不认识的事件要丢掉')
  assert.equal(sanitizeStep({ e: 'kd', t: 1, vk: 0 }), null, 'vk 不能是 0')
  assert.equal(sanitizeStep({ e: 'kd', t: 1, vk: 999 }), null, 'vk 超过 255')
  assert.equal(sanitizeStep({ e: 'md', t: -1, x: 1, y: 2 }), null, '时间不能是负数')
  assert.equal(sanitizeStep({ e: 'md', t: 1, x: 1 }), null, '缺坐标要丢掉')
  assert.equal(sanitizeStep({ e: 'wu', t: 1, x: 1, y: 2 }), null, '滚轮没有 delta')
  assert.equal(sanitizeStep(null), null)
})

test('事件队列：丢弃坏的、时间单调、超过上限截断', () => {
  const steps = sanitizeSteps([
    { e: 'kd', t: 50, vk: 65 },
    { e: 'bad', t: 60 },
    { e: 'ku', t: 40, vk: 65 }, // 时间倒退 → 拉齐到 50
    { e: 'md', t: 70, x: 10, y: 20 },
  ])
  assert.deepEqual(
    steps.map((s) => s.t),
    [50, 50, 70],
  )

  const many = Array.from({ length: MAX_STEPS + 50 }, (_, i) => ({ e: 'kd', t: i, vk: 65 }))
  assert.equal(sanitizeSteps(many).length, MAX_STEPS)
})

test('解析录制文件：坏行跳过、start 里的前台进程会被取下来', () => {
  const text = [
    '{"e":"start","fg":"WeChat"}',
    '{"e":"kd","t":10,"vk":65}',
    '这一行不是 JSON',
    '{"e":"mm","t":20,"x":1,"y":2}', // mm 单独出现是合法的（recordMoves 打开时）
    '{"e":"stop","why":"timeout","ms":1500}',
    '',
  ].join('\n')
  const out = parseRecording(text)
  assert.equal(out.fg, 'WeChat')
  assert.equal(out.why, 'timeout')
  assert.equal(out.durationMs, 1500)
  assert.equal(out.steps.length, 2)
})

test('存取：put / get / list / remove / markRun / markConfirmed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-macro-'))
  try {
    const store = createStore(dir)

    const bad = store.put('ok', { steps: [] })
    assert.equal(bad.ok, false, '空宏不能存')

    const put = store.put('上班签到', {
      steps: [
        { e: 'md', t: 100, x: 10, y: 20 },
        { e: 'mu', t: 150, x: 10, y: 20 },
        { e: 'kd', t: 300, vk: 13 },
      ],
      fg: 'WeChat',
      durationMs: 400,
    })
    assert.equal(put.ok, true)
    assert.equal(put.macro.steps, 3)

    const got = store.get('上班签到')
    assert.equal(got.fg, 'WeChat')
    assert.equal(got.steps.length, 3)
    assert.equal(got.runs, 0)
    assert.equal(got.confirmedAt, 0)

    store.markRun('上班签到')
    store.markConfirmed('上班签到')
    const after = store.get('上班签到')
    assert.equal(after.runs, 1)
    assert.ok(after.lastRunAt > 0)
    assert.ok(after.confirmedAt > 0)

    assert.equal(store.list().length, 1)
    assert.equal(store.list()[0].steps, 3, '列表给的是步数，不是事件数组')
    assert.equal(store.get('不存在的'), null)

    assert.equal(store.remove('上班签到').ok, true)
    assert.equal(store.list().length, 0)
    assert.equal(store.remove('上班签到').ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('重新存同名宏：保留创建时间、不保留旧的 steps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-macro-'))
  try {
    const store = createStore(dir)
    store.put('m', { steps: [{ e: 'kd', t: 1, vk: 65 }], createdAt: 111 })
    const first = store.get('m')
    store.put('m', { steps: [{ e: 'ku', t: 2, vk: 65 }] })
    const second = store.get('m')
    assert.equal(second.createdAt, first.createdAt)
    assert.equal(second.steps.length, 1)
    assert.equal(second.steps[0].e, 'ku')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
