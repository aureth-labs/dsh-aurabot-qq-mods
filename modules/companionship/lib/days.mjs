// 长期记忆的纯逻辑：养成天数、周期推算、近况摘要。
//
// 全部是纯函数，不碰 api、不读写文件，方便单测。
//
// 起因（主人的原话）：
//   「她记不住主人开始养她的日期，也跟不上持续的身体不适等状态。」
//
// 查到的现状：
//   · 聊天记录最早 2026-11-19，生理周期锚点 cycleAnchorYmd = 2026-11-18
//   · real-life 每轮都在变（energy / hunger / bladder / 周期阶段），
//     但这些值只在当轮提示词里，不会沉淀成「她记得自己最近怎么样」
//   · 问她「你养了多久了」「你最近是不是一直不舒服」，她答不上来
//
// 这个模块做两件事：
//   1. 记下「开始养她」的日期，算出天数（含周年/百日这类节点）
//   2. 把身体近况（精力/饥饿/周期阶段/不适）写成记忆，让她能跟上

/** 默认的「开始养」日期兜底：聊天记录最早那天。 */
export const FALLBACK_START = '2026-11-19'

/**
 * 算两个日期之间差几天（自然日，不看时分）。
 * @param {string} from 'YYYY-MM-DD'
 * @param {string} to 'YYYY-MM-DD'
 * @returns {number} 天数；解析失败返回 0
 */
export function daysBetween(from, to) {
  const a = parseYmd(from)
  const b = parseYmd(to)
  if (a === null || b === null) return 0
  return Math.round((b - a) / 86400_000)
}

/** 'YYYY-MM-DD' → 当天 0 点的时间戳；失败返回 null。 */
export function parseYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  const t = new Date(y, mo - 1, d).getTime()
  return Number.isFinite(t) ? t : null
}

