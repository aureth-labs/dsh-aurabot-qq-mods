// 人格卡文件的状态与读写层。
// 这里只负责：主人确认的绑定、文件校验、读写、备份与恢复；不接 Aurabot 的事件/工具。
//
// 安全边界：
//   · 只操作主人设置的绝对路径，扩展名必须是 .md / .markdown 的普通文件；
//   · 设置里的「所属插件」和文件真实路径必须经主人用命令确认；路径/插件变了就失效；
//   · 每次写入前先做逐字节备份；备份失败则不写；
//   · 写入是覆盖原文件，但前面总有备份；/人格卡 撤销 可以恢复最近一份。

import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import {
  applyCardEdit, parseCard, parseProtectedKeywords, protectedBlocks,
  DEFAULT_PROTECT_HEADINGS, MAX_BODY_CHARS, MIN_BODY_CHARS,
} from './persona-text.mjs'

const ALLOWED_EXTENSIONS = new Set(['.md', '.markdown'])
const MAX_FILE_BYTES = 512 * 1024
const DEFAULT_BACKUP_KEEP = 20

const cleanLabel = (value, max = 80) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const fileLabel = (value) => cleanLabel(path.basename(String(value || '')), 120)
const fail = (message) => ({ ok: false, message })

function makeBackupKey(realPath) {
  const stable = process.platform === 'win32' ? String(realPath).toLowerCase() : String(realPath)
  const hash = createHash('sha256').update(stable).digest('hex').slice(0, 12)
  const base = path.basename(String(realPath || 'card'))
  const safe = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'card'
  return `${hash}-${safe}`
}

/**
 * @param {{
 *   dataDir: string | ((...parts: string[]) => string),
 *   getSettings: () => object,
 *   getConfig?: () => object,
 *   log?: {info?:Function,warn?:Function,debug?:Function},
 *   now?: () => number
 * }} opts
 */
