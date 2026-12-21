import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createAnalysisCache } from '../lib/cache.mjs'
import { createContextManager } from '../lib/context-manager.mjs'
import { createUsageTracker, easternDayKey } from '../lib/usage.mjs'
import { TaskQueue } from '../lib/task-queue.mjs'
import { makeTemp, cleanup } from './helpers.mjs'

test('缓存命中、过期、同内容不同用户严格隔离、清除只影响目标', async () => {
  const dir = makeTemp('vv-cache-')
  try {
    let now = 1_000_000
    const cache = createAnalysisCache({ dir, ttlMs: 60_000, now: () => now })
    const entry = { videoHash: 'a'.repeat(64), signature: 'sig', result: { visual: { summary: '缓存命中' }, nested: [1, 2] }, ttlMs: 60_000, now }
    assert.equal(await cache.set('private:1|user-a', entry), true)
    const hit = await cache.get('private:1|user-a', { videoHash: entry.videoHash, signature: 'sig', ttlMs: 60_000, now })
    assert.deepEqual(hit, entry.result)
    assert.notEqual(hit, entry.result, '返回 clones，调用方修改不会污染缓存')
    assert.equal(await cache.get('private:1|user-b', { videoHash: entry.videoHash, signature: 'sig', ttlMs: 60_000, now }), null)
    assert.equal(await cache.get('group:1|user-a', { videoHash: entry.videoHash, signature: 'sig', ttlMs: 60_000, now }), null)
    assert.equal(await cache.get('private:1|user-a', { videoHash: 'b'.repeat(64), signature: 'sig', ttlMs: 60_000, now }), null)
    assert.equal(await cache.get('private:1|user-a', { videoHash: entry.videoHash, signature: 'other', ttlMs: 60_000, now }), null)

    // 命中缓存不计时；到 TTL 时失效并删除。
    now += 60_000
    assert.equal(await cache.get('private:1|user-a', { videoHash: entry.videoHash, signature: 'sig', ttlMs: 60_000, now }), null)
    assert.equal((await cache.stats()).entries, 0)

    await cache.set('private:1|user-a', { ...entry, now: 2_000_000 })
    await cache.set('group:1|user-a', { ...entry, now: 2_000_000 })
    assert.equal((await cache.stats()).entries, 2)
    assert.ok(await cache.get('group:1|user-a', { videoHash: entry.videoHash, signature: 'sig', ttlMs: 60_000, now: 2_000_000 }))
    await cache.clear('private:1|user-a')
    assert.equal((await cache.stats('private:1|user-a')).entries, 0)
    assert.equal((await cache.stats('group:1|user-a')).entries, 1)
    await cache.clearAll()
    assert.equal((await cache.stats()).entries, 0)
  } finally { cleanup(dir) }
})

test('缓存 TTL 可被当前设置收紧；损坏 JSON 或非缓存 JSON 不导致任务崩溃', async () => {
  const dir = makeTemp('vv-cache2-')
  try {
    const now = 5_000_000
    const cache = createAnalysisCache({ dir, now: () => now })
    const base = { videoHash: 'c'.repeat(64), signature: 's', result: { ok: true }, ttlMs: 600_000, now }
    await cache.set('p', base)
    // 当前设置把 TTL 收紧到 1 秒时，即使缓存文件里写着 10 分钟，也必须失效。
    assert.equal(await cache.get('p', { videoHash: base.videoHash, signature: 's', ttlMs: 1000, now: now + 1001 }), null)
    await cache.set('p', base)
    assert.ok(await cache.get('p', { videoHash: base.videoHash, signature: 's', ttlMs: 600_000, now: now + 30_000 }))
    const folder = cache.principalDir('p')
    const file = join(folder, `${cache.digestKey(base.videoHash, 's')}.json`)
    await writeFile(file, '{not json')
    assert.equal(await cache.get('p', { videoHash: base.videoHash, signature: 's', ttlMs: 600_000, now: now + 30_000 }), null)
    await writeFile(file, JSON.stringify({ principal: 'someone-else', createdAt: now, expiresAt: now + 1e9, result: { evil: 1 } }))
    assert.equal(await cache.get('p', { videoHash: base.videoHash, signature: 's', ttlMs: 600_000, now: now + 30_000 }), null)
  } finally { cleanup(dir) }
})

