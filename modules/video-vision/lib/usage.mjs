// 每日用量与限额。按用户 ID 的哈希保存，不保存聊天原文；日期按东八区自然日计算。
// 缓存命中不计入「分析次数」，真正进入模型分析流程的次数才计数。

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { hashText } from './security.mjs'

const FIELDS = ['analyses', 'cacheHits', 'failures', 'frames', 'inputTokens', 'outputTokens', 'apiAttempts']

function emptyStats() {
  return Object.fromEntries(FIELDS.map((field) => [field, 0]))
}

function safeNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
}

function cleanStats(raw) {
  return Object.fromEntries(FIELDS.map((field) => [field, safeNumber(raw?.[field])]))
}

export function easternDayKey(nowMs) {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  })
  const parts = Object.fromEntries(format.formatToParts(new Date(nowMs)).map((p) => [p.type, p.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

export function createUsageTracker({ file, now = Date.now, maxDays = 14, log = null } = {}) {
  const clock = () => Number(now())
  let state = { version: 1, days: {} }
  if (file) {
    try {
      const loaded = JSON.parse(readFileSync(file, 'utf8'))
      if (loaded && loaded.version === 1 && loaded.days && typeof loaded.days === 'object') state = loaded
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        try { log?.warn?.('视频用量文件损坏，已重新开始计数') } catch {}
      }
    }
  }

  function userKey(userId) {
    return hashText(String(userId ?? ''), 32)
  }

  function day(key = easternDayKey(clock())) {
    if (!state.days[key] || typeof state.days[key] !== 'object') state.days[key] = { users: {} }
    if (!state.days[key].users || typeof state.days[key].users !== 'object') state.days[key].users = {}
    return state.days[key]
  }

  function pruneDays() {
    const keys = Object.keys(state.days).sort()
    while (keys.length > maxDays) delete state.days[keys.shift()]
  }

  function persist() {
    pruneDays()
    if (!file) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp-${process.pid}`
      writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, file)
    } catch (error) {
      try { unlinkSync(`${file}.tmp-${process.pid}`) } catch {}
      try { log?.warn?.(`视频用量写入失败：${error?.code || '未知错误'}`) } catch {}
    }
  }

  function statsFor(userId, key = easternDayKey(clock())) {
    const raw = day(key).users[userKey(userId)]
    return raw ? cleanStats(raw) : emptyStats()
  }

  function mutate(userId, fn) {
    const bucket = day(easternDayKey(clock()))
    const key = userKey(userId)
    bucket.users[key] = bucket.users[key] ? cleanStats(bucket.users[key]) : emptyStats()
    fn(bucket.users[key])
    persist()
    return bucket.users[key]
  }

  function tryConsume(userId, limit = 50) {
    const key = easternDayKey(clock())
    const stats = statsFor(userId, key)
    const cap = Number(limit) > 0 ? Math.floor(Number(limit)) : 0
    if (cap > 0 && stats.analyses >= cap) {
      return { allowed: false, used: stats.analyses, limit: cap, remaining: 0 }
    }
    const next = mutate(userId, (row) => { row.analyses++ })
    return { allowed: true, used: next.analyses, limit: cap, remaining: cap > 0 ? Math.max(0, cap - next.analyses) : null }
  }

  function recordCacheHit(userId) { mutate(userId, (row) => { row.cacheHits++ }) }
  function recordFailure(userId, { apiAttempts = 0 } = {}) {
    mutate(userId, (row) => {
      row.failures++
      row.apiAttempts += safeNumber(apiAttempts)
    })
  }
  function recordResult(userId, { frames = 0, inputTokens = 0, outputTokens = 0, apiAttempts = 0 } = {}) {
    mutate(userId, (row) => {
      row.frames += safeNumber(frames)
      row.inputTokens += safeNumber(inputTokens)
      row.outputTokens += safeNumber(outputTokens)
      row.apiAttempts += safeNumber(apiAttempts)
    })
  }

  function snapshot(userId, key = easternDayKey(clock())) {
    return { date: key, ...statsFor(userId, key) }
  }

  function totals(key = easternDayKey(clock())) {
    const sum = emptyStats()
    for (const raw of Object.values(day(key).users)) {
      const stats = cleanStats(raw)
      for (const field of FIELDS) sum[field] += stats[field]
    }
    return { date: key, ...sum, users: Object.keys(day(key).users).length }
  }

  return { tryConsume, recordCacheHit, recordFailure, recordResult, snapshot, totals, persist, easternDayKey, _state: () => state }
}
