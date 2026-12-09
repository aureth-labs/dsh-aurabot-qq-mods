// 角色卡的存取：一份 JSON 放在模块数据目录里。读写都走同步 fs，量小、够用。
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { normalizeCard } from './lock.mjs'

const FILE = 'cards.json'

function pathOf(dir) {
  return join(dir, FILE)
}

/** 读全部卡片；文件坏了就当空的，不炸。 */
export function loadCards(dir) {
  const p = pathOf(dir)
  try {
    if (!existsSync(p)) return []
    const raw = JSON.parse(readFileSync(p, 'utf8'))
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.cards) ? raw.cards : []
    return list.map((c) => ({ ...normalizeCard(c), ts: Number(c.ts) || 0 })).filter((c) => c.name)
  } catch {
    return []
  }
}

/** 整份写回；调用方保证 dir 存在。 */
export function saveCards(dir, cards) {
  mkdirSync(dir, { recursive: true })
  const list = (Array.isArray(cards) ? cards : []).map((c) => {
    const n = normalizeCard(c)
    return { ...n, ts: Number(c.ts) || Date.now() }
  })
  writeFileSync(pathOf(dir), JSON.stringify({ version: 1, cards: list }, null, 2) + '\n', 'utf8')
  return list
}

/** 按名字或别名找一张。 */
export function findCard(cards, name) {
  const key = String(name || '').trim().toLowerCase()
  if (!key) return null
  const list = (cards || []).map(normalizeCard)
  return (
    list.find((c) => c.name.toLowerCase() === key) ||
    list.find((c) => c.aliases.some((a) => a.toLowerCase() === key)) ||
    null
  )
}

/** 新增或覆盖一张卡，返回写好的列表。 */
export function upsertCard(dir, cards, patch) {
  const next = normalizeCard(patch)
  if (!next.name) throw new Error('角色卡要有名字')
  const list = (cards || []).map(normalizeCard).map((c) => ({ ...c }))
  const at = list.findIndex((c) => c.name === next.name)
  if (at >= 0) list[at] = { ...list[at], ...next, ts: Date.now() }
  else list.push({ ...next, ts: Date.now() })
  return saveCards(dir, list)
}

/** 删一张；返回删没删掉。 */
export function removeCard(dir, cards, name) {
  const list = (cards || []).map(normalizeCard)
  const next = list.filter((c) => c.name !== String(name || '').trim())
  if (next.length === list.length) return { removed: false, cards: list }
  return { removed: true, cards: saveCards(dir, next) }
}

/** 参考图存不存在（只认绝对路径，相对路径不算）。 */
export function refExists(p) {
  const v = String(p || '').trim()
  if (!v || !isAbsolute(v)) return null
  try {
    return statSync(v).isFile()
  } catch {
    return false
  }
}

/** 数据目录（建好）。 */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
  return dir
}

export { dirname }
