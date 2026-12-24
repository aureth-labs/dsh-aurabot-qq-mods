// 攻略数据仓库：数据文件与攻略文档的读写、校验、索引、远程同步。
// 数据放在 api.dataDir() 下：data/*.json（结构化数据）与 guides/*.md|txt（攻略文档）。

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, unlinkSync } from 'node:fs'
import { basename, extname, join, resolve, sep } from 'node:path'
import { isIP } from 'node:net'
import { lookup as dnsLookup } from 'node:dns/promises'
import { clip, formatEntry, formatSearchMessage, normalize, typeLabel, isTitleKey } from './format.mjs'
import { searchEntries, findEntry } from './search.mjs'

const JSON_DIR = 'data'
const GUIDE_DIR = 'guides'
const JSON_RE = /\.json$/i
const GUIDE_RE = /\.(md|mkd|markdown|txt)$/i
const MAX_PANEL_BODY_BYTES = 2 * 1024 * 1024
const MAX_REMOTE_BYTES = 5 * 1024 * 1024
const MAX_REMOTE_MS = 20000
const MAX_ENTRY_TEXT = 2 * 1024 * 1024

const TYPE_RULES = [
  ['task', ['tasks', 'task', 'quests', 'quest', '任务', '任务列表']],
  ['recipe', ['recipes', 'recipe', '菜谱', '食谱']],
  ['level', ['levels', 'level', '等级', '数值', '等级表']],
  ['guide', ['guides', 'guide', '攻略', '攻略文档']],
]

/** 顶层数组字段名 → 条目类型。 */
export function typeOfKey(key) {
  const k = String(key ?? '').trim().toLowerCase()
  for (const [type, names] of TYPE_RULES) if (names.includes(k)) return type
  const stripped = k.replace(/s$/, '')
  return stripped || 'data'
}

/** 校验 JSON 数据文件的最外层结构。 */
export function validateDataset(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: '数据最外层要是 JSON 对象，例如 {"tasks": [ ... ]}，不能是数组或字符串' }
  }
  const groups = []
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      groups.push([key, value])
      continue
    }
    if (value == null || ['string', 'number', 'boolean'].includes(typeof value)) continue
    return { ok: false, error: `字段「${key}」要是数组（数组里放若干条目），不能是对象` }
  }
  if (!groups.length) return { ok: false, error: '至少需要一个数组字段，例如 tasks、recipes、levels 或 guides' }
  let count = 0
  for (const [key, list] of groups) {
    for (const item of list) {
      if (typeof item === 'string') {
        count++
        continue
      }
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        count++
        continue
      }
      return { ok: false, error: `「${key}」数组里的条目只能是对象或字符串` }
    }
  }
  return { ok: true, count, groups: groups.map(([key, list]) => ({ key, count: list.length })) }
}

function flattenValues(value, depth = 0) {
  if (value == null) return ''
  if (typeof value === 'string') return clip(value, MAX_ENTRY_TEXT)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (depth > 4) return ''
  if (Array.isArray(value)) return value.map((x) => flattenValues(x, depth + 1)).join(' ')
  if (typeof value === 'object') return Object.values(value).map((x) => flattenValues(x, depth + 1)).join(' ')
  return String(value)
}

function normalizeAliases(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，、;；|]+/) : []
  const seen = new Set()
  const out = []
  for (const value of list) {
    const text = String(value ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= 30) break
  }
  return out
}

function pickTitle(obj, type, index) {
  for (const [key, value] of Object.entries(obj)) {
    if (!isTitleKey(key)) continue
    if (typeof value === 'string' && value.trim()) return clip(value.trim(), 80)
    if (typeof value === 'number') return String(value)
  }
  if (typeof obj.id === 'string' && obj.id.trim()) return clip(obj.id.trim(), 80)
  if (typeof obj.id === 'number') return String(obj.id)
  return `${typeLabel(type)} #${index + 1}`
}

function uniqueId(base, used) {
  let id = base
  let n = 2
  while (used.has(id)) id = `${base}#${n++}`
  used.add(id)
  return id
}

