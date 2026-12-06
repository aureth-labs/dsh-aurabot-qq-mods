// 小本本本地向量索引：兼容宿主 memory.vector 远端 OpenAI /embeddings 服务，
// 提供增量索引落盘、60s query 缓存 + singleflight 去重、失败冷却降级与余弦检索。

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { STATUS_CODES } from 'node:http'

const DEFAULT_BATCH = 10
const DEFAULT_QUERY_TIMEOUT = 5000
const SYNC_TIMEOUT = 30_000
const QUERY_CACHE_TTL = 60_000
const QUERY_CACHE_MAX = 200
const FAIL_COOLDOWN_MS = 60_000

const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex')

function normalizeQuery(text) {
  return String(text || '').trim().replace(/\s+/g, ' ')
}

function parseHeaders(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...raw }
  const out = {}
  for (const line of String(raw || '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s || s.startsWith('#')) continue
    const i = s.indexOf(':')
    if (i <= 0) continue
    const k = s.slice(0, i).trim()
    const v = s.slice(i + 1).trim()
    if (k && v) out[k] = v
  }
  return out
}

function toVector(v) {
  if (Array.isArray(v)) return v
  if (typeof v !== 'string' || !v) return v
  try {
    const bytes = Uint8Array.from(Buffer.from(v, 'base64'))
    return Array.from(new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4)))
  } catch {
    return v
  }
}

function validVector(v, dims) {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    (!dims || v.length === dims) &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
    v.some((n) => n !== 0)
  )
}

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    dot += x * y
    na += x * x
    nb += y * y
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom > 0 ? dot / denom : 0
}

