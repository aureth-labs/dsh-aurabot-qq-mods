/**
 * 学的东西存在一个 jsonl 里，一行一条，坏了就跳过那行，不整份丢。
 * 一条长这样：
 *   { id, want, done: ['see'], stuck: ['说到一半卡住'], made, updated }
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'learn.jsonl'

function safeParse(line) {
  try {
    const v = JSON.parse(line)
    return v && typeof v === 'object' && v.want ? v : null
  } catch {
    return null
  }
}

export function createStore(dir) {
  const base = String(dir || '.').trim() || '.'
  const file = join(base, FILE)

  function ensure() {
    if (!existsSync(base)) mkdirSync(base, { recursive: true })
  }

  function load() {
    try {
      if (!existsSync(file)) return []
      return readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map(safeParse)
        .filter(Boolean)
    } catch {
      return []
    }
  }

  function save(list) {
    ensure()
    const body = list.map((v) => JSON.stringify(v)).join('\n')
    writeFileSync(file, body ? body + '\n' : '', 'utf8')
  }

  /** 找一条：先按 want 全等，再按包含，找不到给 null。 */
  function find(list, want) {
    const w = String(want || '').trim()
    if (!w) return null
    return list.find((v) => v.want === w) || list.find((v) => v.want.includes(w) || w.includes(v.want)) || null
  }

  function upsert(patch) {
    const want = String(patch?.want || '').trim()
    if (!want) throw new Error('没说要学什么')
    const list = load()
    // 只有一模一样才算同一条；「把话说短」和「把话说短一点」是两件事，不能揉一起。
    const old = list.find((v) => v.want === want) || null
    const now = new Date().toISOString()
    const entry = old
      ? { ...old, ...patch, want: old.want, updated: now }
      : { id: 'lk_' + Math.random().toString(36).slice(2, 10), want, done: [], stuck: [], made: now, updated: now, ...patch }
    const next = old ? list.map((v) => (v === old ? entry : v)) : [...list, entry]
    save(next)
    return entry
  }

  return { file, load, save, find, upsert }
}
