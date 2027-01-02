// 只读 Aurabot 自己写的日志：logs/aurabot-YYYY-MM-DD.log
// 行格式（core/logger.js）：`2026-12-29 19:30:24 [info] [imagegen] 本地画好了一张图…`
// 不写日志、不删日志、不改日志，只读尾部需要的部分。
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const LINE = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2}) \[([a-z]+)\] \[([^\]]+)\] ?([\s\S]*)$/
const DAY_FILE = /^aurabot-(\d{4}-\d{2}-\d{2})\.log$/

/** 日志目录里有哪些天（升序）。 */
export function logDays(dir) {
  try {
    return readdirSync(dir)
      .map((name) => (name.match(DAY_FILE) || [])[1])
      .filter(Boolean)
      .sort()
  } catch {
    return []
  }
}

export function logFileOf(dir, day) {
  return join(dir, `aurabot-${day}.log`)
}

/** 把一行日志拆成结构化记录；不是日志行返回 null。 */
export function parseLine(line) {
  const m = String(line || '').match(LINE)
  if (!m) return null
  const [, day, hh, mm, ss, level, area, text] = m
  const t = new Date(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)),
    Number(hh),
    Number(mm),
    Number(ss),
  ).getTime()
  return { day, t, time: `${hh}:${mm}:${ss}`, level, area, text }
}

/** 从文件尾部读一天日志（默认最多 768KB），首行被切断时丢掉。 */
export function readDay(dir, day, opts = {}) {
  const file = logFileOf(dir, day)
  if (!existsSync(file)) return { day, file, missing: true, lines: [], logs: [] }
  const tailBytes = Math.max(64 * 1024, Number(opts.tailBytes) || 768 * 1024)
  let text = ''
  try {
    const size = statSync(file).size
    const start = Math.max(0, size - tailBytes)
    const buf = Buffer.alloc(Math.max(0, size - start))
    const fd = openSync(file, 'r')
    try {
      readSync(fd, buf, 0, buf.length, start)
    } finally {
      closeSync(fd)
    }
    text = buf.toString('utf8')
    if (start > 0) text = text.slice(text.indexOf('\n') + 1)
  } catch (error) {
    return { day, file, missing: false, error: String(error?.message || error), lines: [], logs: [] }
  }
  const lines = text.split('\n')
  const logs = []
  for (const raw of lines) {
    const log = parseLine(raw)
    if (log) logs.push(log)
  }
  return { day, file, missing: false, lines, logs }
}

/** 读最近 N 天（默认 2 天），按时间升序返回所有结构化日志。 */
export function readRecentLogs(dir, days = 2, opts = {}) {
  const names = logDays(dir)
  const want = Math.max(1, Math.min(14, Number(days) || 2))
  const picked = names.slice(-want)
  const logs = []
  const files = []
  for (const day of picked) {
    const r = readDay(dir, day, opts)
    files.push({ day, missing: r.missing, error: r.error || null })
    for (const log of r.logs) logs.push(log)
  }
  logs.sort((a, b) => a.t - b.t)
  return { days: picked, files, logs }
}

function eventOf(log, category, extra = {}) {
  return {
    t: Number(log.t),
    day: log.day,
    time: log.time,
    level: log.level,
    area: log.area,
    text: String(log.text || ''),
    category,
    ...extra,
  }
}

/**
 * 把一条日志归到生图流程里的某一类。无关日志返回 null。
 * 类别：gateway / generated / saved / gen-failed / send-failed /
 *       send-uncertain / send-queued / policy-blocked
 */
export function classifyLog(log) {
  if (!log) return null
  const area = String(log.area || '').toLowerCase()
  const text = String(log.text || '')
  const level = String(log.level || '').toLowerCase()

  if (area === 'onebot') {
    const m = text.match(/QQ 网关[：:]?\s*(connected|connecting|stopped|disconnected)/i)
    if (m) return eventOf(log, 'gateway', { gateway: m[1].toLowerCase() })
    if (/已连上 QQ 网关/.test(text)) return eventOf(log, 'gateway', { gateway: 'connected' })
  }

  if (area === 'imagegen') {
    const m = text.match(/生图已存盘[：:]\s*(.+)$/)
    if (m) return eventOf(log, 'saved', { path: m[1].trim() })
  }

  if ((area === 'imagegen' || area === 'local') && /本地参考图重画好了|本地画好了一张图|本地画好了/.test(text)) {
    return eventOf(log, 'generated')
  }

  // 「发送结果不确定」优先于失败的笼统判定：它可能已经发出去了，不能按“重发”处理。
  if (/发送结果不确定|可能已经发出去了|可能已发出/.test(text)) {
    return eventOf(log, 'send-uncertain')
  }

  if (/且无法入队|无法入队|不放进补发队列/.test(text)) {
    return eventOf(log, 'send-failed', { reason: 'unqueueable' })
  }
  if (/发到\s+\S+\s+失败|图片发不出去|按路径发图失败|但没有发到\s*QQ|没能发送画图回复/.test(text)) {
    return eventOf(log, 'send-failed')
  }
  if (/已排队补发|放进补发队列|进入补发队列|已进补发队列/.test(text)) {
    return eventOf(log, 'send-queued')
  }
  if (/出站被策略拦下|被策略拦下|扩展模块拦下|出站策略.*(?:拦|拒)/.test(text)) {
    return eventOf(log, 'policy-blocked')
  }
  if (/生图失败|画图失败|没有返回图片|生图接口没有返回图片|没能画出/.test(text)) {
    return eventOf(log, 'gen-failed')
  }
  if ((area === 'imagegen' || area === 'local') && (level === 'warn' || level === 'error') && /失败|出错|超时|拒绝|不可用/.test(text)) {
    return eventOf(log, 'gen-failed')
  }
  return null
}

/** 只留下和生图链路有关的日志事件，按时间升序。 */
export function collectImageEvents(logs = []) {
  const events = []
  for (const log of logs) {
    const event = classifyLog(log)
    if (event) events.push(event)
  }
  events.sort((a, b) => a.t - b.t)
  return events
}
