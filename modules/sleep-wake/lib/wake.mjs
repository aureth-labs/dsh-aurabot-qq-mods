// 睡眠唤醒的纯逻辑：判断该不该叫醒、叫醒后说什么、怎么不重复打扰。
//
// 全部是纯函数，不碰 api、不读写文件，方便单测。
//
// 起因（主人的原话）：
//   「用户在她睡着时发来的消息被直接忽略，固定的七点作息也与用户实际起床时间不符。」
//
// 插件里 real-life 已经有「按睡眠阶段概率叫醒」的机制：
//   浅睡 0.65 / 深睡 0.12 / REM 0.30 / 刚躺下 1.0
// 但有两个问题：
//   1. 叫不醒的消息进 missedWhileAsleep 队列后，没人处理 —— 她醒来也不会提
//   2. 概率是「每次随机」，主人连着发三条也可能全被吞
//
// 这个模块补的是：
//   · 睡着时收到消息 → 判断该不该叫醒（按紧急程度加权，不是纯随机）
//   · 叫醒了 → 告诉她「刚才有人找你，说的是什么」
//   · 没叫醒 → 记下来，醒来时一并告诉她
//   · 起床时间跟主人实际作息走，不用固定七点

/** 紧急词：命中就大幅提高叫醒概率。 */
export const URGENT_WORDS = [
  '急', '救命', '快', '马上', '现在', '出事了', '不好', '崩了', '挂了',
  '醒醒', '起来', '找你', '在吗', '回我', '重要', '赶紧',
]

/** 纯道别：这类消息不该叫醒她。 */
export const GOODNIGHT_WORDS = [
  '晚安', '睡了', '睡吧', '好梦', '拜拜', '明天见', '早点睡', '我也睡了',
]

/** 睡眠阶段的基础叫醒概率（和插件 real-life 一致）。 */
export const STAGE_CHANCE = {
  light: 0.65,
  deep: 0.12,
  rem: 0.30,
}

/**
 * 这条消息有多「值得叫醒」。
 *
 * @param {string} text 消息正文
 * @param {object} o
 * @param {boolean} o.isOwner 是不是主人
 * @param {number} o.missedCount 这个人最近已经有多少条没回
 * @param {boolean} o.urgentHint 是否已判定为紧急
 * @returns {{ score: number, reasons: string[] }}
 *   score 0~1，越大越该叫醒
 */
export function urgencyOf(text, { isOwner = false, missedCount = 0, urgentHint = false } = {}) {
  const s = String(text || '')
  const reasons = []
  let score = isOwner ? 0.5 : 0.15
  if (isOwner) reasons.push('主人')

  // 纯道别：压到最低
  const pure = GOODNIGHT_WORDS.some((w) => s.includes(w)) && s.length <= 12
  if (pure) {
    reasons.push('只是道别')
    return { score: 0.02, reasons }
  }

  // 紧急词
  const hitUrgent = urgentHint || URGENT_WORDS.some((w) => s.includes(w))
  if (hitUrgent) {
    score += 0.35
    reasons.push('含紧急词')
  }

  // 连着发好几条：说明真的有事
  if (missedCount >= 1) {
    score += Math.min(0.3, missedCount * 0.15)
    reasons.push(`已连发 ${missedCount + 1} 条`)
  }

  // 长消息比短消息更可能是正事
  if (s.length >= 30) {
    score += 0.1
    reasons.push('话比较长')
  }

  // 只有问号：多半是随口一问，不急
  if (/^[?？\s]+$/.test(s)) {
    score -= 0.2
    reasons.push('只有问号')
  }

  return { score: Math.max(0, Math.min(1, score)), reasons }
}

/**
 * 综合判断该不该叫醒。
 *
 * 和插件的区别：插件是「阶段概率 + 随机」，这里是「阶段概率 × 紧急度加权」，
 * 更可预测 —— 主人连发三条一定叫得醒，陌生人发个「在吗」叫不醒。
 *
 * @param {object} o
 * @param {string} o.stage light / deep / rem
 * @param {number} o.urgency 0~1（urgencyOf 的结果）
 * @param {number} o.minutesAsleep 已经睡了多久
 * @param {boolean} o.forceAfter 连续未回达到这个条数就一定叫醒
 * @param {number} o.missedCount
 * @returns {{ wake: boolean, chance: number, reason: string }}
 */
