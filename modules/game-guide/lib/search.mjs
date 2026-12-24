// 攻略条目检索：中文按二元组 + 整词/整名命中打分，不依赖分词库。

import { normalize } from './format.mjs'

const SPLIT_RE = /[\s,，。、;；:：?？!！/|]+/

function bigrams(text) {
  const set = new Set()
  for (let i = 0; i < text.length - 1; i++) set.add(text.slice(i, i + 2))
  return [...set]
}

/**
 * 在 entries 里搜 query。
 * @returns {{ok: true, total: number, items: object[]}}
 */
export function searchEntries(entries, query, { kind = '', limit = 5 } = {}) {
  const raw = String(query ?? '').trim()
  const q = normalize(raw)
  if (!q) return { ok: false, error: 'query 不能为空：请写要查的关键词，比如「云穹港 送货任务」' }
  const wantKind = String(kind ?? '').trim().toLowerCase()
  const terms = raw.split(SPLIT_RE).map(normalize).filter(Boolean)
  const grams = bigrams(q)
  const max = Math.max(1, Math.min(20, Math.floor(Number(limit) || 5)))
  const hits = []

  for (const entry of entries) {
    if (wantKind && entry.type !== wantKind) continue
    const names = [entry.title, ...(entry.aliases || [])].map(normalize).filter(Boolean)
    let score = 0
    let exact = 0
    for (const name of names) {
      if (name === q) {
        score += 120
        exact = 1
      } else if (name.length >= 2 && q.includes(name)) {
        score += 70
      } else if (q.length >= 2 && name.includes(q)) {
        score += 60
      }
    }
    if (q.length === 1) {
      if (names.some((n) => n.includes(q))) score += 12
      else if (entry.norm.includes(q)) score += 1
    }
    for (const gram of grams) {
      if (names.some((n) => n.includes(gram))) score += 7
      if (entry.norm.includes(gram)) score += 1
    }
    for (const term of terms) {
      if (term.length < 2) continue
      if (names.some((n) => n.includes(term))) score += 20
      else if (entry.norm.includes(term)) score += 6
    }
    if (score > 0) hits.push({ entry, score, exact })
  }

  hits.sort((a, b) =>
    b.score - a.score ||
    b.exact - a.exact ||
    a.entry.title.length - b.entry.title.length ||
    a.entry.title.localeCompare(b.entry.title, 'zh'))
  return { ok: true, total: hits.length, items: hits.slice(0, max).map((h) => h.entry) }
}

/** 按 id 或精确名称找条目；找不到返回 null。 */
export function findEntry(entries, idOrName) {
  const raw = String(idOrName ?? '').trim()
  if (!raw) return null
  const byId = entries.find((e) => e.id === raw)
  if (byId) return byId
  const q = normalize(raw)
  if (!q) return null
  const exact = entries.find((e) =>
    normalize(e.title) === q || (e.aliases || []).some((alias) => normalize(alias) === q))
  if (exact) return exact
  const typed = raw.match(/^(task|recipe|level|guide)[:：]\s*(.+)$/)
  if (typed) {
    const name = normalize(typed[2])
    const hit = entries.find((e) => e.type === typed[1] && (normalize(e.title) === name || normalize(e.id) === normalize(raw)))
    if (hit) return hit
  }
  return null
}
