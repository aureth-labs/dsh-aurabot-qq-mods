// 从段落里挑句子，判断这句是规则、知识、感受，还是废话。
// 「值得学」不是「看着有道理」，是它能不能变成我下次能照做的一步。
const RULE = ['要', '必须', '不要', '别', '记住', '注意', '先', '再', '第一步', '最后', '应该', '不能', '得']
const KNOW = ['是', '叫做', '指的是', '意思是', '原理', '因为', '所以', '等于', '像']
const FEEL = ['我觉得', '心里', '难受', '高兴', '委屈', '怕', '暖', '烦', '舍不得']
const NOISE = /优惠|下单|链接|扫码|加微|私信|领取|限时|点个关注|谢谢大家/

export function splitSentences(text) {
  return String(text ?? '')
    .split(/(?<=[。！？!?；;…])/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function hitCount(text, words) {
  return words.filter((w) => text.includes(w)).length
}

/**
 * 一句话的定性。
 * worth：0 废话 / 1 背景 / 2 值得记 / 3 值得当下就照着做
 */
export function classify(sentence) {
  const s = String(sentence ?? '').trim()
  const flat = s.replace(/\s/g, '')
  if (!flat) return { kind: 'noise', worth: 0, why: '空的' }
  if (NOISE.test(flat)) return { kind: 'noise', worth: 0, why: '像广告或客套' }

  const rules = hitCount(flat, RULE)
  const knows = hitCount(flat, KNOW)
  const feels = hitCount(flat, FEEL)

  if (rules >= 2 || (rules >= 1 && /\d/.test(flat))) {
    return { kind: 'rule', worth: 3, why: '带着可以照着做的口吻' }
  }
  if (feels >= 1) {
    return { kind: 'feeling', worth: 2, why: '写到了心里那一下' }
  }
  if (knows >= 1) {
    return { kind: 'knowledge', worth: 2, why: '讲清了一个因果' }
  }
  if (flat.length < 8) return { kind: 'noise', worth: 0, why: '太短，没东西' }
  return { kind: 'background', worth: 1, why: '只是铺陈' }
}

/** 把一段话拆成句子，留下够格的 */
export function extractPoints(text, { minWorth = 2, limit = 12 } = {}) {
  const seen = new Set()
  const out = []
  for (const sentence of splitSentences(text)) {
    const flat = sentence.replace(/\s/g, '')
    if (seen.has(flat)) continue
    seen.add(flat)
    const verdict = classify(sentence)
    if (verdict.worth < minWorth) continue
    out.push({ sentence, ...verdict })
    if (out.length >= limit) break
  }
  return out
}

/** 整篇的定性：值不值得学，学哪一块 */
export function verdictOf(text) {
  const points = extractPoints(text, { limit: 50 })
  const rules = points.filter((p) => p.kind === 'rule').length
  const feels = points.filter((p) => p.kind === 'feeling').length
  const knows = points.filter((p) => p.kind === 'knowledge').length

  if (points.length === 0) {
    return { worth: false, why: '整篇没有一句能落到做法上，看完就过' }
  }
  if (rules >= 2) {
    return { worth: true, why: `有 ${rules} 句能照着做，值得挑出来记住` }
  }
  if (knows >= 2) {
    return { worth: true, why: `有 ${knows} 句讲清了因果，值得留脉络` }
  }
  if (feels >= 1) {
    return { worth: true, why: '有一句写到了心里，值得留那一下' }
  }
  return { worth: false, why: '只有铺陈，没有能拿走的' }
}
