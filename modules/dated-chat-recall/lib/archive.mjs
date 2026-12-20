// 本地逐日归档：<storageDir>/YYYY-MM-DD.jsonl，一天一个文件，只由本模块管理匹配该格式的文件。

import { appendFile, mkdir, readFile, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isAbsolute, resolve } from 'node:path'
import { homedir } from 'node:os'
import { isValidDayKey, normalizeRetentionDays, retentionCutoff, dayKey } from './time.mjs'
import { RECORD_VERSION, makeRecord, recordDay } from './records.mjs'

const DAY_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/
export const MAX_ARCHIVE_RECORDS_PER_DAY = 100_000

/**
 * 把面板里的存储目录归一成绝对路径。
 * 留空 → defaultDir（模块自己的 dataDir/archive）；支持 ~；相对路径相对模块 dataDir。
 */
export function resolveStorageDir(configured, defaultDir, baseDir = defaultDir) {
  const raw = String(configured ?? '').trim()
  if (!raw) return resolve(defaultDir)
  if (raw === '~') return homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return resolve(homedir(), raw.slice(2))
  return isAbsolute(raw) ? resolve(raw) : resolve(baseDir, raw)
}

export class DayArchive {
  /**
   * @param {{directory:string, log?:{warn?:Function,debug?:Function}}} options
   */
  constructor({ directory, log = null }) {
    this.directory = directory
    this.log = log
    /** @type {Map<string, Set<string>>} 已加载的当天记录 id 集合 */
    this.cache = new Map()
    /** 写操作串行化，避免同一毫秒内并发追加或回填时重复写。 */
    this.chain = Promise.resolve()
  }

  fileOf(day) {
    if (!isValidDayKey(day)) throw new Error(`无效的归档日期：${day}`)
    return join(this.directory, `${day}.jsonl`)
  }

  /** 读出某天全部记录；损坏的单行跳过，不影响其它行。 */
  async readDay(day) {
    const file = this.fileOf(day)
    let raw
    try { raw = await readFile(file, 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    const out = []
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line)
        if (row && typeof row === 'object' && typeof row.id === 'string' && typeof row.text === 'string' && Number.isFinite(Number(row.t)) && typeof row.chatId === 'string') {
          out.push(row)
        }
      } catch (error) {
        this.log?.debug?.(`往日回忆：跳过 ${day} 中一行无法解析的归档`)
      }
    }
    return out
  }

  async idsOf(day) {
    if (this.cache.has(day)) return this.cache.get(day)
    const ids = new Set((await this.readDay(day)).map((r) => r.id))
    this.cache.set(day, ids)
    return ids
  }

  /** 实际追加写入（不加锁的内部版本）。 */
  async _putNow(records) {
    if (!records.length) return 0
    const byDay = new Map()
    for (const record of records) {
      if (!record || typeof record.id !== 'string') continue
      const day = recordDay(record)
      if (!byDay.has(day)) byDay.set(day, [])
      byDay.get(day).push(record)
    }
    if (!byDay.size) return 0
    await mkdir(this.directory, { recursive: true })
    let added = 0
    for (const [day, list] of byDay) {
      const ids = await this.idsOf(day)
      const fresh = []
      const existing = ids.size
      for (const record of list) {
        if (ids.has(record.id)) continue
        if (existing + fresh.length >= MAX_ARCHIVE_RECORDS_PER_DAY) break
        ids.add(record.id)
        fresh.push(record)
      }
      if (!fresh.length) continue
      const payload = fresh.map((r) => JSON.stringify(r)).join('\n') + '\n'
      await appendFile(this.fileOf(day), payload, 'utf8')
      added += fresh.length
    }
    return added
  }

  /**
   * 写入若干条已经归一化的记录。跨天的记录会进入各自的本地日期文件。
   * 同一天内按记录指纹去重；返回真正新增的条数。
   */
  put(records) {
    const job = this.chain.then(() => this._putNow(records))
    // 某次写失败不能卡死后续写入；调用方拿到的仍是这一次的 rejection。
    this.chain = job.catch(() => {})
    return job
  }

  /** 等所有已排队的写入落盘。 */
  async flush() {
    await this.chain
  }

  /** 只列出合法日期文件对应的日期，升序。 */
  async listDays() {
    let entries
    try { entries = await readdir(this.directory, { withFileTypes: true }) } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    return entries.filter((e) => e.isFile() && DAY_FILE_RE.test(e.name)).map((e) => e.name.slice(0, 10)).sort()
  }

  /** 某天归档的状态：条数与字节数。 */
  async dayStats(day) {
    const file = this.fileOf(day)
    try {
      const [info, rows] = await Promise.all([stat(file), this.readDay(day)])
      return { day, exists: true, records: rows.length, bytes: info.size }
    } catch (error) {
      if (error?.code === 'ENOENT') return { day, exists: false, records: 0, bytes: 0 }
      throw error
    }
  }

  /**
   * 按保留天数清理本模块的日文件；不碰目录里的其它文件或子目录。
   * @returns {Promise<{cutoff:string,kept:string[],removed:string[]}>}
   */
  async prune({ now = Date.now(), retentionDays = 30 } = {}) {
    const days = normalizeRetentionDays(retentionDays)
    const cutoff = retentionCutoff(now, days)
    const present = await this.listDays()
    const kept = []
    const removed = []
    for (const day of present) {
      if (day < cutoff) {
        try { await unlink(this.fileOf(day)); removed.push(day) } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
        this.cache.delete(day)
      } else kept.push(day)
    }
    return { cutoff, kept, removed }
  }

  /** 删除一整个归档日（只影响模块自己的副本）。 */
  async deleteDay(day) {
    this.fileOf(day)
    await this.chain
    try { await unlink(this.fileOf(day)) } catch (error) {
      if (error?.code === 'ENOENT') { this.cache.delete(day); return false }
      throw error
    }
    this.cache.delete(day)
    return true
  }

  /** 清空本模块生成的所有日文件；不动目录中的其它内容。 */
  async clear() {
    await this.chain
    const removed = []
    for (const day of await this.listDays()) {
      try { await unlink(this.fileOf(day)); removed.push(day); this.cache.delete(day) } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    return removed
  }
}

/** 供测试与回填使用：原始流水数组 → 去重后的新记录。 */
export function normalizeRows(rows) {
  const out = []
  const seen = new Set()
  for (const raw of rows || []) {
    const rec = makeRecord(raw)
    if (!rec || seen.has(rec.id)) continue
    seen.add(rec.id)
    out.push(rec)
  }
  return out
}

export { RECORD_VERSION, dayKey }
