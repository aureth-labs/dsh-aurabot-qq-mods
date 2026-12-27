// 已装插件清单的纯逻辑：整理运行记录、筛选、统计和渲染。
// 这里只依赖传进来的数组，方便单元测试；读取宿主运行记录在 readInstalledModules。

export const ORIGIN_LABELS = {
  builtin: '内置',
  community: '社区安装',
  local: '自写',
}

export const SCOPES = ['all', 'installed', 'running', 'problems']

const SCOPE_NOTES = {
  installed: '只看另外安装的（社区安装或自写）',
  running: '只看正在运行的',
  problems: '只看已停用、未运行或出错的',
}

function text(value, max = 200) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function normalizeMaxListed(value) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return 80
  return Math.min(200, Math.max(5, n))
}

/**
 * 把 api.core.modules.status() 的一项整理成可以放心展示的数据。
 * 不保留 userDir 之类的本机路径；坏数据返回 null。
 */
export function normalizeModule(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = text(raw.id, 80)
  if (!id) return null

  const builtin = raw.builtin === true
  const hasUser = raw.hasUser === true
  const community = raw.community === true
  const enabled = raw.enabled !== false
  const running = raw.running === 'builtin' || raw.running === 'user' ? raw.running : null
  const fallback = raw.fallback === true
  const error = text(raw.error, 240)

  let origin
  if (running === 'user') origin = community ? 'community' : 'local'
  else if (running === 'builtin') origin = 'builtin'
  else if (community) origin = 'community'
  else if (hasUser && !builtin) origin = 'local'
  else origin = builtin ? 'builtin' : 'local'

  let state
  if (running) state = 'running'
  else if (!enabled) state = 'disabled'
  else if (raw.safeSkipped === true) state = 'safeSkipped'
  else if (error) state = 'error'
  else state = 'stopped'

  let stateLabel
  if (state === 'running') stateLabel = fallback ? '运行中（已回退内置）' : '运行中'
  else if (state === 'disabled') stateLabel = '已停用'
  else if (state === 'safeSkipped') stateLabel = '安全模式跳过'
  else if (state === 'error') stateLabel = '启动失败'
  else stateLabel = '未运行'

  return {
    id,
    name: text(raw.name, 120) || id,
    description: text(raw.description, 200),
    version: text(raw.version, 24),
    origin,
    originLabel: ORIGIN_LABELS[origin],
    enabled,
    running,
    state,
    stateLabel,
    error,
  }
}

export function normalizeModules(rawList) {
  if (!Array.isArray(rawList)) return []
  const seen = new Set()
  const out = []
  for (const raw of rawList) {
    const mod = normalizeModule(raw)
    if (!mod || seen.has(mod.id)) continue
    seen.add(mod.id)
    out.push(mod)
  }
  return out
}

/**
 * 按设置、关键词和范围筛选。
 * query 按空白拆词，所有词都要命中 id / 名称 / 说明 之一（不区分大小写）。
 */
export function filterInstalled(list, { query = '', scope = 'all', includeBuiltin = true } = {}) {
  const tokens = text(query, 200).toLowerCase().split(/\s+/).filter(Boolean)
  const mode = SCOPES.includes(scope) ? scope : 'all'
  return list.filter((mod) => {
    if (!includeBuiltin && mod.origin === 'builtin') return false
    if (mode === 'installed' && mod.origin === 'builtin') return false
    if (mode === 'running' && mod.state !== 'running') return false
    if (mode === 'problems' && mod.state === 'running') return false
    if (tokens.length) {
      const haystack = `${mod.id} ${mod.name} ${mod.description}`.toLowerCase()
      if (!tokens.every((token) => haystack.includes(token))) return false
    }
    return true
  })
}

export function countInstalled(list) {
  const counts = { total: list.length, running: 0, disabled: 0, problems: 0 }
  for (const mod of list) {
    if (mod.state === 'running') counts.running += 1
    else if (mod.state === 'disabled') counts.disabled += 1
    else counts.problems += 1
  }
  return counts
}