function sanitizeError(error, c) {
  if (Number.isInteger(error?.httpStatus)) return error.message
  let msg = String(error?.message || error || '请求失败')
  const headerVals = Object.values(c.headers || {}).map(String)
  const secrets = [c.apiKey, ...headerVals, ...headerVals.map((v) => v.replace(/^(?:Bearer|Basic)\s+/i, ''))].filter(Boolean)
  for (const s of secrets.sort((a, b) => b.length - a.length)) {
    msg = msg.replaceAll(s, '[已隐藏]')
  }
  msg = msg.replace(/https?:\/\/[^\s<>"']+/gi, '[地址已隐藏]')
  return msg.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300)
}

export function createNoteVectorIndex({ dir, getVectorConfig, formatNoteText, log, fetchImpl = null }) {
  const doFetch = (...args) => (fetchImpl || globalThis.fetch)(...args)
  const indexFile = () => join(dir, 'vectors.json')
  let loaded = false
  let data = { model: '', base: '', dims: 0, items: Object.create(null) }
  let identity = ''
  let generation = 0
  let cooldownUntil = 0
  let syncing = null
  const queryCache = new Map()
  const inflight = new Map()

  function resolveSettings() {
    const c = typeof getVectorConfig === 'function' ? getVectorConfig() : null
    if (!c || c.enabled !== true) return null
    const baseUrl = String(c.baseUrl || '').trim().replace(/\/+$/, '').replace(/\/embeddings\/?$/i, '')
    const model = String(c.model || '').trim()
    if (!baseUrl || !model) return null
    try {
      const url = new URL(baseUrl)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
    } catch {
      return null
    }
    return {
      baseUrl,
      model,
      apiKey: String(c.apiKey || ''),
      dimensions: Math.max(0, Math.min(8192, Math.round(Number(c.dimensions) || 0))),
      batchSize: Math.max(1, Math.min(64, Math.round(Number(c.batchSize) || DEFAULT_BATCH))),
      queryTimeoutMs: Math.max(500, Math.min(15_000, Number(c.queryTimeoutMs) || DEFAULT_QUERY_TIMEOUT)),
      headers: parseHeaders(c.headers),
    }
  }

  function loadDisk() {
    if (loaded) return
    loaded = true
    const fp = indexFile()
    try {
      if (!existsSync(fp)) return
      const parsed = JSON.parse(readFileSync(fp, 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object' && !Array.isArray(parsed.items)) {
        data = {
          model: String(parsed.model || ''),
          base: String(parsed.base || ''),
          dims: Number.isInteger(parsed.dims) && parsed.dims > 0 ? parsed.dims : 0,
          items: Object.assign(Object.create(null), parsed.items),
        }
      }
    } catch {
      data = { model: '', base: '', dims: 0, items: Object.create(null) }
    }
  }

  function saveDisk() {
    try {
      mkdirSync(dir, { recursive: true })
      const fp = indexFile()
      const tmp = `${fp}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 7)}`
      writeFileSync(tmp, JSON.stringify({ model: data.model, base: data.base, dims: data.dims, items: data.items }), 'utf8')
      renameSync(tmp, fp)
    } catch (error) {
      log?.warn?.(`[little-notes] 向量索引保存失败：${error?.message || error}`)
    }
  }

  function prepare() {
    const c = resolveSettings()
    if (!c) return null
    loadDisk()
    const base = sha256(c.baseUrl)
    const idKey = JSON.stringify([c.baseUrl, c.model, c.apiKey, c.dimensions])
    if (idKey !== identity) {
      identity = idKey
      generation++
      cooldownUntil = 0
      queryCache.clear()
      inflight.clear()
    }
    if (data.model !== c.model || data.base !== base || (c.dimensions > 0 && data.dims > 0 && data.dims !== c.dimensions)) {
      data = { model: c.model, base, dims: c.dimensions || 0, items: Object.create(null) }
      queryCache.clear()
      saveDisk()
    }
    return { ...c, gen: generation, idKey }
  }

  function sameGeneration(c) {
    const cur = resolveSettings()
    return Boolean(cur && c.gen === generation && JSON.stringify([cur.baseUrl, cur.model, cur.apiKey, cur.dimensions]) === c.idKey)
  }

  async function requestEmbed(c, texts, timeoutMs) {
    if (!c || !texts.length || Date.now() < cooldownUntil) return null
    const ctrl = new AbortController()
    let timer = null
    try {
      const work = async () => {
        const headers = { 'Content-Type': 'application/json', ...c.headers }
        const hasAuth = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization')
        if (c.apiKey && !hasAuth) headers.Authorization = `Bearer ${c.apiKey}`
        const body = { model: c.model, input: texts.map((t) => String(t || '')) }
        if (c.dimensions > 0) body.dimensions = c.dimensions
        const res = await doFetch(`${c.baseUrl}/embeddings`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: ctrl.signal,
          redirect: 'error',
        })
        if (!res.ok) {
          const st = Number.isInteger(res.status) ? res.status : null
          const err = new Error(st ? `HTTP ${st}${STATUS_CODES[st] ? ' ' + STATUS_CODES[st] : ''}` : 'HTTP 请求失败')
          err.httpStatus = st
          throw err
        }
        const json = await res.json().catch(() => { throw new Error('向量响应不是有效 JSON') })
        if (!sameGeneration(c)) return null
        if (!Array.isArray(json?.data) || json.data.length !== texts.length) throw new Error('向量返回数量不符')
        const rows = [...json.data]
        if (rows.every((r) => Number.isInteger(r?.index))) rows.sort((a, b) => a.index - b.index)
        const vecs = rows.map((r) => toVector(r?.embedding))
        const expectedDims = data.dims || c.dimensions || vecs[0]?.length || 0
        if (!vecs.every((v) => validVector(v, expectedDims))) throw new Error('向量格式无效或维度不符')
        return vecs
      }
      const vecs = await Promise.race([
        work(),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            ctrl.abort()
            reject(new Error('请求超时'))
          }, timeoutMs)
        }),
      ])
      if (!vecs || !sameGeneration(c)) return null
      cooldownUntil = 0
      return vecs
    } catch (error) {
      if (sameGeneration(c)) {
        cooldownUntil = Date.now() + FAIL_COOLDOWN_MS
        log?.warn?.(`[little-notes] 向量服务暂不可用，降级关键词匹配：${sanitizeError(error, c)}`)
      }
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  async function queryVector(c, query) {
    const q = normalizeQuery(query)
    if (!q || Date.now() < cooldownUntil) return null
    const cacheKey = sha256(`${c.model}\0${c.dimensions}\0${q}`)
    const now = Date.now()
    const hit = queryCache.get(cacheKey)
    if (hit && now - hit.at < QUERY_CACHE_TTL && validVector(hit.vec, data.dims)) {
      queryCache.delete(cacheKey)
      queryCache.set(cacheKey, hit)
      return hit.vec
    }
    if (hit) queryCache.delete(cacheKey)
    if (inflight.has(cacheKey)) return inflight.get(cacheKey)

    const task = (async () => {
      const vecs = await requestEmbed(c, [q], c.queryTimeoutMs)
      const vec = vecs?.[0]
      if (!vec || !sameGeneration(c)) return null
      if (!data.dims) data.dims = vec.length
      if (queryCache.size >= QUERY_CACHE_MAX) queryCache.delete(queryCache.keys().next().value)
      queryCache.set(cacheKey, { vec, at: Date.now() })
      return vec
    })().finally(() => {
      if (inflight.get(cacheKey) === task) inflight.delete(cacheKey)
    })

    inflight.set(cacheKey, task)
    return task
  }

  function noteHashOf(entry) {
    const txt = formatNoteText(entry)
    return { txt, hash: sha256(txt) }
  }

  async function sync(entries) {
    const c = prepare()
    if (!c || !Array.isArray(entries) || Date.now() < cooldownUntil) return false
    if (syncing) return syncing

    syncing = (async () => {
      let changed = false
      const liveIds = new Set()
      const missing = []
      for (const e of entries) {
        if (!e || e.deletedAt || !e.id) continue
        liveIds.add(e.id)
        const { txt, hash } = noteHashOf(e)
        if (!txt) continue
        const cur = data.items[e.id]
        if (!cur || cur.hash !== hash || !validVector(cur.vec, data.dims)) {
          missing.push({ id: e.id, txt, hash })
        }
      }
      for (const id of Object.keys(data.items)) {
        if (!liveIds.has(id)) {
          delete data.items[id]
          changed = true
        }
      }
      for (let i = 0; i < missing.length; i += c.batchSize) {
        if (!sameGeneration(c) || Date.now() < cooldownUntil) break
        const batch = missing.slice(i, i + c.batchSize)
        const vecs = await requestEmbed(c, batch.map((x) => x.txt), SYNC_TIMEOUT)
        if (!vecs) break
        if (!data.dims && vecs[0]) data.dims = vecs[0].length
        for (let j = 0; j < batch.length; j++) {
          data.items[batch[j].id] = { hash: batch[j].hash, vec: vecs[j] }
        }
        changed = true
      }
      if (changed) saveDisk()
      return Date.now() >= cooldownUntil
    })().finally(() => {
      syncing = null
    })
    return syncing
  }

  async function upsert(entry) {
    if (!entry || !entry.id || entry.deletedAt) return false
    const c = prepare()
    if (!c || Date.now() < cooldownUntil) return false
    const { txt, hash } = noteHashOf(entry)
    if (!txt) return false
    const cur = data.items[entry.id]
    if (cur && cur.hash === hash && validVector(cur.vec, data.dims)) return true
    const vecs = await requestEmbed(c, [txt], SYNC_TIMEOUT)
    const vec = vecs?.[0]
    if (!vec) return false
    if (!data.dims) data.dims = vec.length
    data.items[entry.id] = { hash, vec }
    saveDisk()
    return true
  }

  function remove(id) {
    if (!id) return
    loadDisk()
    if (data.items[id]) {
      delete data.items[id]
      saveDisk()
    }
  }

  async function search(query, scopedEntries, { allEntries, limit = 3, minScore = 0.45 } = {}) {
    const c = prepare()
    if (!c || Date.now() < cooldownUntil) return null
    if (!Array.isArray(scopedEntries) || !scopedEntries.length) return []

    const activeAll = Array.isArray(allEntries) ? allEntries : scopedEntries
    const needSync = activeAll.some((e) => {
      if (!e || e.deletedAt || !e.id) return false
      const cur = data.items[e.id]
      if (!cur || !validVector(cur.vec, data.dims)) return true
      return cur.hash !== noteHashOf(e).hash
    })
    if (needSync) {
      await sync(activeAll)
      if (Date.now() < cooldownUntil) return null
    }

    const qVec = await queryVector(c, query)
    if (!qVec) return null

    const scored = []
    for (const entry of scopedEntries) {
      const rec = data.items[entry.id]
      if (!rec || !validVector(rec.vec, qVec.length)) continue
      const score = cosine(qVec, rec.vec)
      if (score >= minScore) scored.push({ entry, score })
    }
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, Math.max(1, limit))
  }

  return {
    sync,
    upsert,
    remove,
    search,
    clearCache: () => { queryCache.clear(); inflight.clear(); cooldownUntil = 0 },
    status: () => {
      loadDisk()
      return { model: data.model, dims: data.dims, count: Object.keys(data.items).length, cooldown: Date.now() < cooldownUntil }
    },
  }
}
