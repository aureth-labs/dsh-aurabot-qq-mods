// 认一张图：先看配没配、再看图能不能读，最后才发出去。
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { askVision, describeTarget } from './client.mjs'
import { isRemote, readLocal } from './image.mjs'

const FILE = 'vision.jsonl'

export function configOf(settings = {}) {
  return {
    baseUrl: String(settings.baseUrl ?? '').trim(),
    apiKey: String(settings.apiKey ?? '').trim(),
    model: String(settings.model ?? '').trim(),
    maxTokens: Number(settings.maxTokens) || 600,
    timeoutMs: Number(settings.timeoutMs) || 45000,
  }
}

/** 配齐了没有，缺哪样说哪样 */
export function readiness(config) {
  const missing = []
  if (!config.baseUrl) missing.push('服务地址')
  if (!config.apiKey) missing.push('key')
  if (!config.model) missing.push('模型名')
  return { ready: missing.length === 0, missing }
}

function cacheKey(source, question) {
  return createHash('sha256').update(String(source) + '\u0000' + String(question)).digest('hex').slice(0, 32)
}

export function readCache(api, key) {
  try {
    const file = join(api.dataDir(), FILE)
    if (!existsSync(file)) return null
    const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const item = JSON.parse(lines[i])
        if (item.key === key && item.text) return item
      } catch {
        // 一行坏了不影响别的
      }
    }
    return null
  } catch {
    return null
  }
}

export function writeCache(api, record) {
  try {
    const dir = api.dataDir()
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, FILE), JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', 'utf8')
  } catch {
    // 缓存没写上不影响这一回
  }
}

/**
 * source 可以是本机路径，也可以是 http(s) 地址。
 * 认不出就返回失败，不编一句「看起来像猫」顶上。
 */
export async function look(api, source, { question = '', settings = {}, useCache = true, fetchImpl = fetch } = {}) {
  const config = configOf(settings)
  const state = readiness(config)
  if (!state.ready) {
    return {
      ok: false,
      why: `还没配好：缺 ${state.missing.join('、')}。配好之前我不硬猜图里是什么。`,
      missing: state.missing,
    }
  }

  const target = String(source ?? '').trim()
  if (!target) return { ok: false, why: '没给图' }

  const key = cacheKey(target, question)
  if (useCache) {
    const hit = readCache(api, key)
    if (hit) return { ok: true, text: hit.text, cached: true, kind: hit.kind }
  }

  let payload
  let kind
  if (isRemote(target)) {
    payload = { url: target }
    kind = 'remote'
  } else {
    const local = readLocal(target)
    if (!local.ok) return { ok: false, why: local.why }
    payload = { mime: local.mime, base64: local.base64 }
    kind = 'local'
  }

  const answer = await askVision(config, { ...payload, question }, { fetchImpl, timeoutMs: config.timeoutMs })
  if (!answer.ok) {
    return { ok: false, why: answer.why, kind, target: describeTarget(target) }
  }
  writeCache(api, { key, text: answer.text, kind })
  return { ok: true, text: answer.text, cached: false, kind, usage: answer.usage }
}

export function recentLooks(api, limit = 5) {
  try {
    const file = join(api.dataDir(), FILE)
    if (!existsSync(file)) return []
    const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    return lines.slice(-Math.max(1, limit)).map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    }).filter(Boolean)
  } catch {
    return []
  }
}
