// 外观锁：把一张角色卡变成「必须写进提示词的一段」和「出图前的体检」。
// 只做纯计算，不碰文件、不联网。

// 萝莉化/走形的默认词表。卡片可以自己加（banned 字段）。
export const DEFAULT_BANNED = [
  'chibi',
  'loli',
  'lolita',
  'child',
  'kid',
  'toddler',
  'super deformed',
  'young girl',
  'little girl',
  '萝莉',
  '幼女',
  '小女孩',
  '娃娃脸',
  'Q版',
]

// 数特征词时跳过这些，它们不承载外观信息
const STOP = new Set([
  'a', 'an', 'the', 'and', 'with', 'of', 'at', 'in', 'on', 'to', 'for', 'very',
  'both', 'her', 'his', 'its', 'is', 'are', 'not', 'no', 'from', 'by', 'as',
  'that', 'this', 'which', 'has', 'have', 'into', 'over', 'than', 'then',
])

const isAscii = (s) => /^[\x20-\x7e]+$/u.test(s)

/** 归一化：小写、标点压成空格、压掉多余空白。中英都适用。 */
export function norm(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[，,。;；:：、'"“”‘’()（）\[\]【】!！?？/\\|]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** 在文本里找某个词（英文按词边界，中文按子串）。 */
export function hasWord(text, word) {
  const hay = String(text || '')
  const needle = String(word || '').trim()
  if (!needle) return false
  if (!isAscii(needle)) return hay.toLowerCase().includes(needle.toLowerCase())
  const re = new RegExp(`(?:^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:$|[^a-z0-9])`, 'iu')
  return re.test(hay)
}

/** 卡片补默认值。 */
export function normalizeCard(input = {}) {
  const name = String(input.name || '').trim()
  return {
    name,
    aliases: (Array.isArray(input.aliases) ? input.aliases : []).map((x) => String(x).trim()).filter(Boolean),
    appearance: String(input.appearance || '').trim(),
    anchors: (Array.isArray(input.anchors) ? input.anchors : []).map((x) => String(x).trim()).filter(Boolean),
    banned: (Array.isArray(input.banned) ? input.banned : []).map((x) => String(x).trim()).filter(Boolean),
    heads: Number(input.heads) > 0 ? Number(input.heads) : 0,
    refImage: String(input.refImage || '').trim(),
    note: String(input.note || '').trim(),
  }
}

/**
 * 外观里的特征词：英文按单词挑（去掉虚词），中文按分句挑。
 * 体检时看这些词被覆盖了多少，比「整句必须一字不差」实用。
 */
export function featuresOf(card) {
  const c = normalizeCard(card)
  const out = []
  for (const seg of c.appearance.split(/[，,。;；\n]/u)) {
    const s = seg.trim()
    if (!s) continue
    if (isAscii(s)) {
      for (const w of norm(s).split(' ')) {
        if (w.length >= 3 && !STOP.has(w)) out.push(w)
      }
    } else if (s.length >= 2) {
      out.push(s.toLowerCase())
    }
  }
  return [...new Set(out)]
}

/** 硬锚点：卡上显式写的那几条，必须一字不落地出现。 */
export function anchorsOf(card) {
  return normalizeCard(card).anchors
}

/** 生成「外观锁」文本：她要原样放进提示词的那一段。 */
export function buildLock(card, { refExists = null } = {}) {
  const c = normalizeCard(card)
  if (!c.name) return ''
  const lines = [`【角色锁：${c.name}】`]
  if (c.appearance) lines.push(`外观（原样放进提示词，别改写）：${c.appearance}`)
  const anchors = anchorsOf(c)
  if (anchors.length) lines.push(`硬锚点（必须出现）：${anchors.join('；')}`)
  if (c.heads) {
    lines.push(`体型比例：${c.heads} 头身，成人比例，裆部在身高一半处，肩宽约 2.5 个头宽。不许画成三四头身的幼态。`)
  }
  const banned = [...new Set([...DEFAULT_BANNED, ...c.banned])]
  lines.push(`不许出现：${banned.join(', ')}`)
  if (c.refImage) {
    const state = refExists === false ? '（找不到这个文件，核对路径）' : refExists === true ? '（在）' : ''
    lines.push(`参考图：${c.refImage}${state}`)
  }
  if (c.note) lines.push(`备注：${c.note}`)
  lines.push('出图前用 char_check 过一遍提示词；覆盖不够或出现禁词就改好再画。')
  return lines.join('\n')
}

/** 体检一条提示词。 */
export function checkPrompt(text, card) {
  const c = normalizeCard(card)
  const body = String(text || '')
  const issues = []

  // 1. 硬锚点：一条都不能少
  const missing = anchorsOf(c).filter((w) => !hasWord(body, w))
  if (missing.length) issues.push(`缺锚点：${missing.join('；')}`)

  // 2. 特征覆盖：外观里的关键单词被写了多少
  const feats = featuresOf(c)
  const hit = feats.filter((w) => hasWord(body, w))
  const missed = feats.filter((w) => !hit.includes(w))
  const covered = feats.length ? Math.round((hit.length / feats.length) * 100) : 100
  if (feats.length && covered < 60) {
    issues.push(`外观覆盖只有 ${covered}%，缺：${missed.slice(0, 8).join('、')}`)
  }

  // 3. 禁词：萝莉/幼态
  const banned = [...new Set([...DEFAULT_BANNED, ...c.banned])].filter((w) => hasWord(body, w))
  if (banned.length) issues.push(`出现禁词：${banned.join(', ')}`)

  // 4. 头身比
  if (c.heads) {
    const found = [...body.matchAll(/(\d+(?:\.\d+)?)\s*(?:heads?\s*tall|头身)/giu)].map((m) => Number(m[1]))
    const off = found.filter((n) => Math.abs(n - c.heads) > 0.5)
    if (off.length) issues.push(`比例不对：写的是 ${off.join('/')} 头身，这张卡是 ${c.heads}`)
  }

  return { ok: issues.length === 0, issues, covered }
}

/** 从一句话里认出说的是哪个角色（名字或别名出现在文本里）。 */
export function matchCard(text, cards = []) {
  const hay = String(text || '')
  if (!hay) return null
  const list = cards.map(normalizeCard).filter((c) => c.name)
  // 名字长的优先，免得「林」把「林知秋」抢先认了
  const flat = []
  for (const c of list) {
    flat.push({ card: c, word: c.name })
    for (const alias of c.aliases) flat.push({ card: c, word: alias })
  }
  flat.sort((a, b) => b.word.length - a.word.length)
  const hit = flat.find((x) => hay.includes(x.word))
  return hit ? hit.card : null
}
