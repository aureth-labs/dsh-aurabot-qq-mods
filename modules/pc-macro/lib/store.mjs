// store.mjs —— 宏的存取与校验
//
// 宏存在模块数据目录的 macros.json 里（plugins-data/aurabot/modules-data/pc-macro/）。
// 文件来自「录制」，但读的时候一律当不可信数据处理：事件名白名单、数字范围、
// 步数上限、名字合法性都要过一遍，坏数据直接丢掉，不让它进回放。
//
// 为什么要有上限：一条宏最多 4000 步；再多既没意义，也会让回放变成「按住机器不放」。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 宏名：中文、字母、数字、下划线、连字符，1~24 个字（会拿来当命令参数，别放空格）。 */
export const NAME_RE = /^[\w\u4e00-\u9fa5-]{1,24}$/

/** 一条宏最多多少步。 */
export const MAX_STEPS = 4000

/** 最多存多少条宏。 */
export const MAX_MACROS = 40

/** 允许的事件：键按下/抬起、左中右键按下/抬起、滚轮、鼠标移动。 */
const EVENTS = new Set(['kd', 'ku', 'md', 'mu', 'rd', 'ru', 'cd', 'cu', 'wu', 'mm'])

/** 名字合不合法。 */
export function isValidName(name) {
  return NAME_RE.test(String(name || ''))
}

/** 单个数字字段：必须是有限整数，夹在 [min, max] 里，不合格返回 null。 */
function intOrNull(value, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  const i = Math.trunc(n)
  if (i < min || i > max) return null
  return i
}

/**
 * 清洗一步事件。返回 { e, t, vk?, x?, y?, d? } 或 null。
 * 坐标允许负数（多显示器主屏左边 / 上边），但给个合理范围免得是坏数据。
 */
export function sanitizeStep(step) {
  if (!step || typeof step !== 'object') return null
  const e = String(step.e || '')
  if (!EVENTS.has(e)) return null
  const t = intOrNull(step.t, 0, 60 * 60 * 1000)
  if (t === null) return null
  if (e === 'kd' || e === 'ku') {
    const vk = intOrNull(step.vk, 1, 255)
    if (vk === null) return null
    return { e, t, vk }
  }
  const x = intOrNull(step.x, -32_768, 32_768)
  const y = intOrNull(step.y, -32_768, 32_768)
  if (x === null || y === null) return null
  if (e === 'wu') {
    const d = intOrNull(step.d, -100_000, 100_000)
    if (d === null) return null
    return { e, t, x, y, d }
  }
  return { e, t, x, y }
}

/** 清洗一串事件：去掉坏的、保证 t 单调不减、超过上限就截断。 */
export function sanitizeSteps(list) {
  const source = Array.isArray(list) ? list : []
  const out = []
  let lastT = 0
  for (const raw of source) {
    const step = sanitizeStep(raw)
    if (!step) continue
    if (step.t < lastT) step.t = lastT
    lastT = step.t
    out.push(step)
    if (out.length >= MAX_STEPS) break
  }
  return out
}

/** 空数据库。 */
export function emptyDb() {
  return { version: 1, macros: {} }
}

/** 从 JSONL 录制的文本里解析出 { fg, steps, durationMs, why }。 */
export function parseRecording(text) {
  const lines = String(text || '').split(/\r?\n/)
  let fg = ''
  let why = ''
  let durationMs = 0
  const steps = []
  for (const line of lines) {
    const raw = line.trim()
    if (!raw || raw[0] !== '{') continue
    let obj = null
    try {
      obj = JSON.parse(raw)
    } catch {
      continue
    }
    if (!obj || typeof obj !== 'object') continue
    if (obj.e === 'start') {
      fg = String(obj.fg || '').slice(0, 80)
      continue
    }
    if (obj.e === 'stop') {
      why = String(obj.why || '')
      durationMs = intOrNull(obj.ms, 0, 60 * 60 * 1000) || 0
      continue
    }
    const step = sanitizeStep(obj)
    if (step) steps.push(step)
  }
  const trimmed = sanitizeSteps(steps)
  if (!durationMs && trimmed.length) durationMs = trimmed[trimmed.length - 1].t
  return { fg, why, durationMs, steps: trimmed }
}