function sanitizeBase(name, fallback) {
  const value = String(name ?? '').trim()
    .replace(/\.[a-z0-9]{1,8}$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return value || fallback
}

function isPrivateHost(host) {
  const h = String(host ?? '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!h) return true
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true
  const version = isIP(h)
  if (version === 4) {
    const [a, b] = h.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  if (version === 6) return h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')
  return false
}

/** 远程地址校验：只允许 http/https、不允许带账号密码、不允许本机/内网地址（含 DNS 解析结果）。 */
export async function checkRemoteUrl(raw, lookupImpl = dnsLookup) {
  let url
  try {
    url = new URL(String(raw ?? '').trim())
  } catch {
    return { ok: false, error: '远程地址不是合法网址（要 http:// 或 https:// 开头）' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: '远程地址只支持 http/https' }
  if (url.username || url.password) return { ok: false, error: '远程地址里不要带账号密码' }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isPrivateHost(host)) return { ok: false, error: '远程地址不能指向本机或内网地址' }
  if (isIP(host) === 0) {
    let list
    try {
      list = await lookupImpl(host, { all: true, verbatim: true })
    } catch (error) {
      return { ok: false, error: `远程地址解析失败：${error?.message || error}` }
    }
    for (const item of Array.isArray(list) ? list : [list]) {
      if (!item || !item.address) continue
      if (isPrivateHost(item.address)) return { ok: false, error: '远程地址解析到了本机或内网地址，已拒绝' }
    }
  }
  return { ok: true, url }
}

/**
 * 创建攻略仓库。
 * @param {string} dir 模块数据目录（api.dataDir()）
 * @param {{settings?: () => object, fetchImpl?: Function, lookupImpl?: Function, log?: object}} options
 */
export function createGuideStore(dir, { settings = () => ({}), fetchImpl, lookupImpl, log } = {}) {
  const root = resolve(dir)
  const jsonDir = join(root, JSON_DIR)
  const guideDir = join(root, GUIDE_DIR)
  const metaFile = join(root, 'meta.json')
  const ensureDirs = () => {
    mkdirSync(jsonDir, { recursive: true })
    mkdirSync(guideDir, { recursive: true })
  }
  ensureDirs()

  const listFiles = () => {
    ensureDirs()
    const out = []
    for (const [sub, re] of [[JSON_DIR, JSON_RE], [GUIDE_DIR, GUIDE_RE]]) {
      for (const name of readdirSync(join(root, sub)).sort()) {
        if (!re.test(name)) continue
        const full = join(root, sub, name)
        const st = statSync(full)
        if (!st.isFile()) continue
        out.push({ path: `${sub}/${name}`, kind: sub === JSON_DIR ? 'json' : 'guide', size: st.size })
      }
    }
    return out
  }

  /** 从磁盘重建全部索引条目（无缓存，文件改了立刻生效）。 */
  const buildEntries = () => {
    ensureDirs()
    const entries = []
    const usedIds = new Set()
    for (const file of listFiles()) {
      const full = join(root, file.path)
      const content = readFileSync(full, 'utf8')
      const stem = basename(file.path, extname(file.path))
      if (file.kind === 'json') {
        let data
        try {
          data = JSON.parse(content)
        } catch (error) {
          log?.warn?.(`game-guide：${file.path} 不是合法 JSON，已跳过（${String(error?.message || error)}）`)
          continue
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)) continue
        for (const [key, list] of Object.entries(data)) {
          if (!Array.isArray(list)) continue
          const type = typeOfKey(key)
          list.forEach((item, index) => {
            let obj
            if (typeof item === 'string') obj = { content: item }
            else if (item && typeof item === 'object' && !Array.isArray(item)) obj = item
            else return
            const title = pickTitle(obj, type, index)
            const aliases = normalizeAliases(obj.aliases ?? obj.alias ?? obj.keywords ?? obj.关键词)
            const rawId = obj.id ?? obj.编号
            const baseId = rawId != null && String(rawId).trim()
              ? `${type}:${String(rawId).trim()}`
              : `${type}:${stem}-${index + 1}`
            const id = uniqueId(baseId, usedIds)
            const text = [title, aliases.join(' '), flattenValues(obj)].join(' ')
            entries.push({
              id,
              type,
              title,
              aliases,
              fields: obj,
              text,
              norm: normalize(text),
              source: file.path,
            })
          })
        }
      } else {
        const heading = content.match(/^\s*#{1,6}\s+(.+?)\s*$/m)
        const title = clip((heading && heading[1]) || stem, 80)
        const id = uniqueId(`guide:${stem}`, usedIds)
        const text = [title, content].join(' ')
        entries.push({
          id,
          type: 'guide',
          title,
          aliases: [],
          fields: { 内容: content.trim() },
          text,
          norm: normalize(text),
          source: file.path,
        })
      }
    }
    return entries
  }

  const readMeta = () => {
    try {
      return JSON.parse(readFileSync(metaFile, 'utf8'))
    } catch {
      return {}
    }
  }

  function search(query, { kind = '', limit } = {}) {
    const s = settings() || {}
    const maxResults = limit ?? Math.max(1, Math.min(10, Number(s.maxResults) || 5))
    const maxChars = Math.max(1000, Math.min(8000, Number(s.maxResultChars) || 4000))
    const entries = buildEntries()
    const result = searchEntries(entries, query, { kind, limit: maxResults })
    if (!result.ok) return { ok: false, message: result.error }
    return {
      ok: true,
      total: result.total,
      message: formatSearchMessage(result, query, { maxChars }),
    }
  }

  function get(idOrName) {
    const s = settings() || {}
    const maxChars = Math.max(1000, Math.min(8000, Number(s.maxResultChars) || 4000))
    const entries = buildEntries()
    const entry = findEntry(entries, idOrName)
    if (!entry) {
      return { ok: false, message: `攻略库里找不到「${clip(String(idOrName ?? ''), 60)}」。先用 game_guide_search 搜一下拿到 id 再取全文。` }
    }
    return {
      ok: true,
      total: 1,
      message: `${formatEntry(entry, { maxChars })}\n来源：${entry.source}`,
    }
  }

  function addJson(name, content) {
    let text
    try {
      text = typeof content === 'string' ? content : JSON.stringify(content)
      if (typeof text !== 'string') throw new Error('空内容')
    } catch {
      return { ok: false, message: 'JSON 内容不能为空' }
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_PANEL_BODY_BYTES) {
      return { ok: false, message: `JSON 太大了（面板导入最多 ${Math.round(MAX_PANEL_BODY_BYTES / 1024 / 1024)}MB），请拆成几个文件` }
    }
    let data
    try {
      data = JSON.parse(text)
    } catch (error) {
      return { ok: false, message: `JSON 解析失败：${String(error?.message || error)}` }
    }
    const check = validateDataset(data)
    if (!check.ok) return { ok: false, message: check.error }
    const base = sanitizeBase(name, `dataset-${Date.now()}`)
    const file = `${base}.json`
    ensureDirs()
    writeFileSync(join(jsonDir, file), text, 'utf8')
    return { ok: true, message: `已导入 ${check.count} 条到 data/${file}`, entries: check.count, file: `${JSON_DIR}/${file}` }
  }

  function addGuide(title, body) {
    const content = String(body ?? '').trim()
    if (!content) return { ok: false, message: '攻略正文不能为空' }
    if (Buffer.byteLength(content, 'utf8') > MAX_PANEL_BODY_BYTES) {
      return { ok: false, message: `攻略太长了（面板导入最多 ${Math.round(MAX_PANEL_BODY_BYTES / 1024 / 1024)}MB），请拆成几篇` }
    }
    const base = sanitizeBase(title, `guide-${Date.now()}`)
    const file = `${base}.md`
    const hasHeading = /^\s*#{1,6}\s+\S/m.test(content.slice(0, 400))
    const text = hasHeading ? content : `# ${base}\n\n${content}`
    ensureDirs()
    writeFileSync(join(guideDir, file), `${text}\n`, 'utf8')
    return { ok: true, message: `已保存攻略到 guides/${file}`, file: `${GUIDE_DIR}/${file}` }
  }

  function deleteFile(rel) {
    const path = String(rel ?? '').replace(/\\/g, '/')
    if (!/^(data\/[^/]+\.json|guides\/[^/]+\.(md|mkd|markdown|txt))$/i.test(path)) {
      return { ok: false, message: '只能删除 data/*.json 或 guides/*.md|txt' }
    }
    const full = resolve(root, path)
    if (!full.startsWith(root + sep)) return { ok: false, message: '路径不合法' }
    if (!existsSync(full)) return { ok: false, message: '文件不存在' }
    unlinkSync(full)
    return { ok: true, message: `已删除 ${path}` }
  }

  async function syncRemote() {
    const s = settings() || {}
    const rawUrl = String(s.remoteUrl ?? '').trim()
    if (!rawUrl) {
      return { ok: false, message: '还没有配置远程数据地址：请在模块设置里填「远程数据地址」，或者直接在面板粘贴 JSON / 放文件。' }
    }
    const checked = await checkRemoteUrl(rawUrl, lookupImpl || dnsLookup)
    if (!checked.ok) return { ok: false, message: checked.error }
    const doFetch = fetchImpl || ((url, init) => fetch(url, init))
    let res
    try {
      res = await doFetch(checked.url.href, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(MAX_REMOTE_MS),
      })
    } catch (error) {
      return { ok: false, message: `远程地址请求失败：${String(error?.message || error)}` }
    }
    if (res?.status >= 300 && res?.status < 400) {
      return { ok: false, message: '远程地址返回了重定向，已拒绝；请换成直接返回 JSON 的地址' }
    }
    if (!res?.ok) return { ok: false, message: `远程地址返回了 HTTP ${res?.status ?? '未知状态'}` }
    const declared = Number(res?.headers?.get?.('content-length') || 0)
    if (declared > MAX_REMOTE_BYTES) {
      return { ok: false, message: `远程数据太大了（最多 ${Math.round(MAX_REMOTE_BYTES / 1024 / 1024)}MB）` }
    }
    let text
    try {
      text = await res.text()
    } catch (error) {
      return { ok: false, message: `读取远程数据失败：${String(error?.message || error)}` }
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_REMOTE_BYTES) {
      return { ok: false, message: `远程数据太大了（最多 ${Math.round(MAX_REMOTE_BYTES / 1024 / 1024)}MB）` }
    }
    let data
    try {
      data = JSON.parse(text)
    } catch {
      return { ok: false, message: '远程返回的不是合法 JSON' }
    }
    const check = validateDataset(data)
    if (!check.ok) return { ok: false, message: check.error }
    ensureDirs()
    writeFileSync(join(jsonDir, 'remote.json'), text, 'utf8')
    const meta = { lastSync: new Date().toISOString(), remoteUrl: checked.url.href, entries: check.count }
    writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
    return {
      ok: true,
      message: `已从远程地址同步 ${check.count} 条到 data/remote.json（${checked.url.host}）`,
      entries: check.count,
    }
  }

  function stats() {
    const entries = buildEntries()
    const byType = {}
    for (const entry of entries) byType[entry.type] = (byType[entry.type] || 0) + 1
    const s = settings() || {}
    const meta = readMeta()
    return {
      entries: entries.length,
      byType,
      files: listFiles(),
      remoteUrl: String(s.remoteUrl ?? '').trim(),
      lastSync: meta.lastSync || null,
      dataDir: root,
      enabled: s.enabled !== false,
      allowInGroup: s.allowInGroup !== false,
      maxResults: s.maxResults,
      maxResultChars: s.maxResultChars,
    }
  }

  return {
    root,
    listFiles,
    buildEntries,
    search,
    get,
    addJson,
    addGuide,
    deleteFile,
    syncRemote,
    stats,
  }
}