test('视频上下文按 聊天+用户 隔离：其他用户、私聊/群聊互不可见，但同一命名空间连续追问可见', async () => {
  const dir = makeTemp('vv-ctx-')
  try {
    let now = 100_000
    const file = join(dir, 'context.json')
    const ctx = createContextManager({ file, now: () => now, maxRecordsPerPrincipal: 3 })
    const r = (name) => ({ visual: { summary: name } })
    ctx.addRecord({ chatId: 'private:1', userId: 'u1', messageId: 'm1', videoIndex: 0, result: r('u1私聊'), order: 1, at: now })
    ctx.addRecord({ chatId: 'private:1', userId: 'u2', messageId: 'm2', videoIndex: 0, result: r('u2私聊'), order: 2, at: now })
    ctx.addRecord({ chatId: 'group:9', userId: 'u1', messageId: 'm3', videoIndex: 0, result: r('u1群聊'), order: 3, at: now })
    assert.equal(ctx.latest({ chatId: 'private:1', userId: 'u1', ttlMs: 60_000 }).result.visual.summary, 'u1私聊')
    assert.equal(ctx.latest({ chatId: 'private:1', userId: 'u2', ttlMs: 60_000 }).result.visual.summary, 'u2私聊')
    assert.equal(ctx.latest({ chatId: 'group:9', userId: 'u1', ttlMs: 60_000 }).result.visual.summary, 'u1群聊')
    assert.equal(ctx.latest({ chatId: 'group:9', userId: 'u2', ttlMs: 60_000 }), null)
    assert.equal(ctx.latest({ chatId: 'private:2', userId: 'u1', ttlMs: 60_000 }), null)
    assert.equal(ctx.find({ chatId: 'private:1', userId: 'u2', messageId: 'm1' }), null)
    assert.equal(ctx.find({ chatId: 'private:1', userId: 'u1', messageId: 'm1' }).videoIndex, 0)

    ctx.addRecord({ chatId: 'private:1', userId: 'u1', messageId: 'm4', videoIndex: 0, result: r('第二个'), order: 4, at: now + 1 })
    const recent = ctx.recent({ chatId: 'private:1', userId: 'u1', limit: 2, ttlMs: 60_000 })
    assert.deepEqual(recent.map((x) => x.result.visual.summary), ['第二个', 'u1私聊'])
    assert.equal(ctx.recent({ chatId: 'private:1', userId: 'u2', limit: 2, ttlMs: 60_000 }).length, 1)

    // 持久化重载仍按 principal 隔离、且文件里没有原始 QQ/chatId。
    const reloaded = createContextManager({ file, now: () => now, maxRecordsPerPrincipal: 3 })
    assert.equal(reloaded.recent({ chatId: 'group:9', userId: 'u1', limit: 2, ttlMs: 60_000 }).length, 1)
    assert.equal(reloaded.recent({ chatId: 'group:9', userId: 'u2', limit: 2, ttlMs: 60_000 }).length, 0)
    const raw = await readFile(file, 'utf8')
    assert.equal(raw.includes('private:1'), false, '持久化只保存 hashed principal，不写原始 chatId / QQ')
    assert.equal(raw.includes('"u1"'), false)
    // 过期后彼此都看不到。
    now += 61_000
    assert.equal(ctx.recent({ chatId: 'private:1', userId: 'u1', limit: 2, ttlMs: 60_000 }).length, 0)
    assert.equal(ctx.recent({ chatId: 'private:1', userId: 'u2', limit: 2, ttlMs: 60_000 }).length, 0)
    assert.equal(reloaded.recent({ chatId: 'group:9', userId: 'u1', limit: 2, ttlMs: 60_000 }).length, 0)
  } finally { cleanup(dir) }
})

test('片段焦点只挂在最新视频上；重新添加同一消息不会变两份；清除/上限正确', () => {
  const dir = makeTemp('vv-ctx2-')
  try {
    let now = 200_000
    const ctx = createContextManager({ file: join(dir, 'ctx.json'), now: () => now, maxRecordsPerPrincipal: 2 })
    ctx.addRecord({ chatId: 'group:1', userId: 'u', messageId: 'a', result: { n: 1 }, order: 1, at: now })
    ctx.addRecord({ chatId: 'group:1', userId: 'u', messageId: 'b', result: { n: 2 }, order: 2, at: now })
    const focused = ctx.setFocus({ chatId: 'group:1', userId: 'u', range: { startSec: 1, endSec: 2 }, result: { clip: true }, at: now + 5 })
    assert.equal(focused.messageId, 'b')
    assert.equal(ctx.latest({ chatId: 'group:1', userId: 'u', ttlMs: 60_000 }).focus.result.clip, true)
    ctx.addRecord({ chatId: 'group:1', userId: 'u', messageId: 'b', result: { n: 22 }, order: 2, at: now + 6 })
    assert.equal(ctx.latest({ chatId: 'group:1', userId: 'u', ttlMs: 60_000 }).focus, undefined, '重分析完整视频清除旧片段焦点')
    assert.equal(ctx.find({ chatId: 'group:1', userId: 'u', messageId: 'b' }).result.n, 22)
    ctx.addRecord({ chatId: 'group:1', userId: 'u', messageId: 'c', result: { n: 3 }, order: 3, at: now + 7 })
    assert.equal(ctx.recent({ chatId: 'group:1', userId: 'u', limit: 9, ttlMs: 60_000 }).length, 2, '每个用户最多保留 maxRecordsPerPrincipal 条')
    assert.equal(ctx.clear({ chatId: 'group:1', userId: 'u' }), 2)
    assert.equal(ctx.stats().records, 0)
    assert.equal(ctx.clear({ chatId: 'group:1', userId: 'u' }), 0)
  } finally { cleanup(dir) }
})

