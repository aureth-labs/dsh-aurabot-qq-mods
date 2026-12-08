// 体检和批量改。记忆模块没在跑就直说，不假装扫过了。
import { describeVerdict, pickCopies, scoreEntry } from './detect.mjs'
import { describeRewrite, logRewrite, recentRewrites } from './log.mjs'
import { rewriteEntry } from './rewrite.mjs'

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
    id: String(raw.id ?? raw.key ?? raw._id ?? ''),
    text,
    about: raw.about ? String(raw.about) : '',
    aboutName: raw.aboutName ? String(raw.aboutName) : '',
    tags: Array.isArray(raw.tags) ? raw.tags : [],
  }
}

export async function listEntries(api, query = '') {
  const memory = memoryOf(api)
  if (!memory || typeof memory.list !== 'function') {
    return { ok: false, why: '记忆模块现在没在跑，翻不到库' }
  }
  let raw
  try {
    raw = await memory.list(query)
  } catch (error) {
    return { ok: false, why: `翻库出错了：${error.message}` }
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : []
  return { ok: true, items: list.map(normalize).filter(Boolean) }
}

/** 只看不改：列出最像照搬的那几条 */
export async function audit(api, { query = '', limit = 10 } = {}) {
  const listed = await listEntries(api, query)
  if (!listed.ok) return listed
  const copies = pickCopies(listed.items, { limit })
  const detail = copies.map((item) => ({
    id: item.entry.id,
    text: item.entry.text,
    copy: item.copy,
    verdict: item.verdict,
    reasons: item.reasons,
  }))
  const lines = detail.length === 0
    ? [`翻了 ${listed.items.length} 条，都还像自己的话`]
    : detail.map((item, i) => `${i + 1}. ${item.text}\n　${describeVerdict(item)}`)
  return {
    ok: true,
    total: listed.items.length,
    copies: detail,
    message: `翻到 ${listed.items.length} 条，像照搬的有 ${detail.length} 条\n` + lines.join('\n'),
  }
}

/** 体检一条指定文本，用于写入前先照一照 */
export function inspect(text) {
  const result = scoreEntry({ text })
  return { ...result, message: describeVerdict(result) }
}

/**
 * 批量改。
 * dryRun 时只说要改哪几条，不动库。
 */
export async function sweep(api, { query = '', limit = 5, dryRun = true } = {}) {
  const found = await audit(api, { query, limit })
  if (!found.ok) return found
  if (found.copies.length === 0) return { ...found, changed: [], skipped: [] }
  if (dryRun) {
    return {
      ...found,
      dryRun: true,
      message: found.message + '\n\n（只是先看看，没动库；要改就说一声）',
    }
  }

  const memory = memoryOf(api)
  if (!memory || typeof memory.update !== 'function') {
    return { ok: false, why: '记忆模块现在改不了（update 不可用）' }
  }

  const changed = []
  const skipped = []
  for (const item of found.copies) {
    const rewritten = await rewriteEntry(api, item)
    if (!rewritten.ok) {
      skipped.push({ id: item.id, why: rewritten.why })
      continue
    }
    try {
      await memory.update(item.id, { text: rewritten.text })
      logRewrite(api, { id: item.id, before: item.text, after: rewritten.text })
      changed.push({ id: item.id, before: item.text, after: rewritten.text })
    } catch (error) {
      skipped.push({ id: item.id, why: `写回失败：${error.message}` })
    }
  }

  const lines = []
  if (changed.length) {
    lines.push(`改好了 ${changed.length} 条：`)
    changed.forEach((item, i) => lines.push(`${i + 1}. ${item.before}\n　→ ${item.after}`))
  }
  if (skipped.length) {
    lines.push(`没改成 ${skipped.length} 条：`)
    skipped.forEach((item) => lines.push(`${item.id}：${item.why}`))
  }
  return { ok: true, changed, skipped, message: lines.join('\n') || '这一轮没有可改的' }
}

export function recent(api, limit = 5) {
  const items = recentRewrites(api, limit)
  if (items.length === 0) return { ok: true, message: '还没有改写过什么' }
  return { ok: true, items, message: items.map(describeRewrite).join('\n\n') }
}