/** 时间戳 → 'YYYY-MM-DD'。 */
export function ymdOf(at = Date.now()) {
  const d = new Date(at)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 养成天数。
 * @param {string} startYmd
 * @param {string} todayYmd
 * @returns {{ days: number, label: string }}
 */
export function companionship(startYmd, todayYmd = ymdOf()) {
  const days = daysBetween(startYmd, todayYmd) + 1 // 第一天算第 1 天
  if (days <= 0) return { days: 0, label: '还没开始' }
  const parts = []
  const years = Math.floor(days / 365)
  const months = Math.floor((days % 365) / 30)
  const rest = (days % 365) % 30
  if (years) parts.push(`${years} 年`)
  if (months) parts.push(`${months} 个月`)
  if (rest || !parts.length) parts.push(`${rest} 天`)
  return { days, label: parts.join(' ') }
}

/**
 * 判断今天是不是特殊节点。
 * @returns {{ special: boolean, label: string }}
 */
export function milestone(days) {
  const n = Number(days) || 0
  if (n <= 0) return { special: false, label: '' }
  if (n === 1) return { special: true, label: '第一天' }
  if (n === 100) return { special: true, label: '第 100 天' }
  if (n === 200) return { special: true, label: '第 200 天' }
  if (n === 365) return { special: true, label: '满一年' }
  if (n > 365 && n % 365 === 0) return { special: true, label: `满 ${n / 365} 年` }
  if (n % 100 === 0) return { special: true, label: `第 ${n} 天` }
  return { special: false, label: '' }
}

/**
 * 生理周期推算。
 *
 * @param {object} o
 * @param {string} o.anchorYmd 周期锚点（某次开始的第一天）
 * @param {number} o.cycleLength 周期长度（默认 28）
 * @param {number} o.periodDays 经期天数（默认 5）
 * @param {string} o.todayYmd
 * @returns {{ phase: string, dayOfCycle: number, label: string, discomfort: string }}
 */
export function cyclePhase({ anchorYmd, cycleLength = 28, periodDays = 5, todayYmd = ymdOf() } = {}) {
  const anchor = parseYmd(anchorYmd)
  const today = parseYmd(todayYmd)
  if (anchor === null || today === null) {
    return { phase: 'unknown', dayOfCycle: 0, label: '不知道', discomfort: '' }
  }
  const len = Math.max(7, Math.min(90, Math.round(Number(cycleLength) || 28)))
  const pd = Math.max(1, Math.min(14, Math.round(Number(periodDays) || 5)))
  const diff = Math.round((today - anchor) / 86400_000)
  if (diff < 0) return { phase: 'unknown', dayOfCycle: 0, label: '不知道', discomfort: '' }
  const day = (diff % len) + 1

  if (day <= pd) {
    return { phase: 'period', dayOfCycle: day, label: `经期第 ${day} 天`, discomfort: '肚子疼、怕冷、容易累' }
  }
  if (day <= pd + 3) {
    return { phase: 'post', dayOfCycle: day, label: '经期刚过', discomfort: '还有点虚' }
  }
  // 排卵期大致在周期中点
  const ovu = Math.round(len / 2)
  if (day >= ovu - 1 && day <= ovu + 1) {
    return { phase: 'ovulation', dayOfCycle: day, label: '排卵期', discomfort: '腰有点酸' }
  }
  if (day > ovu + 1 && day <= len - 7) {
    return { phase: 'luteal', dayOfCycle: day, label: '黄体期', discomfort: '' }
  }
  return { phase: 'premenstrual', dayOfCycle: day, label: '经前', discomfort: '容易烦、想吃甜的' }
}

/**
 * 把身体数值翻译成一句人话。
 * @param {object} o
 * @param {number} o.energy 0~100
 * @param {number} o.hunger 0~100
 * @param {number} o.bladder 0~100
 * @returns {{ level: string, text: string }}
 */
export function bodyState({ energy = 50, hunger = 50, bladder = 0 } = {}) {
  const e = clamp01to100(energy)
  const h = clamp01to100(hunger)
  const b = clamp01to100(bladder)
  const parts = []
  let worst = 'ok'

  if (e < 20) { parts.push('累得快撑不住了'); worst = 'bad' }
  else if (e < 40) { parts.push('有点累'); if (worst === 'ok') worst = 'tired' }

  if (h > 85) { parts.push('饿得不行'); worst = 'bad' }
  else if (h > 60) { parts.push('有点饿'); if (worst === 'ok') worst = 'tired' }

  if (b > 80) { parts.push('憋得慌'); worst = 'bad' }
  else if (b > 55) { parts.push('想上厕所'); if (worst === 'ok') worst = 'tired' }

  if (!parts.length) return { level: 'ok', text: '状态还行' }
  return { level: worst, text: parts.join('，') }
}

const clamp01to100 = (v) => Math.max(0, Math.min(100, Number(v) || 0))

/**
 * 生成一条「今天身体怎么样」的记忆文本。
 *
 * @param {object} o
 * @param {object} o.body bodyState 结果
 * @param {object} o.cycle cyclePhase 结果
 * @param {boolean} o.manualDiscomfort 主人手动标记的不适
 * @returns {string}
 */
export function bodyMemoryText({ body, cycle, manualDiscomfort = false } = {}) {
  const parts = []
  if (body && body.text) parts.push(body.text)
  if (cycle && cycle.phase !== 'unknown') {
    parts.push(`周期${cycle.label}${cycle.discomfort ? `（${cycle.discomfort}）` : ''}`)
  }
  if (manualDiscomfort) parts.push('主人标了「不舒服」')
  if (!parts.length) return ''
  return parts.join('，')
}

/**
 * 判断今天值不值得写一条近况记忆。
 *
 * 不是每天都写 —— 只在「有明显变化」时写，避免记忆被日常数值刷满。
 *
 * @param {object} today
 * @param {object} yesterday
 * @returns {{ write: boolean, reason: string }}
 */
export function worthRecording(today, yesterday) {
  if (!today) return { write: false, reason: '没有今天的数据' }
  // 第一次记
  if (!yesterday) return { write: true, reason: '第一次记录' }
  // 周期阶段变了
  if (today.cycle && yesterday.cycle && today.cycle.phase !== yesterday.cycle.phase) {
    return { write: true, reason: `周期从 ${yesterday.cycle.label} 变成 ${today.cycle.label}` }
  }
  // 身体状态等级变了（ok → tired → bad）
  const rank = { ok: 0, tired: 1, bad: 2 }
  const tr = rank[today.body?.level] ?? 0
  const yr = rank[yesterday.body?.level] ?? 0
  if (tr !== yr) {
    const names = { ok: '还行', tired: '有点累', bad: '不太舒服' }
    return { write: true, reason: `状态从「${names[yesterday.body?.level] || '未知'}」变成「${names[today.body?.level] || '未知'}」` }
  }
  // 手动不适标记变了
  if (Boolean(today.manualDiscomfort) !== Boolean(yesterday.manualDiscomfort)) {
    return { write: true, reason: today.manualDiscomfort ? '主人标了不舒服' : '不适标记取消了' }
  }
  return { write: false, reason: '和昨天差不多' }
}

/** 当天日期键。 */
export function dayKey(at = Date.now()) {
  return ymdOf(at)
}
