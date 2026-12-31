export const PRICING = Object.freeze({
  source: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
  checkedAt: '2026-12-31',
  currency: 'CNY',
  unit: 'tokens',
  schedule: '北京时间周一至周五（不含中国法定节假日）09:00–12:00、14:00–18:00 为高峰；其余时段为空闲。',
  models: Object.freeze({
    'deepseek-flash': Object.freeze({
      displayName: 'DeepSeek-V4.1-Flash-1214',
      peak: Object.freeze({cacheHit: 0.04, cacheMiss: 2, output: 8}),
      offPeak: Object.freeze({cacheHit: 0.02, cacheMiss: 1, output: 4}),
    }),
    'deepseek-v4-pro': Object.freeze({
      displayName: 'DeepSeek-V4-Pro-0813',
      peak: Object.freeze({cacheHit: 0.30, cacheMiss: 9, output: 27}),
      offPeak: Object.freeze({cacheHit: 0.15, cacheMiss: 4.5, output: 13.5}),
    }),
  }),
})

const HOLIDAY_CALENDAR = {
  2026: {
    '元旦': ['01-01', '01-03'],
    '春节': ['02-15', '02-23'],
    '清明节': ['04-04', '04-06'],
    '劳动节': ['05-01', '05-05'],
    '端午节': ['06-19', '06-21'],
    '中秋节': ['09-25', '09-27'],
    '国庆节': ['10-01', '10-07'],
  },
  2027: {
    '元旦': ['01-01', '01-03'],
    '春节': ['02-05', '02-13'],
    '清明节': ['04-03', '04-05'],
    '劳动节': ['05-01', '05-05'],
    '端午节': ['06-09', '06-09'],
    '中秋节': ['09-15', '09-15'],
    '国庆节': ['10-01', '10-07'],
  },
}

function expandCalendar() {
  const dates = new Map()
  for (const [year, holidays] of Object.entries(HOLIDAY_CALENDAR)) {
    for (const [name, [first, last]] of Object.entries(holidays)) {
      const start = Date.UTC(Number(year), Number(first.slice(0, 2)) - 1, Number(first.slice(3, 5)))
      const end = Date.UTC(Number(year), Number(last.slice(0, 2)) - 1, Number(last.slice(3, 5)))
      for (let time = start; time <= end; time += 86400000) {
        dates.set(new Date(time).toISOString().slice(0, 10), name)
      }
    }
  }
  return dates
}

const HOLIDAYS = expandCalendar()
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const periodNames = {peak: '高峰时段', offPeak: '空闲时段'}

const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
export function beijingParts(at = new Date()) {
  const fields = Object.fromEntries(formatter.formatToParts(at).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]))
  return {year: fields.year, month: fields.month, day: fields.day, hour: fields.hour, minute: fields.minute, second: fields.second}
}

export function classifyBeijingTime(at = new Date()) {
  const p = beijingParts(at)
  const pad = n => String(n).padStart(2, '0')
  const date = `${p.year}-${pad(p.month)}-${pad(p.day)}`
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
  const holiday = HOLIDAYS.get(date)
  const calendarKnown = Object.hasOwn(HOLIDAY_CALENDAR, p.year)
  const weekend = weekday === 0 || weekday === 6
  const minutes = p.hour * 60 + p.minute
  const inPeakWindow = (minutes >= 540 && minutes < 720) || (minutes >= 840 && minutes < 1080)
  const peak = !weekend && !holiday && inPeakWindow
  let reason
  if (weekend) reason = '周末全天空闲'
  else if (holiday) reason = `法定节假日（${holiday}）全天空闲`
  else if (!calendarKnown) reason = '该年份节假日表未收录，暂按工作日窗口保守判断'
  else if (inPeakWindow) reason = '工作日高峰窗口'
  else reason = '工作日非高峰窗口'
  return {
    period: peak ? 'peak' : 'offPeak',
    label: periodNames[peak ? 'peak' : 'offPeak'],
    date, weekday: WEEKDAYS[weekday], isWeekend: weekend, isHoliday: Boolean(holiday), holiday: holiday ?? null,
    calendarKnown, reason,
    beijingTime: `${date} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`,
  }
}

export function getModelPricing(model) {
  const entry = PRICING.models[model]
  if (!entry) throw new Error(`未收录模型 ${model} 的官方价格`)
  return entry
}

export function costBreakdown(usage, rates) {
  const hit = usage.cacheReadTokens ?? 0
  const miss = usage.inputTokens + (usage.cacheWriteTokens ?? 0)
  const output = usage.outputTokens
  for (const [name, value] of Object.entries({hit, miss, output})) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`无效的 ${name} token 数`)
  }
  const cost = (tokens, rate) => tokens * rate / 1_000_000
  const hitCost = cost(hit, rates.cacheHit)
  const missCost = cost(miss, rates.cacheMiss)
  const outputCost = cost(output, rates.output)
  return {cacheHitTokens: hit, cacheMissTokens: miss, outputTokens: output, cacheHitCost: hitCost, cacheMissCost: missCost, outputCost, totalCost: hitCost + missCost + outputCost}
}

