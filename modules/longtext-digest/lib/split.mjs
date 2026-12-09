// 长文先切碎，再给每一块打分。挑不准重点，多半是一上来就看整篇。
const SENTENCE_END = /(?<=[。！？!?；;…])/

export function normalize(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u3000]+/g, ' ')
    .trim()
}

/** 按空行切段；没有空行就按行；单段太长再按句号切 */
export function splitParagraphs(text, { maxLen = 320 } = {}) {
  const flat = normalize(text)
  if (!flat) return []
  let blocks = flat.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)
  if (blocks.length === 1) {
    blocks = flat.split(/\n/).map((x) => x.trim()).filter(Boolean)
  }
  const out = []
  for (const block of blocks) {
    if (block.length <= maxLen) {
      out.push(block)
      continue
    }
    let current = ''
    for (const sentence of block.split(SENTENCE_END)) {
      if ((current + sentence).length > maxLen && current) {
        out.push(current.trim())
        current = ''
      }
      current += sentence
    }
    if (current.trim()) out.push(current.trim())
  }
  return out
}

const MARK_STRONG = ['重点', '关键', '核心', '注意', '记住', '必须', '一定', '不要', '别', '最重要']
const MARK_MID = ['其实', '不过', '但是', '问题是', '所以', '因此', '结论', '总之', '换句话说', '说白了']
const MARK_WEAK = ['首先', '其次', '然后', '另外', '最后']

/**
 * 一段话值不值得留。
 * 高分理由：有态度词、有转折、有数字、有命令口吻；低分理由：像寒暄、像广告、太长没重点。
 */
export function scoreParagraph(text) {
  const s = String(text ?? '')
  const reasons = []
  let score = 0
  for (const word of MARK_STRONG) {
    if (s.includes(word)) {
      score += 3
      reasons.push(`有「${word}」`)
      break
    }
  }
  for (const word of MARK_MID) {
    if (s.includes(word)) {
      score += 2
      reasons.push(`有转折/结论（${word}）`)
      break
    }
  }
  for (const word of MARK_WEAK) {
    if (s.includes(word)) {
      score += 0.5
      reasons.push('是分点里的过渡句')
      break
    }
  }
  if (/\d/.test(s)) {
    score += 1
    reasons.push('带数字')
  }
  if (/^(嗯|哦|啊|好|在吗|你好|谢谢)[。！？~～\s]*$/.test(s)) {
    score -= 4
    reasons.push('是寒暄')
  }
  if (/优惠|下单|链接|扫码|加微|私信|领取|限时/.test(s)) {
    score -= 3
    reasons.push('像广告')
  }
  const len = s.replace(/\s/g, '').length
  if (len > 200) {
    score -= 1
    reasons.push('太长，一句里塞太多')
  }
  if (len < 9) {
    score -= 1
    reasons.push('太短')
  }
  return { score: round2(score), reasons }
}

function round2(n) {
  return Math.round(n * 100) / 100
}

/** 切完打分，从高到低返回，带原段落 */
export function rankParagraphs(text, { maxLen = 320 } = {}) {
  return splitParagraphs(text, { maxLen })
    .map((paragraph, index) => ({ paragraph, index, ...scoreParagraph(paragraph) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
}

export function pickTop(text, limit = 5, options = {}) {
  const ranked = rankParagraphs(text, options)
  const keep = ranked.filter((item) => item.score > 0).slice(0, Math.max(1, limit))
  return keep.length > 0 ? keep : ranked.slice(0, Math.max(1, limit))
}
