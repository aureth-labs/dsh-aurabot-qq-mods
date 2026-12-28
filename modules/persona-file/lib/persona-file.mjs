/**
 * 人设文件读写：不依赖插件内部对象。
 * 只做三件事：定位文件、读/写文件、把正文格式化成可以复制的文本。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export const DEFAULTS = { file: '', allowWrite: false, hotReload: true }
export const MAX_READ_BYTES = 512 * 1024
export const MAX_WRITE_CHARS = 200_000
export const MAX_BACKUPS = 5

export const USAGE = [
  '人设文件：',
  '/人设文件            看正文（可直接复制到人格面板）',
  '/人设文件 原文       看完整文件（含开头的 --- 元数据）',
  '/人设文件 状态       看路径、文件大小、写权限、热加载',
  '/人设文件 改 <正文>  用新正文替换当前正文（保留文件头）',
  '/人设文件 改原文 <全文>  用全文替换文件（含文件头）',
  '/人设文件 帮助',
].join('\n')

const SOURCE_LABEL = { auto: '自动（Aurabot 当前人格文件）', manual: '模块设置里填写的路径' }

/** 拆出可选的 --- 元数据头，正文去掉首尾空白。 */
export function parsePersonaText(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '')
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n(?:[ \t]*\r?\n)*)?/)
  if (!match) return { header: '', body: text.trim(), hasHeader: false, raw: text }
  const header = match[0]
  return { header, body: text.slice(header.length).trim(), hasHeader: true, raw: text }
}

/** 正文替换：原有 --- 文件头保持不动；没有文件头就只写正文。 */
export function composePersonaText(original, body) {
  const nextBody = String(body ?? '').trim()
  if (!nextBody) throw new Error('人设正文不能为空')
  const parsed = parsePersonaText(original)
  return (parsed.header || '') + nextBody + '\n'
}

/** 把 ~ 和 %VAR% 展开；其余原样。路径是否合法由调用方判断。 */
export function expandPath(raw) {
  let value = String(raw ?? '').trim()
  if (!value) return ''
  if (value === '~') value = homedir()
  else if (/^~[\\/]/.test(value)) value = join(homedir(), value.slice(1).replace(/^[\\/]+/, ''))
  return value.replace(/%([^%]+)%/g, (all, key) => {
    const env = process.env[key]
    return env == null || env === '' ? all : env
  })
}

function safePersonaId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)
}

/**
 * 定位人设文件。
 * settings.file 优先；留空时用 Aurabot 配置里的当前人格，找不到就退回 personas/ 下第一张人格卡。
 */
export function resolvePersonaFile({ settings = {}, config = {}, dataDir = '' } = {}) {
  const manual = expandPath(settings.file)
  if (manual) {
    if (!isAbsolute(manual)) {
      return { ok: false, error: '人设文件要填绝对路径（可以用 ~ 开头，或 %USERPROFILE%\\...）' }
    }
    return { ok: true, path: manual, source: 'manual', personaId: '' }
  }

  if (!dataDir) return { ok: false, error: '读不到模块数据目录，无法自动定位当前人格文件；请在设置里填写人设文件路径' }
  const current = safePersonaId(config?.persona?.current)
  const personasDir = join(resolve(dataDir), '..', '..', 'personas')
  let file = current ? join(personasDir, current + '.md') : ''
  if (!file || !existsSync(file)) {
    let first = ''
    try {
      first = readdirSync(personasDir).filter((name) => name.endsWith('.md')).sort()[0] || ''
    } catch { /* 目录不存在时下面统一报错 */ }
    if (first) file = join(personasDir, first)
  }
  if (!file || !existsSync(file)) {
    return {
      ok: false,
      error: `没有找到当前人格文件（${personasDir}）。请在模块设置里填写人设文件的绝对路径。`,
    }
  }
  return { ok: true, path: file, source: 'auto', personaId: current || basename(file, '.md') }
}

function contextOf(api) {
  return { settings: api.settings() || {}, config: api.config() || {}, dataDir: api.dataDir ? api.dataDir() : '' }
}

/** 读取文件；返回原始全文和正文。 */
export function readPersonaFile({ settings = {}, config = {}, dataDir = '' } = {}) {
  const resolved = resolvePersonaFile({ settings, config, dataDir })
  if (!resolved.ok) return resolved
  const { path, source, personaId } = resolved
  if (!existsSync(path)) {
    return { ok: false, error: `人设文件不存在：${path}`, path, source, personaId }
  }
  let stat
  try { stat = statSync(path) } catch (error) {
    return { ok: false, error: `看不了人设文件：${error.message}`, path, source, personaId }
  }
  if (!stat.isFile()) return { ok: false, error: `这不是文件：${path}`, path, source, personaId }
  if (stat.size > MAX_READ_BYTES) {
    return { ok: false, error: `人设文件太大（${stat.size} 字节，上限 ${MAX_READ_BYTES}）；请先确认路径没填错`, path, source, personaId }
  }
  let raw
  try { raw = readFileSync(path, 'utf8') } catch (error) {
    return { ok: false, error: `读不了人设文件：${error.message}`, path, source, personaId }
  }
  const parsed = parsePersonaText(raw)
  return {
    ok: true,
    path,
    source,
    personaId,
    raw: parsed.raw,
    body: parsed.body,
    hasHeader: parsed.hasHeader,
    chars: parsed.body.length,
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
  }
}