export function shouldWake({ stage = 'light', urgency = 0.5, minutesAsleep = 0, forceAfter = 3, missedCount = 0 } = {}) {
  // 刚躺下 5 分钟内，主人找一定醒（和插件一致）
  if (minutesAsleep < 5 && urgency >= 0.4) {
    return { wake: true, chance: 1, reason: '刚躺下，主人找' }
  }

  // 连着发够多条：一定叫醒
  if (missedCount + 1 >= forceAfter) {
    return { wake: true, chance: 1, reason: `连发 ${missedCount + 1} 条` }
  }

  const base = STAGE_CHANCE[stage] ?? 0.4
  // 加权：紧急度高就抬高，低就压低。深睡时紧急度的影响更大（不然永远叫不醒）
  const weight = stage === 'deep' ? 0.85 : 0.55
  const chance = Math.max(0.02, Math.min(0.99, base * (1 - weight) + urgency * weight))

  return {
    wake: chance >= 0.5,
    chance: Math.round(chance * 100) / 100,
    reason: `${stage} 阶段，基础 ${base}，紧急度 ${Math.round(urgency * 100)}%`,
  }
}

/**
 * 叫醒之后该怎么跟她说。
 *
 * 不是「你有 N 条未读」这种机器话，而是「刚才有人找你，说的是什么」。
 */
export function wakePrompt({ missed = [], stage = 'light', ownerName = '主人', now = Date.now() } = {}) {
  const stageWord = stage === 'deep' ? '深睡' : stage === 'rem' ? '做梦' : '浅睡'
  const list = Array.isArray(missed) ? missed.filter((m) => m && m.text) : []
  if (!list.length) {
    return `你刚才在${stageWord}，被叫醒了。看看手机，有人找你。`
  }

  const fromOwner = list.filter((m) => m.isOwner)
  const others = list.filter((m) => !m.isOwner)
  const lines = []

  lines.push(`你刚才在${stageWord}，被叫醒了。`)
  lines.push('')

  if (fromOwner.length) {
    lines.push(`${ownerName}在你睡着的时候找过你：`)
    for (const m of fromOwner.slice(-3)) {
      const ago = Math.round((now - Number(m.at || now)) / 60000)
      lines.push(`- ${ago > 0 ? `${ago} 分钟前` : '刚才'}：「${String(m.text).slice(0, 80)}」`)
    }
  }
  if (others.length) {
    lines.push('')
    lines.push('还有别人也找过：')
    for (const m of others.slice(-2)) {
      lines.push(`- ${m.nickname || '有人'}：「${String(m.text).slice(0, 60)}」`)
    }
  }
  lines.push('')
  lines.push('现在回一句。就说你刚醒。')
  return lines.join('\n')
}

/**
 * 醒来时该不该主动提「你睡着时有人找过」。
 *
 * 规则：主人找过才提，而且不能是纯道别。
 */
export function shouldReportOnWake(missed = []) {
  const list = Array.isArray(missed) ? missed : []
  const fromOwner = list.filter((m) => m && m.isOwner && m.text)
  if (!fromOwner.length) return { report: false, reason: '主人没找过' }
  const real = fromOwner.filter((m) => !GOODNIGHT_WORDS.some((w) => String(m.text).includes(w)))
  if (!real.length) return { report: false, reason: '主人只是道别' }
  return { report: true, count: real.length, items: real }
}

/**
 * 从主人的实际作息推断「该几点起床」。
 *
 * 不用固定七点：看最近 N 天主人第一次说话的时间，取中位数。
 *
 * @param {Array<{at:number, isOwner:boolean}>} messages 最近的聊天记录
 * @param {number} days 看最近几天
 * @returns {{ hour: number, sampleCount: number } | null}
 */
export function inferWakeHour(messages, { days = 7, now = Date.now() } = {}) {
  const since = now - days * 86400_000
  const byDay = new Map()
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !m.isOwner) continue
    const at = Number(m.at) || 0
    if (at < since || at > now) continue
    const d = new Date(at)
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    const hour = d.getHours()
    // 只认「早上」的第一次说话（0-12 点）
    if (hour > 12) continue
    const prev = byDay.get(key)
    if (prev === undefined || hour < prev) byDay.set(key, hour)
  }
  if (byDay.size < 2) return null
  const hours = [...byDay.values()].sort((a, b) => a - b)
  const mid = hours[Math.floor(hours.length / 2)]
  return { hour: mid, sampleCount: hours.length }
}

/** 把「该几点醒」写成 'HH:00'。 */
export function hourToClock(hour) {
  const h = Math.max(0, Math.min(23, Math.round(Number(hour) || 0)))
  return `${String(h).padStart(2, '0')}:00`
}

/** 当天日期键。 */
export function dayKey(at = Date.now()) {
  const d = new Date(at)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