export function createCardStore(opts = {}) {
  const getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : () => ({})
  const getConfig = typeof opts.getConfig === 'function' ? opts.getConfig : () => ({})
  const log = opts.log || {}
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const dataPath = (...parts) => {
    if (typeof opts.dataDir === 'function') return opts.dataDir(...parts)
    if (!opts.dataDir) throw new Error('createCardStore 需要 dataDir')
    return path.join(opts.dataDir, ...parts)
  }

  function config() {
    const s = getSettings() || {}
    const keepRaw = Number(s.backupKeep)
    return {
      enabled: s.enabled === true,
      allowWrite: s.allowWrite === true,
      ownerPlugin: cleanLabel(s.ownerPlugin, 60),
      personaFile: String(s.personaFile ?? '').trim().replace(/^["']|["']$/g, '').trim(),
      protectedHeadings: String(s.protectHeadings ?? DEFAULT_PROTECT_HEADINGS),
      protectedKeywords: parseProtectedKeywords(s.protectHeadings ?? DEFAULT_PROTECT_HEADINGS),
      backupKeep: Number.isFinite(keepRaw) ? Math.min(100, Math.max(1, Math.round(keepRaw))) : DEFAULT_BACKUP_KEEP,
    }
  }

  function isDryRun() {
    try { return Boolean(getConfig?.()?.dryRun) } catch { return false }
  }

  function configProblem(cfg = config()) {
    if (!cfg.ownerPlugin) return '还没在设置里填写「所属插件」。'
    if (!cfg.personaFile) return '还没在设置里填写「人格卡文件」的绝对路径。'
    if (!path.isAbsolute(cfg.personaFile)) return '人格卡文件路径需要是绝对路径。'
    if (!ALLOWED_EXTENSIONS.has(path.extname(cfg.personaFile).toLowerCase())) {
      return '只支持 .md / .markdown 人格卡文件。'
    }
    return ''
  }

  function resolveCardPath(cfg = config()) {
    const problem = configProblem(cfg)
    if (problem) return { ok: false, reason: problem }
    const configured = path.resolve(cfg.personaFile)
    let real = ''
    try {
      real = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(configured) : fs.realpathSync(configured)
    } catch {
      return { ok: false, reason: '找不到这个文件，请检查设置里的路径。' }
    }
    let stat = null
    try { stat = fs.statSync(real) } catch { return { ok: false, reason: '读不到这个文件的状态。' } }
    if (!stat.isFile()) return { ok: false, reason: '人格卡路径指向的不是普通文件。' }
    if (stat.size > MAX_FILE_BYTES) return { ok: false, reason: `文件太大（${stat.size} 字节，最多 ${MAX_FILE_BYTES} 字节）。` }
    return { ok: true, configured, real }
  }

  const rootDir = () => dataPath()
  const bindingFile = () => path.join(rootDir(), 'binding.json')

  function readBinding() {
    try {
      const parsed = JSON.parse(fs.readFileSync(bindingFile(), 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch { return null }
  }

  function bindingValid(cfg, realPath) {
    const b = readBinding()
    return Boolean(b && b.ownerPlugin === cfg.ownerPlugin && b.path === realPath)
  }

  function writeJsonAtomic(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
    try {
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
      fs.renameSync(tmp, file)
    } catch (error) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch {}
      throw error
    }
  }

  function backupDir(realPath) {
    return path.join(rootDir(), 'backups', makeBackupKey(realPath))
  }

  function listBackupFiles(realPath) {
    try {
      const dir = backupDir(realPath)
      return fs.readdirSync(dir)
        .filter((name) => /\.md$/i.test(name) && !name.startsWith('.'))
        .map((name) => {
          let mtime = 0
          try { mtime = fs.statSync(path.join(dir, name)).mtimeMs } catch {}
          return { name, mtime }
        })
        .sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name))
        .map((x) => x.name)
    } catch { return [] }
  }

  function countBackups(realPath) {
    return listBackupFiles(realPath).length
  }

  function latestBackupFile(realPath) {
    const list = listBackupFiles(realPath)
    return list.length ? path.join(backupDir(realPath), list[list.length - 1]) : ''
  }

  /** 写入前备份原文件字节；保留最近 backupKeep 份。返回备份文件路径。 */
  function makeBackup(realPath, buffer) {
    const dir = backupDir(realPath)
    fs.mkdirSync(dir, { recursive: true })
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, '-')
    let file = ''
    for (let n = 1; n < 1000; n++) {
      const candidate = path.join(dir, `${stamp}${n === 1 ? '' : `-${n}`}.md`)
      try {
        fs.writeFileSync(candidate, buffer, { flag: 'wx' })
        file = candidate
        break
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
    }
    if (!file) throw new Error('备份文件重名太多，无法创建备份')
    const keep = config().backupKeep
    const list = listBackupFiles(realPath)
    for (const old of list.slice(0, Math.max(0, list.length - keep))) {
      try { fs.unlinkSync(path.join(dir, old)) } catch (error) { log.debug?.('人格卡自写：清理旧备份失败：', error?.message || error) }
    }
    return file
  }

  function writeBufferAtomic(file, buffer) {
    const tmp = `${file}.persona-${process.pid}-${randomBytes(4).toString('hex')}.tmp`
    try {
      fs.writeFileSync(tmp, buffer)
      fs.renameSync(tmp, file)
    } catch (error) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch {}
      throw error
    }
  }

  function status() {
    const cfg = config()
    const problem = configProblem(cfg)
    const res = problem ? { ok: false, reason: problem } : resolveCardPath(cfg)
    const confirmed = Boolean(res.ok && bindingValid(cfg, res.real))
    const reason = !res.ok ? res.reason : confirmed ? '' : '路径还没有在主人私聊里用 /人格卡 确认。'
    return {
      enabled: cfg.enabled,
      allowWrite: cfg.allowWrite,
      ownerPlugin: cfg.ownerPlugin,
      fileName: fileLabel(cfg.personaFile),
      fileConfigured: Boolean(cfg.personaFile),
      fileExists: Boolean(res.ok),
      confirmed,
      reason,
      protectedHeadings: cfg.protectedHeadings,
      protectedKeywords: cfg.protectedKeywords,
      backupKeep: cfg.backupKeep,
      backups: res.ok ? countBackups(res.real) : 0,
      dryRun: isDryRun(),
    }
  }

  function availability({ forWrite = false, requireEnabled = true } = {}) {
    const cfg = config()
    if (requireEnabled && !cfg.enabled) return { ok: false, reason: '人格卡自写模块还没启用，先在设置里打开它。' }
    const problem = configProblem(cfg)
    if (problem) return { ok: false, reason: problem }
    const res = resolveCardPath(cfg)
    if (!res.ok) return { ok: false, reason: res.reason }
    if (!bindingValid(cfg, res.real)) return { ok: false, reason: '人格卡路径还没有经过主人确认（请在主人私聊里发送 /人格卡 确认）。' }
    if (forWrite && !cfg.allowWrite) return { ok: false, reason: '写入开关是关的；你目前只能读这张人格卡，不能改。' }
    return { ok: true, cfg, real: res.real, configured: res.configured }
  }

  function confirm(by = '') {
    const cfg = config()
    const problem = configProblem(cfg)
    if (problem) return fail(problem)
    const res = resolveCardPath(cfg)
    if (!res.ok) return fail(res.reason)
    let chars = 0
    let name = ''
    try {
      const parsed = parseCard(fs.readFileSync(res.real, 'utf8'))
      chars = parsed.body.length
      name = parsed.meta.name || ''
    } catch (error) {
      return fail(`读不了人格卡文件：${error?.message || error}`)
    }
    const binding = {
      version: 1,
      ownerPlugin: cfg.ownerPlugin,
      path: res.real,
      configuredPath: res.configured,
      confirmedAt: new Date(now()).toISOString(),
      by: cleanLabel(by, 40),
    }
    try {
      writeJsonAtomic(bindingFile(), binding)
    } catch (error) {
      return fail(`确认记录没写成：${error?.message || error}`)
    }
    const state = cfg.enabled ? '工具开关已开' : '但工具开关还没开'
    const writeState = cfg.allowWrite ? '写入已允许' : '写入开关没开，目前只能读'
    return {
      ok: true,
      message: `已确认绑定「${cfg.ownerPlugin}」的人格卡：${fileLabel(res.real)}${name ? `（${name}）` : ''}，正文 ${chars} 字。${state}，${writeState}。以后改设置里的所属插件或路径，需要重新确认。`,
      binding,
    }
  }

  function readCard() {
    const av = availability()
    if (!av.ok) return fail(av.reason)
    try {
      const parsed = parseCard(fs.readFileSync(av.real, 'utf8'))
      return {
        ok: true,
        ownerPlugin: av.cfg.ownerPlugin,
        fileName: fileLabel(av.real),
        meta: parsed.meta,
        chars: parsed.body.length,
        body: parsed.body,
        raw: parsed.raw,
      }
    } catch (error) {
      return fail(`读取人格卡失败：${error?.message || error}`)
    }
  }

  function edit(input = {}) {
    const av = availability({ forWrite: true })
    if (!av.ok) return fail(av.reason)
    let buffer
    try { buffer = fs.readFileSync(av.real) } catch (error) { return fail(`读取人格卡失败：${error?.message || error}`) }
    let result
    try {
      result = applyCardEdit(buffer.toString('utf8'), input, {
        protectedKeywords: av.cfg.protectedKeywords,
        minBodyChars: MIN_BODY_CHARS,
        maxBodyChars: MAX_BODY_CHARS,
      })
    } catch (error) {
      return fail(String(error?.message || error))
    }
    if (isDryRun()) {
      return {
        ok: true,
        simulated: true,
        message: `试运行：会${input.action === 'append' ? '追加' : input.action === 'replace' ? '重写正文' : '替换正文'}（${result.beforeBody.length} → ${result.afterBody.length} 字），但没有写盘，也没有留备份。`,
        charsBefore: result.beforeBody.length,
        charsAfter: result.afterBody.length,
        repaired: result.repaired,
      }
    }
    let fresh
    try { fresh = fs.readFileSync(av.real) } catch (error) { return fail(`写入前再次读取失败：${error?.message || error}`) }
    if (!fresh.equals(buffer)) return fail('文件在读取后被其他来源修改了；这次没有写，请重新读取后再改。')
    let backupFile = ''
    try {
      backupFile = makeBackup(av.real, buffer)
    } catch (error) {
      return fail(`备份失败，所以没有写：${error?.message || error}`)
    }
    try {
      writeBufferAtomic(av.real, Buffer.from(result.raw, 'utf8'))
    } catch (error) {
      return fail(`写入失败（原文件未改动）：${error?.message || error}`)
    }
    log.info?.(`人格卡自写：${av.cfg.ownerPlugin} 的 ${fileLabel(av.real)} ${input.action}，${result.beforeBody.length} → ${result.afterBody.length} 字，备份 ${path.basename(backupFile)}`)
    return {
      ok: true,
      simulated: false,
      message: `已保存（${result.beforeBody.length} → ${result.afterBody.length} 字）。写入前已备份：${path.basename(backupFile)}。${result.repaired ? '原卡里受保护的关键段落已原样补回末尾。' : ''}`,
      charsBefore: result.beforeBody.length,
      charsAfter: result.afterBody.length,
      backup: backupFile,
      repaired: result.repaired,
    }
  }

  function undoLatest() {
    const cfg = config()
    const problem = configProblem(cfg)
    if (problem) return fail(problem)
    const res = resolveCardPath(cfg)
    if (!res.ok) return fail(res.reason)
    if (!bindingValid(cfg, res.real)) return fail('人格卡路径还没经过主人确认，不能恢复备份。')
    const latest = latestBackupFile(res.real)
    if (!latest) return fail('还没有这张卡的备份。')
    let restoreBuffer
    try { restoreBuffer = fs.readFileSync(latest) } catch (error) { return fail(`读不到备份：${error?.message || error}`) }
    try {
      if (!parseCard(restoreBuffer.toString('utf8')).body) return fail('最近一份备份的正文是空的，没有恢复。')
    } catch (error) { return fail(`最近一份备份读不了：${error?.message || error}`) }
    let currentBuffer
    try { currentBuffer = fs.readFileSync(res.real) } catch (error) { return fail(`读不到当前人格卡：${error?.message || error}`) }
    // 先把最新备份读进内存，再备份当前版本；这样即使 backupKeep=1，要恢复的那份也不会先被清掉。
    try { makeBackup(res.real, currentBuffer) } catch (error) { return fail(`恢复前备份失败，所以没有恢复：${error?.message || error}`) }
    try {
      writeBufferAtomic(res.real, restoreBuffer)
    } catch (error) {
      return fail(`恢复写入失败：${error?.message || error}`)
    }
    log.info?.(`人格卡自写：从备份 ${path.basename(latest)} 恢复了 ${fileLabel(res.real)}`)
    return { ok: true, message: `已恢复最近一份备份（${path.basename(latest)}）。恢复前的当前版本也已另存备份。`, restored: path.basename(latest) }
  }

  return {
    config,
    status,
    availability,
    confirm,
    readCard,
    edit,
    undoLatest,
    isDryRun,
    protectedBlocks,
  }
}