function backupFile(path, dataDir) {
  if (!dataDir) throw new Error('没有模块数据目录，没法备份')
  const dir = join(dataDir, 'backups')
  mkdirSync(dir, { recursive: true })
  const base = basename(path).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'persona.md'
  const stamp = new Date().toISOString().replace(/[-:.]/g, '')
  let target = join(dir, `${base}.${stamp}.bak`)
  let n = 1
  while (existsSync(target)) target = join(dir, `${base}.${stamp}.${n++}.bak`)
  copyFileSync(path, target)

  // 只保留最近几份同一文件的备份，别让备份目录无限长。
  try {
    const rows = readdirSync(dir)
      .filter((name) => name.startsWith(`${base}.`) && name.endsWith('.bak'))
      .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
    for (const row of rows.slice(MAX_BACKUPS)) rmSync(join(dir, row.name), { force: true })
  } catch { /* 清理失败不影响本次写入 */ }
  return target
}

function atomicWrite(path, text) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.tmp`)
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, path)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
    throw error
  }
}

/** 写入人设文件；默认只换正文并保留 --- 文件头，raw=true 时整份替换。 */
export function writePersonaFile({ settings = {}, config = {}, dataDir = '' } = {}, content, { raw = false } = {}) {
  if (settings.allowWrite !== true) {
    return { ok: false, error: '写回没开：请主人在模块设置里打开「允许修改人设文件」' }
  }
  const resolved = resolvePersonaFile({ settings, config, dataDir })
  if (!resolved.ok) return resolved
  const { path, source, personaId } = resolved
  if (!existsSync(path)) return { ok: false, error: `人设文件不存在，没有写入：${path}`, path, source, personaId }
  const text = String(content ?? '')
  if (!text.trim()) return { ok: false, error: '人设内容不能为空，没有写入', path, source, personaId }
  if (text.length > MAX_WRITE_CHARS) {
    return { ok: false, error: `人设内容太长（${text.length} 字，上限 ${MAX_WRITE_CHARS}），没有写入`, path, source, personaId }
  }

  let original
  try { original = readFileSync(path, 'utf8') } catch (error) {
    return { ok: false, error: `读不了原人设文件：${error.message}`, path, source, personaId }
  }
  let output
  try {
    output = raw
      ? (text.endsWith('\n') ? text : text + '\n')
      : composePersonaText(original, text)
  } catch (error) {
    return { ok: false, error: error.message, path, source, personaId }
  }

  let backup
  try { backup = backupFile(path, dataDir) } catch (error) {
    return { ok: false, error: `备份原人设失败，没有写入：${error.message}`, path, source, personaId }
  }
  try { atomicWrite(path, output) } catch (error) {
    return { ok: false, error: `写人人设文件失败：${error.message}`, path, source, personaId, backup }
  }
  return {
    ok: true,
    path,
    source,
    personaId,
    mode: raw ? 'raw' : 'body',
    chars: text.trim().length,
    bytes: Buffer.byteLength(output, 'utf8'),
    backup,
    hotReload: settings.hotReload !== false,
  }
}

export function personaStatus({ settings = {}, config = {}, dataDir = '' } = {}) {
  const resolved = resolvePersonaFile({ settings, config, dataDir })
  if (!resolved.ok) return resolved
  const { path, source, personaId } = resolved
  let exists = false
  let bytes = 0
  let chars = 0
  let error = ''
  try {
    const stat = statSync(path)
    exists = stat.isFile()
    bytes = stat.size
    if (exists) {
      if (stat.size > MAX_READ_BYTES) error = `文件太大（${stat.size} 字节）`
      else chars = parsePersonaText(readFileSync(path, 'utf8')).body.length
    }
  } catch (readError) {
    if (readError.code !== 'ENOENT') error = readError.message
  }
  return {
    ok: true,
    path,
    source,
    personaId,
    exists,
    bytes,
    chars,
    error,
    canWrite: settings.allowWrite === true,
    hotReload: settings.hotReload !== false,
  }
}

/** 给 persona 事件的覆盖文本；热加载关闭或读不到时返回 undefined，不改人格。 */
export function hotReloadPersona({ settings = {}, config = {}, dataDir = '' } = {}) {
  if (settings.hotReload === false) return undefined
  const got = readPersonaFile({ settings, config, dataDir })
  if (!got.ok || !got.body.trim()) return undefined
  return got.body
}

function fence(text) {
  let max = 0
  for (const run of String(text).match(/`+/g) || []) max = Math.max(max, run.length)
  const marks = '`'.repeat(Math.max(3, max + 1))
  return `${marks}markdown\n${text}\n${marks}`
}

