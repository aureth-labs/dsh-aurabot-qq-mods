import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../lib/store.mjs'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'draw-queue-store-'))
}

test('add stores reference image and task state, then moves through the queue', () => {
  const dir = tempDir()
  let clock = 1000
  const store = createStore({ dataDir: dir, now: () => clock, log: { warn() {} } })
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    const a = store.add({ chatId: 'private:530934704', prompt: '第一张猫', refs: [png], retryLimit: 2, maxTasks: 5, source: 'tool' })
    const b = store.add({ chatId: 'private:530934704', prompt: '第二张猫', retryLimit: 2, maxTasks: 5, source: 'command' })
    assert.equal(a.status, 'pending')
    assert.equal(a.refs.length, 1)
    assert.equal(existsSync(join(dir, a.refs[0])), true)
    assert.equal(b.source, 'command')
    assert.equal(store.snapshot().open, 2)
    assert.equal(store.snapshot().counts.pending, 2)

    const picked = store.pick(1000)
    assert.equal(picked.id, a.id)
    store.markRunning(a.id)
    assert.equal(store.get(a.id).status, 'running')
    const outputs = store.saveOutputs(a.id, [png])
    assert.equal(outputs.length, 1)
    store.markDone(a.id, outputs)
    assert.equal(store.get(a.id).status, 'done')
    assert.equal(store.snapshot().undelivered, 1)
    assert.equal(store.dueDeliveries(1000).length, 1)

    store.markDelivered(a.id)
    assert.equal(store.get(a.id).deliveredAt, 1000)
    assert.equal(store.dueDeliveries(1000).length, 0)
    assert.equal(store.pick(1000).id, b.id)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('failed task backs off and respects retry limit', () => {
  const dir = tempDir()
  let clock = 5000
  const store = createStore({ dataDir: dir, now: () => clock, log: { warn() {} } })
  try {
    const task = store.add({ chatId: 'private:12345', prompt: '猫', retryLimit: 2, maxTasks: 5 })
    store.markRunning(task.id)
    const first = store.markFailed(task.id, new Error('网络失败'), { retryDelayMs: 10000 })
    assert.equal(first.status, 'pending')
    assert.equal(first.attempts, 1)
    assert.equal(first.nextAt, 15000)
    assert.equal(store.pick(10000), null)
    assert.equal(store.pick(15000).id, task.id)

    clock = 15000
    store.markRunning(task.id)
    const second = store.markFailed(task.id, new Error('又失败'), { retryDelayMs: 10000 })
    assert.equal(second.status, 'failed')
    assert.equal(second.attempts, 2)
    assert.equal(store.pick(999999), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cancel, cancelAll, pause and cleanup work', () => {
  const dir = tempDir()
  let clock = 10_000
  const store = createStore({ dataDir: dir, now: () => clock, log: { warn() {} } })
  try {
    const a = store.add({ chatId: 'private:12345', prompt: 'a', retryLimit: 2, maxTasks: 5 })
    const b = store.add({ chatId: 'private:12345', prompt: 'b', retryLimit: 2, maxTasks: 5 })
    store.pause(true)
    assert.equal(store.snapshot().paused, true)
    assert.equal(store.cancel(a.id).status, 'cancelled')
    assert.equal(store.cancelAll(), 1)
    assert.equal(store.snapshot().open, 0)

    const c = store.add({ chatId: 'private:12345', prompt: 'c', retryLimit: 2, maxTasks: 5 })
    store.markRunning(c.id)
    store.markDone(c.id, store.saveOutputs(c.id, [Buffer.from('x')]))
    store.markDelivered(c.id)
    clock += 20 * 86_400_000
    assert.equal(store.cleanup(7, clock), 3)
    assert.equal(store.get(c.id), null)
    assert.equal(store.get(b.id), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('non-private chat and empty prompt are rejected', () => {
  const dir = tempDir()
  const store = createStore({ dataDir: dir, now: () => 1, log: { warn() {} } })
  try {
    assert.throws(() => store.add({ chatId: 'group:1', prompt: 'x' }), /主人私聊/)
    assert.throws(() => store.add({ chatId: 'private:12345', prompt: '  ' }), /不能为空/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})



