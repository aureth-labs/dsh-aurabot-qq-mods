import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../lib/store.mjs'
import { createWorker } from '../lib/worker.mjs'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'draw-queue-worker-'))
  let clock = 1000
  const store = createStore({ dataDir: dir, now: () => clock, log: { warn() {} } })
  return { dir, store, now: () => clock, tick: (ms = 0) => { clock += ms } }
}

test('draws one task and sends the output back', async () => {
  const { dir, store, now, tick } = setup()
  try {
    const task = store.add({ chatId: 'private:530934704', prompt: '窗边的猫', retryLimit: 2, maxTasks: 10 })
    const sent = []
    const worker = createWorker({
      store,
      now,
      getSettings: () => ({ enabled: true, deliver: true, retryDelaySec: 60, keepDays: 7, notifyFailure: true }),
      getGenerator: () => ({ generate: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]) }),
      sendTask: async (t) => { sent.push(t.id); return true },
      log: { warn() {} },
    })
    await worker.tick()
    const done = store.get(task.id)
    assert.equal(done.status, 'done')
    assert.equal(done.outputs.length, 1)
    assert.ok(done.deliveredAt > 0)
    assert.deepEqual(sent, [task.id])
    assert.equal(store.snapshot().undelivered, 0)
    tick(1000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('failure retries and finally reports once', async () => {
  const { dir, store, now, tick } = setup()
  try {
    const task = store.add({ chatId: 'private:12345', prompt: '失败的猫', retryLimit: 1, maxTasks: 10 })
    let failures = 0
    const worker = createWorker({
      store,
      now,
      getSettings: () => ({ enabled: true, deliver: true, retryDelaySec: 60, keepDays: 7, notifyFailure: true }),
      getGenerator: () => ({ generate: async () => { throw new Error('模型拒绝') } }),
      sendTask: async () => true,
      onFinalFailure: async () => { failures++ },
      log: { warn() {} },
    })
    await worker.tick()
    const failed = store.get(task.id)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.attempts, 1)
    assert.equal(failures, 1)
    await worker.tick()
    assert.equal(failures, 1)
    tick()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('paused queue does nothing; deliver false marks done without sending', async () => {
  const { dir, store, now } = setup()
  try {
    const task = store.add({ chatId: 'private:12345', prompt: '猫', retryLimit: 2, maxTasks: 10 })
    let sent = 0
    const worker = createWorker({
      store,
      now,
      getSettings: () => ({ enabled: true, deliver: false, retryDelaySec: 60, keepDays: 7 }),
      getGenerator: () => ({ generate: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 2]) }),
      sendTask: async () => { sent++; return true },
      log: { warn() {} },
    })
    store.pause(true)
    await worker.tick()
    assert.equal(store.get(task.id).status, 'pending')
    store.pause(false)
    await worker.tick()
    assert.equal(store.get(task.id).status, 'done')
    assert.ok(store.get(task.id).deliveredAt > 0)
    assert.equal(sent, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('delivery failure is retried without regenerating', async () => {
  const { dir, store, now, tick } = setup()
  try {
    const task = store.add({ chatId: 'private:12345', prompt: '猫', retryLimit: 2, maxTasks: 10 })
    let generations = 0
    let sends = 0
    const worker = createWorker({
      store,
      now,
      getSettings: () => ({ enabled: true, deliver: true, retryDelaySec: 60, keepDays: 7 }),
      getGenerator: () => ({ generate: async () => { generations++; return Buffer.from([0x89, 0x50, 0x4e, 0x47, 3]) } }),
      sendTask: async () => { sends++; return sends > 1 },
      log: { warn() {} },
    })
    await worker.tick()
    assert.equal(generations, 1)
    assert.equal(sends, 1)
    assert.equal(store.get(task.id).status, 'done')
    assert.equal(store.get(task.id).deliveredAt, 0)
    assert.equal(store.get(task.id).deliveryAttempts, 1)
    tick(31_000)
    await worker.tick()
    assert.equal(generations, 1)
    assert.equal(sends, 2)
    assert.ok(store.get(task.id).deliveredAt > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

