// 有界并发队列：限制同时在跑的下载/解析/API 任务数；同一 key 不重复启动；满时明确拒绝。

import { newError } from './errors.mjs'

export class TaskQueue {
  constructor({ maxConcurrent = 2, maxQueued = 64 } = {}) {
    this.maxConcurrent = Math.max(1, Math.min(16, Math.floor(Number(maxConcurrent) || 2)))
    this.maxQueued = Math.max(1, Math.floor(Number(maxQueued) || 64))
    this.active = 0
    this.queue = []
    this.byKey = new Map()
    this.closed = false
    this.idleWaiters = []
  }

  setMaxConcurrent(value) {
    this.maxConcurrent = Math.max(1, Math.min(16, Math.floor(Number(value) || this.maxConcurrent)))
    this._drain()
  }

  get stats() {
    return { active: this.active, queued: this.queue.length, maxConcurrent: this.maxConcurrent, pendingKeys: this.byKey.size, closed: this.closed }
  }

  has(key) {
    return Boolean(key) && this.byKey.has(String(key))
  }

  enqueue(task, { key = '' } = {}) {
    if (this.closed) return Promise.reject(newError('SHUTDOWN', { message: '任务队列已关闭' }))
    const dedupeKey = key ? String(key) : ''
    if (dedupeKey && this.byKey.has(dedupeKey)) return this.byKey.get(dedupeKey)
    if (this.queue.length >= this.maxQueued) return Promise.reject(newError('QUEUE_FULL', { message: `视频任务队列已满（${this.maxQueued}）` }))
    let resolveOuter
    let rejectOuter
    const promise = new Promise((resolve, reject) => { resolveOuter = resolve; rejectOuter = reject })
    const job = { task, resolve: resolveOuter, reject: rejectOuter, key: dedupeKey, promise }
    if (dedupeKey) this.byKey.set(dedupeKey, promise)
    this.queue.push(job)
    this._drain()
    return promise
  }

  _drain() {
    while (!this.closed && this.active < this.maxConcurrent && this.queue.length) {
      const job = this.queue.shift()
      this.active++
      Promise.resolve().then(() => job.task()).then(
        (value) => this._finish(job, true, value),
        (error) => this._finish(job, false, error),
      )
    }
  }

  _finish(job, ok, value) {
    this.active--
    if (job.key && this.byKey.get(job.key) === job.promise) this.byKey.delete(job.key)
    // 在 resolve/reject 外层的 Promise 之前更新 active、key 并启动下一个任务：
    // 这样 `await queue.enqueue(...)` 一返回，队列状态就是一致的，可以立刻复用同一个 key。
    this._drain()
    if (this.active === 0 && this.queue.length === 0) {
      for (const resolve of this.idleWaiters.splice(0)) resolve()
    }
    if (ok) job.resolve(value)
    else job.reject(value)
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const job of this.queue.splice(0)) {
      job.reject(newError('SHUTDOWN', { message: '模块停止，排队中的视频任务已取消' }))
    }
    this.byKey.clear()
    if (this.active === 0) for (const resolve of this.idleWaiters.splice(0)) resolve()
  }

  whenIdle() {
    if (this.active === 0 && (this.queue.length === 0 || this.closed)) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }
}
