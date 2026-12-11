import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const VERSION = 1
const OPEN = new Set(['pending', 'running', 'failed'])
const MAX_PROMPT = 1000
const PRIVATE_RE = /^private:\d{5,12}$/

function extOf(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50) return '.png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8) return '.jpg'
  if (buf.length >= 6 && buf.subarray(0, 3).toString('ascii') === 'GIF') return '.gif'
  if (buf.length >= 12 && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp'
  return '.png'
}

function isBuffer(value) {
  return Buffer.isBuffer(value) && value.length > 0
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

export function createStore({ dataDir, log = {}, now = Date.now } = {}) {
  if (!dataDir) throw new Error('缺少数据目录')
  mkdirSync(dataDir, { recursive: true })
  const file = join(dataDir, 'queue.json')

  let state = load()

  function load() {
    let raw = null
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') log.warn?.(`画图队列状态读取失败，按空队列继续：${error?.message || error}`)
    }
    const s = {
      version: VERSION,
      nextId: 1,
      paused: false,
      tasks: [],
    }
    if (raw && typeof raw === 'object') {
      s.nextId = Number.isInteger(raw.nextId) && raw.nextId > 0 ? raw.nextId : 1
      s.paused = raw.paused === true
      if (Array.isArray(raw.tasks)) {
        for (const task of raw.tasks) {
          if (!task || typeof task !== 'object') continue
          if (!PRIVATE_RE.test(String(task.chatId || ''))) continue
          if (typeof task.prompt !== 'string' || !task.prompt.trim()) continue
          s.tasks.push(normalizeTask(task))
        }
      }
    }
    const ids = s.tasks.map((t) => Number(String(t.id).replace(/^t-/, ''))).filter(Number.isFinite)
    s.nextId = Math.max(s.nextId, ...ids.map((n) => n + 1), 1)
    let changed = false
    for (const task of s.tasks) {
      if (task.status !== 'running') continue
      task.status = 'pending'
      task.attempts += 1
      task.error = '上次进程中断，重新排队'
      task.nextAt = now()
      changed = true
    }
    if (changed) {
      // 等 state 挂到闭包后再写；这里只标记，构造末尾统一保存
      s._changed = true
    }
    return s
  }

  function normalizeTask(task) {
    return {
      id: String(task.id || ''),
      chatId: String(task.chatId),
      prompt: String(task.prompt).slice(0, MAX_PROMPT),
      status: ['pending', 'running', 'done', 'failed', 'cancelled'].includes(task.status) ? task.status : 'pending',
      createdAt: Number(task.createdAt) || now(),
      updatedAt: Number(task.updatedAt) || now(),
      startedAt: Number(task.startedAt) || 0,
      finishedAt: Number(task.finishedAt) || 0,
      attempts: Math.max(0, Number(task.attempts) || 0),
      retryLimit: Math.max(0, Number(task.retryLimit) || 2),
      nextAt: Number(task.nextAt) || 0,
      error: String(task.error || '').slice(0, 300),
      refs: Array.isArray(task.refs) ? task.refs.filter((p) => typeof p === 'string' && !p.includes('..')) : [],
      outputs: Array.isArray(task.outputs) ? task.outputs.filter((p) => typeof p === 'string' && !p.includes('..')) : [],
      imagesSentAt: Number(task.imagesSentAt) || 0,
      captionSentAt: Number(task.captionSentAt) || 0,
      deliveredAt: Number(task.deliveredAt) || 0,
      deliveryAttempts: Math.max(0, Number(task.deliveryAttempts) || 0),
      deliveryNextAt: Number(task.deliveryNextAt) || 0,
      deliveryError: String(task.deliveryError || '').slice(0, 300),
      source: task.source === 'command' ? 'command' : 'tool',
    }
  }

  function save() {
    const tmp = `${file}.tmp-${process.pid}`
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(tmp, JSON.stringify({ ...state, _changed: undefined }, null, 2), 'utf8')
    renameSync(tmp, file)
  }

  function taskDir(id) {
    return join(dataDir, 'tasks', id)
  }

  function get(id) {
    return state.tasks.find((t) => t.id === id) || null
  }

  function add({ chatId, prompt, refs = [], retryLimit = 2, maxTasks = 20, source = 'tool' } = {}) {
    const target = String(chatId || '')
    if (!PRIVATE_RE.test(target)) throw new Error('画图队列只接受主人私聊（private:QQ号）')
    const text = String(prompt || '').trim()
    if (!text) throw new Error('画面描述不能为空')
    if (text.length > MAX_PROMPT) throw new Error(`画面描述最多 ${MAX_PROMPT} 字`)
    const open = state.tasks.filter((t) => OPEN.has(t.status)).length
    if (open >= Math.max(1, Number(maxTasks) || 20)) throw new Error(`队列最多 ${maxTasks} 个未完成任务，先等画完或取消一些`)
    const cleanRefs = Array.isArray(refs) ? refs.filter(isBuffer) : []
    const id = `t-${String(state.nextId++).padStart(3, '0')}`
    const dir = taskDir(id)
    mkdirSync(dir, { recursive: true })
    const task = normalizeTask({
      id, chatId: target, prompt: text, status: 'pending', createdAt: now(), updatedAt: now(),
      retryLimit, source,
      refs: cleanRefs.map((buf, i) => {
        const rel = `tasks/${id}/ref-${i + 1}${extOf(buf)}`
        writeFileSync(join(dataDir, rel), buf)
        return rel
      }),
    })
    state.tasks.push(task)
    // 任务目录里留一份可读快照，方便用户直接看
    try { writeFileSync(join(dir, 'task.json'), JSON.stringify(task, null, 2), 'utf8') } catch {}
    save()
    return clone(task)
  }

  function update(id, patch = {}) {
    const task = get(id)
    if (!task) return null
    Object.assign(task, patch, { updatedAt: now() })
    save()
    return clone(task)
  }

  function pick(at = now()) {
    return clone(state.tasks.find((t) => {
      if (!OPEN.has(t.status)) return false
      if (t.status === 'failed' && t.attempts >= t.retryLimit) return false
      return !t.nextAt || t.nextAt <= at
    }) || null)
  }

  function markRunning(id) {
    return update(id, { status: 'running', startedAt: now(), error: '' })
  }

  function markDone(id, outputs = []) {
    const task = get(id)
    if (!task || task.status === 'cancelled') return null
    return update(id, { status: 'done', outputs, finishedAt: now(), nextAt: 0, error: '' })
  }

  function markFailed(id, error, { retryDelayMs = 120_000 } = {}) {
    const task = get(id)
    if (!task || task.status === 'cancelled') return null
    const attempts = task.attempts + 1
    const failed = attempts >= task.retryLimit
    return update(id, {
      attempts,
      status: failed ? 'failed' : 'pending',
      error: String(error?.message || error || '生图失败').slice(0, 300),
      nextAt: failed ? 0 : now() + Math.max(5000, Number(retryDelayMs) || 120_000),
      finishedAt: failed ? now() : 0,
    })
  }

  function defer(id, reason, nextAt) {
    const task = get(id)
    if (!task || task.status === 'cancelled') return null
    return update(id, { status: 'pending', error: String(reason || '').slice(0, 300), nextAt: nextAt || now() + 60_000 })
  }

  function cancel(id) {
    const task = get(id)
    if (!task) return null
    if (['done', 'cancelled'].includes(task.status)) return clone(task)
    return update(id, { status: 'cancelled', finishedAt: now(), nextAt: 0 })
  }

  function cancelAll() {
    let n = 0
    for (const task of state.tasks) {
      if (!OPEN.has(task.status)) continue
      Object.assign(task, { status: 'cancelled', finishedAt: now(), nextAt: 0, updatedAt: now() })
      n++
    }
    if (n) save()
    return n
  }

  function pause(value = true) {
    state.paused = Boolean(value)
    save()
    return state.paused
  }

  function saveOutputs(id, buffers) {
    const task = get(id)
    if (!task) throw new Error('任务不存在')
    const dir = taskDir(id)
    mkdirSync(dir, { recursive: true })
    const outputs = []
    for (const [i, buf] of buffers.entries()) {
      if (!isBuffer(buf)) continue
      const rel = `tasks/${id}/out-${i + 1}${extOf(buf)}`
      writeFileSync(join(dataDir, rel), buf)
      outputs.push(rel)
    }
    return outputs
  }

  function readRefs(task) {
    return (task.refs || []).map((rel) => readFileSync(join(dataDir, rel)))
  }

  function outputPath(rel) {
    return join(dataDir, rel)
  }

  function dueDeliveries(at = now()) {
    return clone(state.tasks.filter((t) => t.status === 'done' && t.outputs?.length && !t.deliveredAt
      && t.deliveryAttempts < 3 && (!t.deliveryNextAt || t.deliveryNextAt <= at)))
  }

  function markDelivered(id) {
    return update(id, { deliveredAt: now(), deliveryError: '' })
  }

  function markDeliveryFailed(id, error, { retryAfterMs = 30_000 } = {}) {
    const task = get(id)
    if (!task) return null
    const attempts = task.deliveryAttempts + 1
    return update(id, {
      deliveryAttempts: attempts,
      deliveryError: String(error?.message || error || '发送失败').slice(0, 300),
      deliveryNextAt: attempts >= 3 ? 0 : now() + Math.max(5000, Number(retryAfterMs) || 30_000),
    })
  }

  function snapshot() {
    const counts = { pending: 0, running: 0, done: 0, failed: 0, cancelled: 0 }
    for (const t of state.tasks) counts[t.status] = (counts[t.status] || 0) + 1
    return {
      paused: state.paused,
      total: state.tasks.length,
      open: state.tasks.filter((t) => OPEN.has(t.status)).length,
      undelivered: state.tasks.filter((t) => t.status === 'done' && t.outputs?.length && !t.deliveredAt).length,
      counts,
      next: state.tasks.find((t) => OPEN.has(t.status) && t.status !== 'failed')?.id || null,
      tasks: clone(state.tasks).sort((a, b) => b.createdAt - a.createdAt),
    }
  }

  function cleanup(keepDays = 7, at = now()) {
    const cutoff = at - Math.max(1, Number(keepDays) || 7) * 86_400_000
    const keep = []
    let removed = 0
    for (const task of state.tasks) {
      const old = task.finishedAt > 0 && task.finishedAt < cutoff
      const safe = task.status === 'cancelled' || task.status === 'failed' || (task.status === 'done' && task.deliveredAt > 0)
      if (old && safe) {
        try { rmSync(taskDir(task.id), { recursive: true, force: true }) } catch (error) { log.warn?.(`清理画图任务目录失败：${error?.message || error}`) }
        removed++
      } else keep.push(task)
    }
    if (removed) {
      state.tasks = keep
      save()
    }
    return removed
  }

  // 构造时把「上次运行中断」的修复落盘
  if (state._changed) {
    delete state._changed
    save()
  }

  return {
    dataDir,
    get state() { return state },
    get: (id) => { const t = get(id); return t ? clone(t) : null },
    add, update, pick, markRunning, markDone, markFailed, defer, cancel, cancelAll, pause,
    saveOutputs, readRefs, outputPath, dueDeliveries, markDelivered, markDeliveryFailed,
    snapshot, cleanup, taskDir,
  }
}

export { VERSION, MAX_PROMPT }

