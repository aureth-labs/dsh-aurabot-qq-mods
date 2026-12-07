// 检索：把一本书切好的块建成倒排索引，用 BM25 打分。没有第三方依赖，纯内存。

import { tokenize } from './text.mjs'

const K1 = 1.2
const B = 0.75

/** 建索引：postings 是「词 → (块号 → 词频)」，lens 是每块的长度。 */
export function buildIndex(chunks) {
  const list = Array.isArray(chunks) ? chunks : []
  const postings = new Map()
  const lens = new Array(list.length)
  let total = 0
  for (let i = 0; i < list.length; i++) {
    const tokens = tokenize(list[i]?.text)
    lens[i] = tokens.length
    total += tokens.length
    const tf = new Map()
    for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1)
    for (const [token, count] of tf) {
      let bucket = postings.get(token)
      if (!bucket) postings.set(token, (bucket = new Map()))
      bucket.set(i, count)
    }
  }
  return { n: list.length, avgdl: list.length ? total / list.length : 0, postings, lens }
}

/**
 * 检索：返回 [{ at, score }]，按分数从高到低。
 * minScore 用来挡掉「只命中一个虚词」的噪声；默认只要命中就算。
 */
export function search(index, query, { limit = 5, minScore = 0 } = {}) {
  if (!index || !index.n) return []
  const terms = [...new Set(tokenize(query))]
  if (!terms.length) return []
  const scores = new Map()
  for (const term of terms) {
    const bucket = index.postings.get(term)
    if (!bucket) continue
    const df = bucket.size
    const idf = Math.log(1 + (index.n - df + 0.5) / (df + 0.5))
    for (const [at, tf] of bucket) {
      const len = index.lens[at] || 1
      const norm = 1 - B + (B * len) / (index.avgdl || 1)
      const score = idf * ((tf * (K1 + 1)) / (tf + K1 * norm))
      scores.set(at, (scores.get(at) || 0) + score)
    }
  }
  return [...scores.entries()]
    .filter(([, score]) => score > 0 && score >= minScore)
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(0, Number(limit) || 5))
    .map(([at, score]) => ({ at, score }))
}

/** 摘一句：在命中词附近开窗，窗内命中越多越好；两头加省略号。 */
export function makeSnippet(text, query, { width = 180 } = {}) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  const size = Math.max(60, Number(width) || 180)
  if (s.length <= size) return s
  const terms = [...new Set(tokenize(query))]
  let bestAt = 0
  let bestHits = -1
  const lower = s.toLowerCase()
  for (const term of terms) {
    let from = 0
    let guard = 0
    while (guard++ < 20) {
      const at = lower.indexOf(term, from)
      if (at < 0) break
      const from2 = Math.max(0, at - Math.floor(size / 3))
      const window = s.slice(from2, from2 + size).toLowerCase()
      let hits = 0
      for (const t of terms) if (window.includes(t)) hits += 1
      if (hits > bestHits) {
        bestHits = hits
        bestAt = from2
      }
      from = at + term.length
    }
  }
  const body = s.slice(bestAt, bestAt + size)
  return `${bestAt > 0 ? '…' : ''}${body}${bestAt + size < s.length ? '…' : ''}`
}
