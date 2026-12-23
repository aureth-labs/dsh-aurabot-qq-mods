/**
 * github-repo —— GitHub 仓库访问与代码检索
 * 做什么：用主人给的 GitHub 令牌调 GitHub REST API，读仓库目录、读文件内容、搜代码。
 *   工具只在主人私聊（level === 'full'）里给；令牌只从插件设置里读，不进日志、不进提示词。
 * 用到的接口：api.settings/saveSettings（设置表单）、api.tool/defineTool（工具）、api.rule（告诉她有这个工具）、
 *   api.command（/gh 看配置）、api.config（看总开关/试运行状态）。
 * 外网：只访问 api.github.com（GitHub 官方 REST API）。
 * 契约：扩展接口 v1（api: 1）；capabilities: network、plugin-config。
 */

const API = 'https://api.github.com'
const UA = 'dafeiyu-aurabot-github-repo'
/** 单个文件最多返回多少字（防一个超大文件把上下文撑爆） */
const MAX_FILE_CHARS = 12000
/** 一次列目录最多列多少条 */
const MAX_LIST = 200
/** 一次搜索最多返回多少条 */
const MAX_SEARCH = 20
const TIMEOUT = 20000

export const DEFAULTS = {
  enabled: true,
  token: '',
  repo: '', // owner/name，默认仓库
}

export const SETTINGS = [
  { key: 'enabled', label: '启用', type: 'switch', hint: '关了就不给工具，也不发任何请求' },
  { key: 'token', label: 'GitHub 令牌', type: 'password', hint: '建议只勾 public_repo 或只读的细粒度令牌；只存在本地设置里' },
  { key: 'repo', label: '默认仓库', type: 'text', placeholder: 'owner/name', hint: '工具不传 repo 时用它' },
]

const clip = (s, n) => (String(s == null ? '' : s).length > n ? String(s).slice(0, n) : String(s == null ? '' : s))

/** 把 "owner/name"、带 .git 的地址、github.com 网址都规整成 owner/name；认不出返回 '' */
export function parseRepo(input) {
  const s = String(input == null ? '' : input).trim()
  if (!s) return ''
  const m = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/#?].*)?$/i.exec(s)
  const pair = m ? [m[1], m[2]] : s.replace(/\.git$/i, '').split('/')
  if (pair.length !== 2) return ''
  const [owner, name] = pair.map((x) => String(x || '').trim())
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) return ''
  return `${owner}/${name}`
}

export function normalize(raw = {}) {
  return {
    enabled: raw.enabled !== false,
    token: String(raw.token || '').trim(),
    repo: parseRepo(raw.repo || '') || String(raw.repo || '').trim().slice(0, 100),
  }
}

