// 本地日历日与自然语言日期解析。归档按服务器本地时区切日，和 Aurabot 流水一致。

const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const RELATIVE = new Map([
  ['今天', 0], ['今日', 0],
  ['昨天', -1], ['昨日', -1],
  ['前天', -2], ['前日', -2],
  ['大前天', -3],
])

const pad = (n) => String(n).padStart(2, '0')

/** 毫秒时间戳 → 本地 YYYY-MM-DD。 */
export function dayKey(ms) {
  const d = new Date(Number(ms))
  if (!Number.isFinite(d.getTime())) throw new Error('时间戳无效')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 毫秒时间戳 → 本地 HH:mm:ss。 */
export function clock(ms) {
  const d = new Date(Number(ms))
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 严格的 YYYY-MM-DD，且必须是真实存在的日历日期。 */
export function isValidDayKey(value) {
  const s = String(value ?? '').trim()
  const m = DAY_KEY_RE.exec(s)
  if (!m) return false
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3])
  if (y < 1970 || mo < 1 || mo > 12 || d < 1 || d > 31) return false
  const probe = new Date(y, mo - 1, d, 12, 0, 0, 0)
  return probe.getFullYear() === y && probe.getMonth() === mo - 1 && probe.getDate() === d
}

function subtractCalendarDays(now, n) {
  const d = new Date(Number(now))
  if (!Number.isFinite(d.getTime())) throw new Error('当前时间无效')
  // 用正午做减法，避开夏令时切换日的 23/25 小时边界。
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() - n)
  return d
}

/**
 * 把“昨天 / 前天 / 3天前 / 2026-12-19 / 2026年12月19日”解析为 YYYY-MM-DD。
 * 只接受明确的过去日期（含今天）；不会猜测“那天”指的是哪天。
 */
export function parseDayInput(input, now = Date.now()) {
  const raw = String(input ?? '').trim()
  if (!raw) throw new Error('要回忆哪一天？请用「昨天」「前天」「3天前」或「YYYY-MM-DD」。')
  const compact = raw.replace(/\s+/g, '')
  if (RELATIVE.has(compact)) return dayKey(subtractCalendarDays(now, -RELATIVE.get(compact)).getTime())
  const ago = /^(\d{1,4})天前$/.exec(compact)
  if (ago) {
    const n = Number(ago[1])
    if (!Number.isInteger(n) || n < 0 || n > 3650) throw new Error('「N天前」的 N 要在 0～3650 之间。')
    return dayKey(subtractCalendarDays(now, n).getTime())
  }
  const m = /^(\d{4})(?:-|\/|年)(\d{1,2})(?:-|\/|月)(\d{1,2})日?$/.exec(compact)
  if (m) {
    const key = `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`
    if (isValidDayKey(key)) return key
    throw new Error(`「${raw}」不是真实存在的日期，请检查年月日。`)
  }
  throw new Error(`看不懂日期「${raw}」。请用「今天」「昨天」「前天」「3天前」或「2026-12-19」。`)
}

/** 保留天数：整数 1～3650，默认/非法值用 fallback。 */
export function normalizeRetentionDays(value, fallback = 30) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(3650, Math.max(1, Math.round(n)))
}

/** 保留最近 N 个日历日（含今天）：返回仍有效的最早日期。早于它的归档日文件才会被清理。 */
export function retentionCutoff(now, retentionDays) {
  const days = normalizeRetentionDays(retentionDays)
  return dayKey(subtractCalendarDays(now, days - 1).getTime())
}
