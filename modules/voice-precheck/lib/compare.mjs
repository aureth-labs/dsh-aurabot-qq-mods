// 把「本来想说的」和「转写出来的」放在一起比，看差得远不远。
// 不追求字字相同：嘴瓢、语气词、口水话都算正常，只要关键的几处没丢就行。

const FULL_WIDTH_START = 0xff01
const FULL_WIDTH_END = 0xff5e
const OFFSET = 0xfee0

/** 全角字母数字标点转成半角，方便后面比 */
export function toHalfWidth(text) {
  let out = ''
  for (const ch of String(text ?? '')) {
    const code = ch.codePointAt(0)
    if (code >= FULL_WIDTH_START && code <= FULL_WIDTH_END) {
      out += String.fromCodePoint(code - OFFSET)
    } else if (code === 0x3000) {
      out += ' '
    } else {
      out += ch
    }
  }
  return out
}

/** 去掉标点、空白和语气词，只留下真正承载信息的字 */
export function normalize(text) {
  const half = toHalfWidth(text).toLowerCase()
  const stripped = half.replace(/[\s，。！？、；：「」『』（）…—~·,.!?;:"'()\-]+/g, '')
  // 这些字在嘴里多几个少几个都不影响意思
  return stripped.replace(/[啊呀呢吧哦嘛啦哈嗯诶诶嘿哦哟]+/g, '')
}

/** 相邻两字一组，重复不上双 */
function bigrams(text) {
  const grams = new Map()
  const chars = Array.from(text)
  for (let i = 0; i < chars.length - 1; i += 1) {
    const gram = chars[i] + chars[i + 1]
    grams.set(gram, (grams.get(gram) || 0) + 1)
  }
  return grams
}

/** Sorensen–Dice 相似度，0 到 1，越大越像 */
export function similarity(a, b) {
  const left = bigrams(normalize(a))
  const right = bigrams(normalize(b))
  if (left.size === 0 && right.size === 0) return 1
  if (left.size === 0 || right.size === 0) return 0
  let hit = 0
  let total = 0
  for (const [gram, count] of left) {
    total += count
    hit += Math.min(count, right.get(gram) || 0)
  }
  for (const count of right.values()) total += count
  return total === 0 ? 0 : (2 * hit) / total
}

/** 找出原话里最要紧、丢了就变味的东西：数字、英文、引号里的名字 */
export function keyBits(text) {
  const plain = toHalfWidth(text)
  const bits = new Set()
  for (const match of plain.matchAll(/\d+(?:\.\d+)?/g)) bits.add(match[0])
  for (const match of plain.matchAll(/[A-Za-z]{2,}/g)) bits.add(match[0].toLowerCase())
  for (const match of plain.matchAll(/[「『"]([^」』"]{2,12})[」』"]/g)) bits.add(match[1])
  return [...bits]
}

/** 原话里有关键东西，转写里没有，单独拎出来说 */
export function missingBits(expected, actual) {
  const haystack = normalize(actual)
  const haystackRaw = toHalfWidth(actual).toLowerCase()
  return keyBits(expected).filter((bit) => {
    const needle = normalize(bit)
    if (needle && haystack.includes(needle)) return false
    return !haystackRaw.includes(bit.toLowerCase())
  })
}

/**
 * 判一下这条语音能不能发。
 * pass 能发；warn 能发但提醒一句；fail 别发，先重说。
 */
export function judge(expected, actual, options = {}) {
  const minScore = Number(options.minScore ?? 0.6)
  const minChars = Number(options.minChars ?? 2)
  const text = normalize(actual)
  const target = normalize(expected)
  const reasons = []

  if (text.length < minChars) {
    return {
      verdict: 'fail',
      score: 0,
      reasons: ['转写出来几乎没字，可能没录上，也可能根本没识别出来'],
      missing: [],
    }
  }

  const score = similarity(expected, actual)
  const missing = missingBits(expected, actual)

  if (!target) {
    // 没给原话，只能靠字数判断有没有开口
    return { verdict: score >= 0 ? 'warn' : 'warn', score, reasons: ['没给原本要说的话，只能确认有声音，内容对不对看不出来'], missing }
  }

  if (missing.length > 0) reasons.push('这几处没听出来：' + missing.join('、'))
  if (score < minScore) reasons.push(`跟原话只对得上 ${Math.round(score * 100)}%`)

  const verdict = missing.length > 0 || score < minScore ? 'fail' : score < minScore + 0.15 ? 'warn' : 'pass'
  if (verdict === 'warn' && reasons.length === 0) reasons.push('对得上，但有几处含糊，自己听一遍更稳')
  return { verdict, score, reasons, missing }
}

/** 给人看的一句话结论 */
export function describe(result) {
  const head = result.verdict === 'pass' ? '能发' : result.verdict === 'warn' ? '差不多，再听一遍' : '先别发'
  const tail = result.reasons.length > 0 ? '：' + result.reasons.join('；') : ''
  return head + tail
}
