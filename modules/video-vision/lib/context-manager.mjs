// 短期视频上下文。仅按「聊天 + 发送者」的哈希命名空间保存少量最近视频的结构化结果与片段焦点；
// 供后续追问、比较两个视频和重新分析使用。保存在模块自己的数据目录，默认 30 分钟过期。
// 这里不保存视频下载地址、Cookie、API Key 或原始媒体字节。

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { principalHash } from './security.mjs'

function clone(value) {
  return value === undefined ? undefined : structuredClone(value)
}

export function createContextManager({
  file = '',
  maxRecordsPerPrincipal = 5,
  now = Date.now,
  log = null,
} = {}) {
  const clock = () => Number(now())
  let state = { version: 1, nextId: 1, nextOrder: 1, records: [] }
  if (file && existsSync(file)) {
    try {
      const loaded = JSON.parse(readFileSync(file, 'utf8'))
      if (loaded?.version === 1 && Array.isArray(loaded.records)) {
        state = {
          version: 1,
          nextId: Math.max(1, Number(loaded.nextId) || 1),
          nextOrder: Math.max(1, Number(loaded.nextOrder) || 1),
          records: loaded.records.filter((row) => row && typeof row === 'object' && typeof row.principal === 'string' && typeof row.messageId === 'string'),
        }
      }
    } catch {
      try { log?.warn?.('视频上下文文件损坏，已重新开始') } catch {}
    }
  }

  function persist() {
    if (!file) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp-${process.pid}`
      writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, file)
    } catch (error) {
      try { unlinkSync(`${file}.tmp-${process.pid}`) } catch {}
      try { log?.warn?.(`视频上下文保存失败：${error?.code || '未知错误'}`) } catch {}
    }
  }

  function prune(ttlMs, { save = true } = {}) {
    const ttl = Math.max(0, Number(ttlMs) || 0)
    if (!ttl) return 0
    const cutoff = clock() - ttl
    const before = state.records.length
    state.records = state.records.filter((row) => Number(row.at) >= cutoff)
    if (save && state.records.length !== before) persist()
    return before - state.records.length
  }

  function sortedRecent(principal, ttlMs) {
    prune(ttlMs, { save: false })
    const ttl = Math.max(0, Number(ttlMs) || 0)
    const cutoff = clock() - ttl
    return state.records
      .filter((row) => row.principal === principal && (!ttl || Number(row.at) >= cutoff))
      .sort((a, b) => (Number(b.order) || 0) - (Number(a.order) || 0) || (Number(b.at) || 0) - (Number(a.at) || 0))
  }

  function addRecord({
    chatId, userId, messageId, videoIndex = 0, result, locator = null, order = null, at = clock(),
  } = {}) {
    if (!result || typeof result !== 'object') throw new TypeError('addRecord 需要结构化 result')
    const principal = principalHash(chatId, userId)
    const message = String(messageId ?? '')
    const index = Math.max(0, Math.min(127, Math.floor(Number(videoIndex) || 0)))
    const loc = {
      messageId: String(locator?.messageId ?? message),
      videoIndex: Math.max(0, Math.min(127, Math.floor(Number(locator?.videoIndex ?? index) || 0))),
    }
    let existing = state.records.find((row) => row.principal === principal && row.messageId === message && row.videoIndex === index)
    const assignedOrder = order === null || order === undefined ? (existing?.order ?? state.nextOrder++) : Math.max(0, Math.floor(Number(order) || state.nextOrder++))
    if (assignedOrder >= state.nextOrder) state.nextOrder = assignedOrder + 1
    const record = {
      id: existing?.id ?? state.nextId++,
      principal,
      messageId: message,
      videoIndex: index,
      at: Number(at),
      order: assignedOrder,
      locator: loc,
      result: clone(result),
    }
    if (existing) {
      // 重新分析完整视频时，旧的片段 focus 不再代表当前资料。
      delete existing.focus
      Object.assign(existing, record)
    }
    else { existing = record; state.records.push(record) }
    // 每个 principal 只保留最近若干条，防止连续发视频导致上下文无限增长。
    const own = sortedRecent(principal, 0)
    for (const stale of own.slice(maxRecordsPerPrincipal)) {
      const atIndex = state.records.indexOf(stale)
      if (atIndex >= 0) state.records.splice(atIndex, 1)
    }
    persist()
    return clone(existing)
  }

  function find({ chatId, userId, messageId, videoIndex = null, ttlMs = 0 } = {}) {
    const principal = principalHash(chatId, userId)
    const ttl = Math.max(0, Number(ttlMs) || 0)
    const cutoff = ttl ? clock() - ttl : -Infinity
    const row = state.records.find((item) => item.principal === principal
      && item.messageId === String(messageId ?? '')
      && (videoIndex === null || item.videoIndex === Math.floor(Number(videoIndex) || 0))
      && (!ttl || Number(item.at) >= cutoff))
    return row ? clone(row) : null
  }

  function recent({ chatId, userId, limit = 2, ttlMs = 30 * 60_000 } = {}) {
    const principal = principalHash(chatId, userId)
    return sortedRecent(principal, ttlMs).slice(0, Math.max(0, Math.floor(Number(limit) || 0))).map((row) => clone(row))
  }

  function latest({ chatId, userId, ttlMs = 30 * 60_000 } = {}) {
    return recent({ chatId, userId, limit: 1, ttlMs })[0] || null
  }

  function setFocus({ chatId, userId, messageId = null, videoIndex = null, range, result, at = clock() }) {
    const principal = principalHash(chatId, userId)
    let candidate
    if (messageId !== null && messageId !== undefined) {
      candidate = state.records.find((row) => row.principal === principal
        && row.messageId === String(messageId)
        && (videoIndex === null || row.videoIndex === Math.floor(Number(videoIndex) || 0)))
    } else {
      candidate = state.records.filter((row) => row.principal === principal).sort((a, b) => (b.order - a.order))[0]
    }
    if (!candidate) return null
    if (!result || typeof result !== 'object' || !range) throw new TypeError('setFocus 需要 range 和 result')
    candidate.focus = {
      range: { startSec: Number(range.startSec), endSec: Number(range.endSec) },
      at: Number(at),
      result: clone(result),
    }
    // 重新分析完整视频会替换 result 并清掉旧 focus；单片段焦点也更新该记录的最近活动时间。
    candidate.at = Math.max(Number(candidate.at) || 0, Number(at))
    persist()
    return clone(candidate)
  }

  function clear({ chatId, userId } = {}) {
    const principal = principalHash(chatId, userId)
    const before = state.records.length
    state.records = state.records.filter((row) => row.principal !== principal)
    if (state.records.length !== before) persist()
    return before - state.records.length
  }

  function clearAll() {
    const count = state.records.length
    state = { version: 1, nextId: 1, nextOrder: 1, records: [] }
    persist()
    return count
  }

  function stats() {
    const principals = new Set(state.records.map((row) => row.principal))
    return { records: state.records.length, principals: principals.size, nextOrder: state.nextOrder }
  }

  return { addRecord, find, recent, latest, setFocus, clear, clearAll, prune, stats, _state: () => state }
}