function headers(token) {
  const h = { Accept: 'application/vnd.github+json', 'User-Agent': UA, 'X-GitHub-Api-Version': '2022-11-28' }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

/** 把 GitHub 的非 2xx 回应翻成人话 */
export function explainStatus(status, body = '') {
  if (status === 401) return '令牌无效或过期了（GitHub 返回 401）'
  if (status === 403) return /rate limit/i.test(body) ? 'GitHub 限流了，过会儿再试' : '没权限（403），令牌可能没开 public_repo，或这个仓库是私有的'
  if (status === 404) return '没找到（404）：仓库名或路径不对，或者私有库的令牌没权限'
  if (status === 422) return '请求参数不对（422）'
  if (status === 451) return '仓库已被下架（451）'
  if (status >= 500) return `GitHub 那边出错了（${status}）`
  return `GitHub 返回 ${status}`
}

async function ghFetch(url, token, fetchImpl) {
  const f = fetchImpl || ((u, o) => fetch(u, o))
  const r = await f(url, { headers: headers(token), signal: AbortSignal.timeout(TIMEOUT) })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  if (!r.ok) throw new Error(explainStatus(r.status, text))
  return json
}

/** 列目录（或看到文件时回文件信息） */
export async function listDir({ repo, path = '', ref = '', token, fetchImpl }) {
  const r = parseRepo(repo)
  if (!r) throw new Error('仓库名要写成 owner/name')
  const p = String(path || '').replace(/^\/+|\/+$/g, '')
  const q = new URLSearchParams()
  if (ref) q.set('ref', ref)
  const url = `${API}/repos/${r}/contents/${p.split('/').map(encodeURIComponent).join('/')}${q.toString() ? '?' + q : ''}`
  const j = await ghFetch(url, token, fetchImpl)
  const arr = Array.isArray(j) ? j : [j]
  const items = arr.slice(0, MAX_LIST).map((x) => `${x.type === 'dir' ? 'd/' : 'f '} ${x.path}${x.type === 'dir' ? '' : ` (${x.size || 0}B)`}`)
  return { repo: r, path: p, count: arr.length, text: items.join('\n') }
}

/** 读一个文件（只读到 MAX_FILE_CHARS） */
export async function readFile({ repo, path, ref = '', token, fetchImpl }) {
  const r = parseRepo(repo)
  if (!r) throw new Error('仓库名要写成 owner/name')
  const p = String(path || '').replace(/^\/+/, '')
  if (!p) throw new Error('要给文件路径（path）')
  const q = new URLSearchParams()
  if (ref) q.set('ref', ref)
  const url = `${API}/repos/${r}/contents/${p.split('/').map(encodeURIComponent).join('/')}${q.toString() ? '?' + q : ''}`
  const j = await ghFetch(url, token, fetchImpl)
  if (Array.isArray(j)) throw new Error('这个路径是个文件夹，用列目录')
  if (j.type && j.type !== 'file') throw new Error(`这个路径不是普通文件（${j.type}）`)
  let text = ''
  if (j.encoding === 'base64' && typeof j.content === 'string') text = Buffer.from(j.content.replace(/\n/g, ''), 'base64').toString('utf8')
  else if (typeof j.content === 'string') text = j.content
  const cut = text.length > MAX_FILE_CHARS
  return { repo: r, path: p, size: j.size || text.length, text: clip(text, MAX_FILE_CHARS), cut, html: j.html_url || '' }
}

/** 搜代码（GitHub 代码搜索），repo 给了就限定在这个仓库里 */
export async function searchCode({ q, repo = '', token, fetchImpl }) {
  const query = String(q || '').trim()
  if (!query) throw new Error('要给搜索词（q）')
  const r = parseRepo(repo)
  const full = r ? `${query} repo:${r}` : query
  const url = `${API}/search/code?q=${encodeURIComponent(full)}&per_page=${MAX_SEARCH}`
  const j = await ghFetch(url, token, fetchImpl)
  const items = (j.items || []).slice(0, MAX_SEARCH).map((x) => `${x.repository?.full_name || ''} ${x.path}`)
  return { total: j.total_count || 0, text: items.join('\n') }
}

const fmt = (r) => String((r && r.text) || '')

export default {
  id: 'github-repo',
  name: 'GitHub 仓库访问',
  version: '1.0.0',
  api: 1,
  description: '用主人的 GitHub 令牌读公共仓库：列目录、读文件、搜代码',
  defaults: DEFAULTS,
  settings: SETTINGS,

  setup(api) {
    const s = () => normalize(api.settings() || {})
    const resolveRepo = (repo, c) => {
      const r = parseRepo(repo) || (c.repo ? parseRepo(c.repo) : '')
      if (!r) throw new Error('没说仓库，也没填默认仓库（面板里填 owner/name）')
      return r
    }

    api.rule(() => {
      const c = normalize(api.settings() || {})
      if (!c.enabled || !c.token) return ''
      return '你会用 GitHub 仓库工具：github_list 列目录、github_read 读文件、github_search 搜代码（只读公开仓库；只在主人私聊里能用）。'
    })

    api.tool(({ chat, level }) => {
      const c = s()
      if (!c.enabled || !c.token) return []
      if (level !== 'full' || chat.kind !== 'private') return [] // 只在主人私聊里给
      return [
        api.defineTool({
          name: 'github_list',
          description: '列一个 GitHub 仓库目录/看一个路径。不传 repo 用默认仓库。',
          properties: {
            repo: { type: 'string', description: 'owner/name，可不填' },
            path: { type: 'string', description: '目录路径，不填是根目录' },
            ref: { type: 'string', description: '分支或提交，可不填' },
          },
          execute: async ({ repo, path, ref }) => {
            const cc = s()
            try {
              const r = await listDir({ repo: repo ? resolveRepo(repo, cc) : resolveRepo('', cc), path, ref, token: cc.token })
              return { ok: true, message: `${r.repo}${r.path ? '/' + r.path : ''}（共 ${r.count} 项）:\n${r.text || '（空）'}`.slice(0, 6000) }
            } catch (e) { return { ok: false, message: String(e.message || e) } }
          },
        }),
        api.defineTool({
          name: 'github_read',
          description: '读一个 GitHub 仓库里的文件内容（只读，最多 12000 字）。',
          properties: {
            path: { type: 'string', description: '文件路径' },
            repo: { type: 'string', description: 'owner/name，可不填' },
            ref: { type: 'string', description: '分支或提交，可不填' },
          },
          required: ['path'],
          execute: async ({ repo, path, ref }) => {
            const cc = s()
            try {
              const r = await readFile({ repo: repo ? resolveRepo(repo, cc) : resolveRepo('', cc), path, ref, token: cc.token })
              return { ok: true, message: `${r.repo}/${r.path}（${r.size}B）${r.cut ? '（太长，截了前 12000 字）' : ''}\n${r.text}`.slice(0, 13000) }
            } catch (e) { return { ok: false, message: String(e.message || e) } }
          },
        }),
        api.defineTool({
          name: 'github_search',
          description: '在 GitHub 上搜代码；给了 repo 就只搜这个仓库。',
          properties: {
            q: { type: 'string', description: '搜索词' },
            repo: { type: 'string', description: 'owner/name，可不填（不填就全站搜）' },
          },
          required: ['q'],
          execute: async ({ q, repo }) => {
            const cc = s()
            try {
              const r = await searchCode({ q, repo: repo ? resolveRepo(repo, cc) : '', token: cc.token })
              return { ok: true, message: `搜到 ${r.total} 条（最多列 ${MAX_SEARCH} 条）:\n${r.text || '（没有命中）'}`.slice(0, 4000) }
            } catch (e) { return { ok: false, message: String(e.message || e) } }
          },
        }),
      ]
    })

    api.command({
      name: 'gh',
      aliases: ['github'],
      desc: '/gh —— 看 GitHub 仓库工具现在怎么配的（令牌只显示有没有）',
      run: () => {
        const c = s()
        const cfg = api.config() || {}
        return [
          `GitHub 仓库访问：${c.enabled ? '开着' : '关着'}`,
          `令牌：${c.token ? '已填（' + c.token.length + ' 位）' : '没填'}`,
          `默认仓库：${c.repo || '（没填）'}`,
          `插件总开关：${cfg.enabled === false ? '关' : '开'}，试运行：${cfg.dryRun ? '开' : '关'}`,
          '工具只在主人私聊里给：github_list / github_read / github_search',
        ].join('\n')
      },
    })
  },
}
