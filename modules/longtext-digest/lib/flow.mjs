// 把切段、挑句、改写、入库串起来。
import { extractPoints, verdictOf } from './extract.mjs'
import { draftOf, recentDigests, rewritePoint, saveDigest } from './keep.mjs'
import { pickTop, rankParagraphs } from './split.mjs'

export function memoryOf(api) {
  try {
    return api.lazy?.('memory') || api.use?.('memory') || null
  } catch {
    return null
  }
}

/** 只看不记：先给重点，再给判断 */
export function digest(text, { limit = 5, points = 6 } = {}) {
  const flat = String(text ?? '').trim()
  if (!flat) return { ok: false, message: '给我一段字我才好挑' }
  const ranked = rankParagraphs(flat)
  const top = pickTop(flat, limit)
  const picked = extractPoints(flat, { limit: points })
  const verdict = verdictOf(flat)

  const lines = [`这段 ${flat.length} 字，切出 ${ranked.length} 段`]
  lines.push(verdict.worth ? `值得学：${verdict.why}` : `不用学：${verdict.why}`)
  if (top.length) {
    lines.push('最像重点的几段：')
    top.forEach((item, i) => lines.push(`${i + 1}. ${item.paragraph}`))
  }
  if (picked.length) {
    lines.push('能拿走的具体几句：')
    picked.forEach((item, i) => lines.push(`${i + 1}. [${item.kind}] ${item.sentence}`))
  }
  return { ok: true, verdict, top, picked, message: lines.join('\n') }
}

/**
 * 真入库。dryRun 时只给草稿，不碰记忆。
 * 每条都过一遍「四样齐不齐」，凑不全就留着草稿等人补。
 */
export async function keep(api, text, { aboutName = '爸爸', limit = 5, dryRun = true } = {}) {
  const picked = extractPoints(String(text ?? ''), { limit })
  if (picked.length === 0) {
    return { ok: true, added: [], drafts: [], message: '这段挑不出能拿走的东西，先不入库' }
  }
  const memory = memoryOf(api)
  if (!dryRun && (!memory || typeof memory.add !== 'function')) {
    return { ok: false, message: '记忆模块现在没在跑，存不进去' }
  }

  const added = []
  const drafts = []
  for (const point of picked) {
    const rewritten = await rewritePoint(api, point, { aboutName })
    if (!rewritten.ok) {
      drafts.push({ point, draft: draftOf(point, { aboutName }), why: rewritten.why })
      continue
    }
    if (dryRun) {
      drafts.push({ point, draft: rewritten.text, why: '还没入库' })
      continue
    }
    try {
      await memory.add({
        text: rewritten.text,
        aboutName,
        importance: point.kind === 'rule' ? 3 : 2,
        tags: ['长文提炼', point.kind],
        source: 'longtext-digest',
      })
      added.push({ text: rewritten.text, kind: point.kind })
    } catch (error) {
      drafts.push({ point, draft: rewritten.text, why: `写不进去：${error.message}` })
    }
  }

  saveDigest(api, {
    aboutName,
    total: String(text ?? '').length,
    added: added.length,
    drafts: drafts.length,
  })

  const lines = []
  if (added.length) {
    lines.push(`入库 ${added.length} 条：`)
    added.forEach((item, i) => lines.push(`${i + 1}. ${item.text}`))
  }
  if (drafts.length) {
    lines.push(`还剩 ${drafts.length} 条没落笔：`)
    drafts.forEach((item, i) => lines.push(`${i + 1}. ${item.draft}\n　（${item.why}）`))
  }
  return { ok: true, added, drafts, message: lines.join('\n') || '没有可入的' }
}

export function recent(api, limit = 5) {
  const items = recentDigests(api, limit)
  if (items.length === 0) return { ok: true, message: '还没提炼过什么' }
  return {
    ok: true,
    items,
    message: items.map((item) => `${String(item.at).slice(0, 16).replace('T', ' ')}｜${item.total} 字，入库 ${item.added} 条，留草稿 ${item.drafts} 条`).join('\n'),
  }
}
