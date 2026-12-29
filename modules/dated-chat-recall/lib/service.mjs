// 日期回忆的业务层：读设置、把内置流水与本地归档合并、做可见性隔离、维护保留期。

import { DayArchive, resolveStorageDir, normalizeRows } from './archive.mjs'
import { makeRecord, tombstoneKey, recordIdentityKey, renderDay, recordDay } from './records.mjs'
import { dayKey, isValidDayKey, normalizeRetentionDays, parseDayInput, retentionCutoff } from './time.mjs'

export const DEFAULTS = Object.freeze({
  enabled: true,
  storageDir: '',
  retentionDays: 30,
  persistMessages: false,
  maxRecallChars: 16000,
})

const HOUR = 3600_000
const CHAT_ID_RE = /^(private|group):\d+$/

export function normalizeMaxChars(value, fallback = DEFAULTS.maxRecallChars) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(50_000, Math.max(1000, Math.round(n)))
}

/**
 * @param {object} options
 * @param {object} options.api Aurabot 模块 API
 * @param {() => number} [options.now] 可注入时钟，便于测试保留期/相对日期
 */
export function createService({ api, now = () => Date.now() }) {
  const log = api.log || {}
  /** @type {Map<string, DayArchive>} */
  const archives = new Map()
  /** 已经尝试过“把内置流水回填进归档”的目录 */
  const backfilled = new Set()
  let lastPruneAt = 0

  const hub = () => api.core?.hub || null

  function settings() {
    const raw = api.settings?.() || {}
    const defaultDir = api.dataDir('archive')
    return {
      enabled: raw.enabled !== false,
      storageDir: resolveStorageDir(raw.storageDir, defaultDir, api.dataDir()),
      retentionDays: normalizeRetentionDays(raw.retentionDays, DEFAULTS.retentionDays),
      persistMessages: raw.persistMessages === true,
      maxRecallChars: normalizeMaxChars(raw.maxRecallChars),
    }
  }

  function archiveFor(dir) {
    let archive = archives.get(dir)
    if (!archive) {
      archive = new DayArchive({ directory: dir, log })
      archives.set(dir, archive)
    }
    return archive
  }

  function archiveNow() {
    const cfg = settings()
    return { cfg, archive: archiveFor(cfg.storageDir) }
  }

  function builtinDays() {
    try { return Array.isArray(hub()?.chatLogDays?.()) ? hub().chatLogDays().filter(isValidDayKey) : [] } catch (error) {
      log.debug?.(`往日回忆：读内置流水日期失败：${error.message}`)
      return []
    }
  }

  function builtinRows(day) {
    try {
      const rows = hub()?.chatLogOf?.(day)
      return Array.isArray(rows) ? rows : []
    } catch (error) {
      log.debug?.(`往日回忆：读内置流水 ${day} 失败：${error.message}`)
      return []
    }
  }

  /**
   * 把 Aurabot 自己还在保留期内的流水复制一份进持久化归档；已经存在的记录按指纹去重。
   * 只复制当前归属人格的流水，不读 DSH 会话或任何外部来源。
   */
  async function backfillArchive(archive, cfg) {
    const cutoff = retentionCutoff(now(), cfg.retentionDays)
    let added = 0
    let days = 0
    for (const day of builtinDays()) {
      if (day < cutoff) continue
      const recs = normalizeRows(builtinRows(day)).filter((r) => recordDay(r) === day)
      if (!recs.length) continue
      added += await archive.put(recs)
      days += 1
    }
    return { added, days }
  }

  async function ensureBackfilled(archive, cfg) {
    if (!cfg.enabled || !cfg.persistMessages) return 0
    const dir = cfg.storageDir
    if (backfilled.has(dir)) return 0
    backfilled.add(dir)
    try {
      const r = await backfillArchive(archive, cfg)
      if (r.added) log.info?.(`往日回忆：已把内置流水回填进归档 ${r.added} 条（${r.days} 天）`)
      return r.added
    } catch (error) {
      // 回填失败允许以后重试，不影响实时捕获。
      backfilled.delete(dir)
      throw error
    }
  }

  async function maybePrune(archive, cfg, force = false) {
    const at = now()
    if (!force && at - lastPruneAt < HOUR) return null
    lastPruneAt = at
    const r = await archive.prune({ now: at, retentionDays: cfg.retentionDays })
    if (r.removed.length) log.info?.(`往日回忆：已按保留 ${cfg.retentionDays} 天清理 ${r.removed.length} 个过期归档日`)
    return r
  }

  /** 实时持久化一条 `chat/log` 通知。返回是否真的新增了记录。 */
  async function capture(row) {
    const cfg = settings()
    if (!cfg.enabled || !cfg.persistMessages) return false
    const rec = makeRecord(row)
    if (!rec) return false
    const archive = archiveFor(cfg.storageDir)
    let backfilledNow = 0
    try { backfilledNow = await ensureBackfilled(archive, cfg) } catch (error) {
      log.warn?.(`往日回忆：回填失败，稍后重试：${error.message}`)
    }
    const added = await archive.put([rec])
    if (added || backfilledNow) await maybePrune(archive, cfg).catch((error) => log.warn?.(`往日回忆：清理过期归档失败：${error.message}`))
    return added > 0 || backfilledNow > 0
  }

  /** 定时/启动维护：开启时按当前保留期清理过期归档，并在开启逐条持久化时回填内置流水。 */
  async function maintenance({ backfill = false, force = true } = {}) {
    const cfg = settings()
    if (!cfg.enabled) return { skipped: true, pruned: null, added: 0 }
    const archive = archiveFor(cfg.storageDir)
    let added = 0
    if (backfill && cfg.persistMessages) {
      await ensureBackfilled(archive, cfg)
      // ensureBackfilled 只回填一次；这里再读一次总新增量会重复，保持 0 即可。
    }
    const pruned = force ? await maybePrune(archive, cfg, true) : await maybePrune(archive, cfg, false)
    return { skipped: false, pruned, added }
  }

  /**
   * 按日期读取回忆。
   * @param {{date:string, owner?:boolean, currentChatId?:string, onlyChat?:string, maxChars?:number}} options
   */
  async function recall({ date, owner = false, currentChatId = '', onlyChat = '', maxChars } = {}) {
    const cfg = settings()
    if (!cfg.enabled) return { ok: false, message: '「往日回忆」模块目前是关闭状态，无法按日期回看。' }
    let day
    try { day = parseDayInput(date, now()) } catch (error) { return { ok: false, message: error.message } }

    let scope = ''
    if (owner) {
      const wanted = String(onlyChat || '').trim()
      if (wanted && wanted !== 'all' && wanted !== '全部') {
        if (!CHAT_ID_RE.test(wanted)) return { ok: false, message: '聊天范围要写 private:QQ号、group:群号 或 all。' }
        scope = wanted
      }
    } else {
      if (!CHAT_ID_RE.test(String(currentChatId || ''))) return { ok: false, message: '当前聊天不在可回忆的 QQ 会话范围内。' }
      const wanted = String(onlyChat || '').trim()
      if (wanted && wanted !== 'all' && wanted !== '全部' && wanted !== currentChatId) return { ok: false, message: '只有主人能查看其他聊天的往日记录；这里只能回忆当前聊天。' }
      scope = currentChatId
    }

    const archive = archiveFor(cfg.storageDir)
    let archived = []
    try { archived = await archive.readDay(day) } catch (error) {
      return { ok: false, message: `读取归档失败：${error.message}` }
    }
    const builtRows = builtinRows(day)
    const tombstones = new Set()
    const merged = new Map()
    for (const raw of builtRows) {
      if (raw && typeof raw === 'object' && raw.forgottenAt) {
        const key = tombstoneKey(raw)
        if (key) tombstones.add(key)
        continue
      }
      const rec = makeRecord(raw)
      if (!rec) continue
      if (recordDay(rec) !== day) continue
      merged.set(rec.id, rec)
    }
    for (const rec of archived) {
      if (tombstones.has(recordIdentityKey(rec))) continue
      if (!merged.has(rec.id)) merged.set(rec.id, rec)
    }
    let records = [...merged.values()]
    if (scope) records = records.filter((r) => r.chatId === scope)
    const limit = maxChars === undefined ? cfg.maxRecallChars : normalizeMaxChars(maxChars)
    const rendered = renderDay(day, records, { maxChars: limit })
    return {
      ok: true, day, message: rendered.text, text: rendered.text,
      total: rendered.total, shown: rendered.shown, truncated: rendered.truncated, chats: rendered.chats,
      source: archived.length ? (builtRows.length ? 'archive+builtin' : 'archive') : 'builtin',
    }
  }

  /** `/往日 状态` 和 `/往日 索引` 用。 */
  async function status() {
    const cfg = settings()
    const archive = archiveFor(cfg.storageDir)
    const days = await archive.listDays()
    const stats = []
    for (const day of days.slice(-14)) stats.push(await archive.dayStats(day))
    const cutoff = retentionCutoff(now(), cfg.retentionDays)
    return {
      ...cfg,
      cutoff,
      builtinDays: builtinDays().length,
      archiveDays: days.length,
      archiveRecordsLast14: stats.reduce((n, s) => n + s.records, 0),
      recent: stats,
      listingPartial: days.length > stats.length,
    }
  }

  async function pruneNow() {
    const { cfg, archive } = archiveNow()
    return archive.prune({ now: now(), retentionDays: cfg.retentionDays })
  }

  async function deleteDay(day) {
    if (!isValidDayKey(day)) throw new Error('日期格式要 YYYY-MM-DD。')
    const { archive } = archiveNow()
    return archive.deleteDay(day)
  }

  async function clearArchive() {
    const { archive } = archiveNow()
    return archive.clear()
  }

  async function flush() {
    await Promise.all([...archives.values()].map((a) => a.flush()))
  }

  return { settings, capture, maintenance, recall, status, pruneNow, deleteDay, clearArchive, flush }
}

export { dayKey, parseDayInput, retentionCutoff }