function readableRead(api, raw) {
  const got = readPersonaFile(contextOf(api))
  if (!got.ok) return { ok: false, message: `读不到人设：${got.error}` }
  const text = raw ? got.raw : got.body
  const label = raw ? '完整文件（含文件头，可直接复制）' : '人设正文（可直接复制到人格面板）'
  const canWrite = (api.settings() || {}).allowWrite === true
  const hotReload = (api.settings() || {}).hotReload !== false
  return {
    ok: true,
    message: [
      `人设文件：${got.path}`,
      `来源：${SOURCE_LABEL[got.source] || got.source}`,
      `写权限：${canWrite ? '已允许' : '只读（要改需在模块设置里打开「允许修改人设文件」）'}`,
      `热加载：${hotReload ? '开' : '关'}`,
      '',
      `${label}：`,
      fence(text || '（正文为空）'),
    ].join('\n'),
    path: got.path,
    source: got.source,
    personaId: got.personaId,
    raw: got.raw,
    body: got.body,
    chars: got.chars,
    hasHeader: got.hasHeader,
    canWrite,
    hotReload,
  }
}

function readableWrite(api, content, raw) {
  const got = writePersonaFile(contextOf(api), content, { raw })
  if (!got.ok) return { ok: false, message: `没写成：${got.error}` }
  return {
    ok: true,
    message: [
      `已写入人设文件：${got.path}`,
      `方式：${got.mode === 'raw' ? '整份文件（含文件头）' : '正文替换（保留原文件头）'}`,
      `备份：${got.backup}`,
      `热加载：${got.hotReload ? '开（下一轮生效）' : '关'}`,
    ].join('\n'),
    path: got.path,
    source: got.source,
    personaId: got.personaId,
    mode: got.mode,
    chars: got.chars,
    backup: got.backup,
    hotReload: got.hotReload,
  }
}

function readableStatus(api) {
  const st = personaStatus(contextOf(api))
  if (!st.ok) return `看不了人设文件：${st.error}`
  return [
    `人设文件：${st.path}`,
    `来源：${SOURCE_LABEL[st.source] || st.source}`,
    `当前人格：${st.personaId || '（未识别）'}`,
    `文件存在：${st.exists ? '是' : '否'}${st.exists ? `（${st.bytes} 字节，正文 ${st.chars} 字）` : ''}`,
    `允许修改：${st.canWrite ? '开' : '关'}`,
    `热加载：${st.hotReload ? '开' : '关'}`,
    ...(st.error ? [`读取提示：${st.error}`] : []),
  ].join('\n')
}

/** 工具实现：只在 index 的私有主人工具里挂出去。 */
export function toolRead(api, args = {}) {
  return readableRead(api, args.raw === true)
}

export function toolWrite(api, args = {}) {
  return readableWrite(api, args.content, args.raw === true)
}

/** 主人命令 /人设文件 的处理。 */
export function runPersonaCommand(api, arg, msg) {
  const chatId = String(msg?.chatId || '')
  if (!chatId.startsWith('private:')) return '「人设文件」只能在主人私聊里用，群里不发人设内容。'
  if (msg?.userId != null && typeof api.isOwner === 'function' && !api.isOwner(msg.userId)) return '人设文件只有主人能看。'
  const text = String(arg || '').trim()
  const lower = text.toLowerCase()
  if (!text || ['看', '查看', '正文', '读', 'read'].includes(lower)) return readableRead(api, false).message
  if (['原文', 'raw'].includes(lower)) return readableRead(api, true).message
  if (['状态', 'status', '信息'].includes(lower)) return readableStatus(api)
  if (['帮助', 'help', '?'].includes(lower)) return USAGE

  for (const prefix of ['改原文', '写原文', 'setraw']) {
    if (!lower.startsWith(prefix.toLowerCase())) continue
    const content = text.slice(prefix.length).replace(/^[\s:：]+/, '')
    if (!content) return '要写什么？用法：/人设文件 改原文 <完整文件内容>'
    return readableWrite(api, content, true).message
  }
  for (const prefix of ['改', '写', 'set']) {
    if (!lower.startsWith(prefix.toLowerCase())) continue
    const content = text.slice(prefix.length).replace(/^[\s:：]+/, '')
    if (!content) return '要写什么？用法：/人设文件 改 <新正文>'
    return readableWrite(api, content, false).message
  }
  return USAGE
}

export { contextOf }
