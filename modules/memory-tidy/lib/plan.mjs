// 把库里薄的条目挑出来，排个队，一次整理几条。
import { describeMissing, judge } from './dims.mjs'

export function memoryOf(api) {
  try {
    return api.lazy?.('memory') || api.use?.('memory') || null
  } catch {
    return null
  }
}

function normalize(raw) {
  if (!raw || typeof raw !== 'object') return null
  const text = String(raw.text ?? raw.content ?? '').trim()
  if (!text) return null
  return {
    id: String(raw.id ?? raw.key ?? ''),
    text,
    about: raw.about ? String(raw.about) : '',
    aboutName: raw.aboutName ? String(raw.aboutName) : '',
    tags: Array.isArray(raw.tags) ? raw.tags : [],
  }
}

export async function listEntries(api, query = '') {
  const memory = memoryOf(api)
  if (!memory || typeof memory.list !== 'function') {
    return { ok: false, why: '记忆模块没在跑，翻不到库' }
  }
  let raw
  try {
    raw = await memory.list(query)
  } catch (error) {
    return { ok: false, why: `翻库出错：${error.message}` }
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : []
  return { ok: true, items: list.map(normalize).filter(Boolean) }
}

/** 体检 + 排队：缺得越多的排越前 */
export async function plan(api, { query = '', limit = 8, minScore = 0.6 } = {}) {
  const listed = await listEntries(api, query)
  if (!listed.ok) return listed
  const judged = listed.items
    .map((entry) => {
      const verdict = judge(entry)
      return { entry, ...verdict, why: describeMissing(verdict.missing) }
    })
    .sort((a, b) => a.score - b.score)
  const thin = judged.filter((item) => item.score < minScore && item.entry.id).slice(0, Math.max(1, limit))
  return {
    ok: true,
    total: listed.items.length,
    thin,
    message: thin.length === 0
      ? `翻了 ${listed.items.length} 条，都还站得住`
      : `翻了 ${listed.items.length} 条，有 ${thin.length} 条该补：\n` +
        thin.map((item, i) => `${i + 1}. ${item.entry.text}\n　${item.why}`).join('\n'),
  }
}