function stateRank(mod) {
  if (mod.state === 'running') return 0
  if (mod.state === 'disabled') return 1
  return 2
}

export function sortInstalled(list) {
  return [...list].sort((a, b) => {
    const origin = Number(a.origin === 'builtin') - Number(b.origin === 'builtin')
    if (origin) return origin
    const state = stateRank(a) - stateRank(b)
    if (state) return state
    return a.name.localeCompare(b.name, 'zh') || a.id.localeCompare(b.id)
  })
}

function clip(value, max) {
  const s = text(value)
  return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s
}

function renderLine(mod, descLimit) {
  const parts = [`- ${mod.name}（${mod.id}）`, mod.originLabel, mod.version ? `v${mod.version}` : '', mod.stateLabel].filter(Boolean)
  let line = parts.join(' · ')
  if (descLimit > 0 && mod.description) line += ` — ${clip(mod.description, descLimit)}`
  if (mod.error) line += ` ｜ 错误：${clip(mod.error, 60)}`
  return line
}

/**
 * 渲染成聊天 / 模型都能直接读的中文清单。
 * 自己另外装的排前面，内置模块单列；超过 maxListed 会明确提示还有多少没列出。
 */
export function renderInstalled(all, {
  query = '',
  scope = 'all',
  includeBuiltin = true,
  maxListed = 80,
  descLimit = 84,
} = {}) {
  const q = text(query, 120)
  const mode = SCOPES.includes(scope) ? scope : 'all'
  const filtered = sortInstalled(filterInstalled(all, { query: q, scope: mode, includeBuiltin }))
  const counts = countInstalled(filtered)
  const title = q ? `匹配「${q}」的已装插件` : '已装插件清单'
  const lines = []

  let headline = `${title}（Aurabot 模块）：共 ${counts.total} 个`
  if (counts.total) headline += `（运行中 ${counts.running} · 已停用 ${counts.disabled} · 未运行或出错 ${counts.problems}）`
  lines.push(headline)

  const notes = []
  if (mode !== 'all') notes.push(SCOPE_NOTES[mode])
  if (!includeBuiltin) notes.push('不含内置模块')
  if (notes.length) lines.push(`筛选：${notes.join('；')}`)

  if (!counts.total) {
    lines.push('没有找到匹配的插件。')
    return lines.join('\n')
  }

  const shown = filtered.slice(0, normalizeMaxListed(maxListed))
  const installed = shown.filter((mod) => mod.origin !== 'builtin')
  const builtin = shown.filter((mod) => mod.origin === 'builtin')

  if (installed.length) {
    lines.push('', `自己装的（${installed.length} 个）`)
    for (const mod of installed) lines.push(renderLine(mod, descLimit))
  }
  if (builtin.length) {
    lines.push('', `内置模块（${builtin.length} 个）`)
    for (const mod of builtin) lines.push(renderLine(mod, descLimit))
  }
  if (filtered.length > shown.length) {
    lines.push('', `还有 ${filtered.length - shown.length} 个没列出（调大「最多列出几个」，或用关键词查）。`)
  }
  return lines.join('\n')
}

/**
 * 读取 Aurabot 当前运行记录。只调用宿主公开文档里列出的内部对象 api.core.modules，
 * 所以模块声明 plugin-internals；不直接读文件、不联网。
 */
export function readInstalledModules(api) {
  try {
    const modules = api?.core?.modules
    if (!modules || typeof modules.status !== 'function') {
      return { ok: false, message: '当前 Aurabot 版本不支持读取已装插件清单（缺少 modules.status）。' }
    }
    return { ok: true, modules: normalizeModules(modules.status()) }
  } catch (error) {
    return { ok: false, message: `读取已装插件清单失败：${text(error?.message || error, 160)}` }
  }
}
