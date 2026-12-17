// 记账用的解析：日期、金额、一句自然语言。不碰 api，方便单测。

export const ymd = (date = new Date()) => {
  const d = new Date(date)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export const today = () => ymd(new Date())

/** 把 2026-12-08 换成 Date（本地零点）。 */
export function parseYmd(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(String(text || '').trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const d = new Date(year, month - 1, day)
  // 反查一遍，挡住 2 月 30 号这种被 JS 顺延的写法
  if (Number.isNaN(d.getTime()) || d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null
  return d
}

/** 日期写法：今天/昨天/前天/12-05/12/05/12月5日/2026-12-05/3天前。 */
export function parseDateToken(token, now = new Date()) {
  const text = String(token || '').trim()
  if (!text) return null
  const base = new Date(now)
  base.setHours(0, 0, 0, 0)
  const shift = (days) => {
    const d = new Date(base)
    d.setDate(d.getDate() + days)
    return d
  }
  if (text === '今天' || text === '今日') return base
  if (text === '昨天' || text === '昨日') return shift(-1)
  if (text === '前天') return shift(-2)
  if (text === '明天') return shift(1)
  const ago = /^(\d{1,2})\s*天前$/u.exec(text)
  if (ago) return shift(-Number(ago[1]))
  const full = parseYmd(text)
  if (full) return full
  const md = /^(\d{1,2})[-/月](\d{1,2})日?$/u.exec(text)
  if (md) {
    const month = Number(md[1])
    const day = Number(md[2])
    if (month < 1 || month > 12 || day < 1 || day > 31) return null
    const year = month > base.getMonth() + 1 ? base.getFullYear() - 1 : base.getFullYear()
    const d = new Date(year, month - 1, day)
    if (Number.isNaN(d.getTime()) || d.getMonth() !== month - 1 || d.getDate() !== day) return null
    return d
  }
  return null
}

/** 金额：34 / 34.5 / 34.50 / ３４ 这类。负数当成收入前的写法，这里只管取数值。 */
export function parseAmount(token) {
  const text = String(token ?? '').trim().replace(/[，,\s元块钱]/gu, '')
  if (!text) return null
  if (!/^-?\d+(\.\d{1,2})?$/u.test(text)) return null
  const n = Number(text)
  if (!Number.isFinite(n) || n === 0) return null
  return Math.round(Math.abs(n) * 100) / 100
}

export const yuan = (n) => {
  const v = Math.round(Number(n || 0) * 100) / 100
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0$/u, '')
}

const EXPENSE_WORDS = ['花了', '花', '支出', '付了', '付', '买了', '买']
const INCOME_WORDS = ['收入', '收到', '进账', '赚了', '赚', '发了']

/** 从一句话里猜是支出还是收入，猜不出默认支出。 */
export function guessType(text) {
  const s = String(text || '')
  if (INCOME_WORDS.some((w) => s.includes(w))) return '收入'
  if (EXPENSE_WORDS.some((w) => s.includes(w))) return '支出'
  return '支出'
}

/**
 * 解析「/记 34 梅花肉 吃饭 菜市场」这类参数。
 * 金额必填；日期可以在任意位置（能被日期解析器认出来的那段）。
 */
export function parseEntryArg(arg, { now = new Date() } = {}) {
  const parts = String(arg || '').trim().split(/\s+/u).filter(Boolean)
  if (!parts.length) return { error: '写法：/记 金额 项目 [类别] [日期] [备注]' }
  let amount = null
  let date = null
  const rest = []
  for (const part of parts) {
    if (amount == null) {
      const n = parseAmount(part)
      if (n != null) {
        amount = n
        continue
      }
    }
    if (!date) {
      const d = parseDateToken(part, now)
      if (d) {
        date = d
        continue
      }
    }
    rest.push(part)
  }
  if (amount == null) return { error: `没看懂金额「${parts[0]}」，写法：/记 34 梅花肉 吃饭` }
  const item = rest.shift() || ''
  if (!item) return { error: '要写买了什么：/记 34 梅花肉 吃饭' }
  const category = rest.shift() || ''
  const note = rest.join(' ')
  return {
    entry: {
      date: ymd(date || now),
      item,
      amount,
      type: guessType(arg),
      category,
      note,
    },
  }
}