/**
 * 建一个宏仓库。dir 通常是 api.dataDir()。
 * 每次操作都重读文件：面板/别的进程可能刚改过，缓存反而会拿到旧数据。
 */
export function createStore(dir) {
  const file = join(dir, 'macros.json')

  const load = () => {
    if (!existsSync(file)) return emptyDb()
    try {
      const db = JSON.parse(readFileSync(file, 'utf8'))
      if (!db || typeof db !== 'object' || !db.macros || typeof db.macros !== 'object') return emptyDb()
      return { version: 1, macros: db.macros }
    } catch {
      return emptyDb()
    }
  }

  const save = (db) => {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8')
    renameSync(tmp, file)
  }

  /** 宏的摘要（列表用，不带 steps）。 */
  const summaryOf = (name, macro) => ({
    name,
    steps: Array.isArray(macro.steps) ? macro.steps.length : 0,
    durationMs: Number(macro.durationMs) || 0,
    createdAt: Number(macro.createdAt) || 0,
    fg: String(macro.fg || ''),
    runs: Number(macro.runs) || 0,
    lastRunAt: Number(macro.lastRunAt) || 0,
    confirmedAt: Number(macro.confirmedAt) || 0,
  })

  return {
    file,

    /** 全部宏的摘要，按创建时间倒序。 */
    list() {
      const db = load()
      return Object.entries(db.macros)
        .map(([name, macro]) => summaryOf(name, macro))
        .sort((a, b) => b.createdAt - a.createdAt)
    },

    /** 取一条完整宏（steps 已清洗）；没有返回 null。 */
    get(name) {
      const db = load()
      const macro = db.macros[String(name || '')]
      if (!macro) return null
      return { ...summaryOf(name, macro), steps: sanitizeSteps(macro.steps) }
    },

    /** 存一条宏；名字不合法或没有有效步骤返回 { ok:false, message }。 */
    put(name, { steps, fg = '', durationMs = 0, createdAt = Date.now() } = {}) {
      if (!isValidName(name)) return { ok: false, message: '宏名只能中文、字母、数字、下划线、连字符，1~24 个字' }
      const clean = sanitizeSteps(steps)
      if (!clean.length) return { ok: false, message: '这一步没录到操作（键盘鼠标都没有动静），换一次再试' }
      const db = load()
      if (!db.macros[name] && Object.keys(db.macros).length >= MAX_MACROS) {
        return { ok: false, message: `最多存 ${MAX_MACROS} 条宏，先删几条旧的（/macro del 名字）` }
      }
      const old = db.macros[name] || {}
      db.macros[name] = {
        steps: clean,
        fg: String(fg || '').slice(0, 80),
        durationMs: Number(durationMs) || clean[clean.length - 1].t,
        createdAt: Number(old.createdAt) || Number(createdAt) || Date.now(),
        updatedAt: Date.now(),
        runs: Number(old.runs) || 0,
        lastRunAt: Number(old.lastRunAt) || 0,
        confirmedAt: Number(old.confirmedAt) || 0,
      }
      save(db)
      return { ok: true, macro: summaryOf(name, db.macros[name]) }
    },

    /** 删一条宏。 */
    remove(name) {
      const db = load()
      if (!db.macros[String(name || '')]) return { ok: false, message: `没有叫「${name}」的宏` }
      delete db.macros[name]
      save(db)
      return { ok: true }
    },

    /** 记一次成功回放。 */
    markRun(name) {
      const db = load()
      const macro = db.macros[String(name || '')]
      if (!macro) return
      macro.runs = (Number(macro.runs) || 0) + 1
      macro.lastRunAt = Date.now()
      save(db)
    },

    /** 标记「主人确认过这条宏」。 */
    markConfirmed(name) {
      const db = load()
      const macro = db.macros[String(name || '')]
      if (!macro) return
      macro.confirmedAt = Date.now()
      save(db)
    },
  }
}