test('每日用量按东八区自然日结算；每用户 50 次上限可配置；缓存命中不计分析次数', async () => {
  const dir = makeTemp('vv-usage-')
  try {
    let now = Date.UTC(2026, 11, 21, 18, 0, 0) // 2026-12-22 02:00 Asia/Shanghai
    const file = join(dir, 'usage.json')
    const usage = createUsageTracker({ file, now: () => now })
    assert.equal(easternDayKey(now), '2026-12-22')
    assert.equal(usage.tryConsume('13800000001', 2).allowed, true)
    usage.recordCacheHit('13800000001')
    usage.recordResult('13800000001', { frames: 4, inputTokens: 100, outputTokens: 50, apiAttempts: 2 })
    assert.equal(usage.tryConsume('13800000001', 2).allowed, true)
    usage.recordFailure('13800000001')
    assert.deepEqual(usage.tryConsume('13800000001', 2), { allowed: false, used: 2, limit: 2, remaining: 0 })
    assert.equal(usage.snapshot('13800000001').analyses, 2)
    assert.equal(usage.snapshot('13800000001').cacheHits, 1)
    assert.equal(usage.snapshot('13800000001').failures, 1)
    assert.equal(usage.snapshot('13800000001').frames, 4)
    assert.equal(usage.snapshot('13899999999').analyses, 0)
    assert.equal(usage.tryConsume('13800000002', 0).allowed, true)
    usage.recordCacheHit('13800000002')
    const day1 = usage.totals()
    assert.equal(day1.users, 2)
    assert.equal(day1.analyses, 3)
    now = Date.UTC(2026, 11, 22, 18, 0, 0) // 2026-12-23 02:00 Asia/Shanghai
    assert.equal(easternDayKey(now), '2026-12-23')
    assert.equal(usage.snapshot('13800000001').analyses, 0)
    assert.equal(usage.tryConsume('13800000001', 2).allowed, true)
    const raw = await readFile(file, 'utf8')
    assert.equal(raw.includes('13800000001'), false, '用量文件只保存用户哈希')
    const reloaded = createUsageTracker({ file, now: () => now })
    assert.equal(reloaded.snapshot('13800000001').analyses, 1)
    assert.equal(reloaded.snapshot('13800000001').inputTokens, 0, '新的一天重新统计')
  } finally { cleanup(dir) }
})

test('并发队列：最多同时运行 2 个，超出排队不丢，同 key 不重复启动', async () => {
  const queue = new TaskQueue({ maxConcurrent: 2, maxQueued: 10 })
  const releases = []
  let started = 0
  let active = 0
  let maxActive = 0
  const job = (id) => new Promise((resolve) => {
    started++
    active++
    maxActive = Math.max(maxActive, active)
    releases.push(() => { active--; resolve(id) })
  })
  const ps = [1, 2, 3, 4, 5].map((id) => queue.enqueue(() => job(id)))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(started, 2)
  assert.equal(queue.stats.active, 2)
  assert.equal(queue.stats.queued, 3)
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve))
    const release = releases.shift()
    assert.ok(release, `第 ${i + 1} 轮应有可释放的任务`)
    release()
  }
  assert.deepEqual(await Promise.all(ps), [1, 2, 3, 4, 5])
  assert.equal(maxActive, 2)
  assert.equal(started, 5)
  assert.equal(queue.stats.active, 0)
  await queue.whenIdle()

  let calls = 0
  let resolveA
  const sameA = queue.enqueue(() => { calls++; return new Promise((resolve) => { resolveA = resolve }) }, { key: 'same' })
  const sameB = queue.enqueue(() => { calls++; return 999 }, { key: 'same' })
  assert.equal(sameA, sameB)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1)
  resolveA('first')
  assert.equal(await sameA, 'first')
  assert.equal(await queue.enqueue(async () => 'next', { key: 'same' }), 'next')
})

test('队列可动态调并发；队列满、关闭与异常任务都有明确结果', async () => {
  const queue = new TaskQueue({ maxConcurrent: 1, maxQueued: 1 })
  let release
  const running = queue.enqueue(() => new Promise((resolve) => { release = resolve }))
  const queued = queue.enqueue(async () => 'queued')
  await assert.rejects(queue.enqueue(async () => 'overflow'), (error) => error.code === 'QUEUE_FULL')
  queue.setMaxConcurrent(3)
  assert.equal(await queued, 'queued')
  release('ok')
  assert.equal(await running, 'ok')
  assert.equal(await queue.enqueue(async () => { throw new Error('task boom') }).then(() => 'no', (error) => error.message), 'task boom')
  assert.equal(await queue.enqueue(async () => 'after-error'), 'after-error')

  queue.setMaxConcurrent(1)
  let block
  const active = queue.enqueue(() => new Promise((resolve) => { block = resolve }))
  const waiting = queue.enqueue(async () => 'never')
  await new Promise((resolve) => setImmediate(resolve))
  queue.close()
  await assert.rejects(waiting, (error) => error.code === 'SHUTDOWN')
  await assert.rejects(queue.enqueue(async () => 'closed'), (error) => error.code === 'SHUTDOWN')
  block('done')
  assert.equal(await active, 'done')
  await queue.whenIdle()
})
