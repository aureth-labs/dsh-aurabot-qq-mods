// 跨来源统一记忆层（memory-bridge）—— 把说说、日记、B站、抖音归到同一处。
//
// 起因（主人的原话）：
//   「说说、日记、刷视频、自己发的B站分享图分散在不同记忆里互不相通，
//    用户问起时她并不知道这些事。」
//
// 现状：四个来源各写各的库
//   modules-data/qzone-archive/qzone.json   她说说（29 条）
//   modules-data/local-diary/index.json     她日记（17 条）
//   bili.json history                       B站看过/评过（40 条）
//   douyin.json history                     抖音刷过（40 条）
//
// 每个库结构都不一样，检索时也各查各的。所以「昨天写了什么日记」和
// 「昨天刷了什么」在她脑子里是两件互不相干的事。
//
// 这个模块把它们归一成同一种形状，统一写进 memory（kind: 'seen'），
// 并提供跨来源检索。
//
// 纯逻辑在 lib/bridge.mjs，是纯函数，可单测。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import {
  SOURCES,
  dayKey,
  nextCursor,
  normalizeAll,
  search,
  stats,
} from './lib/bridge.mjs'

export default {
  id: 'memory-bridge',
  name: '跨来源统一记忆',
  version: '1.0.0',
  api: 1,
  description: '把说说、日记、B站、抖音刷过的内容归到同一处记忆，被问起时能一起答上来',

  defaults: {
    enabled: true,
    qzone: true,
    diary: true,
    bili: true,
    douyin: true,
    everyMinutes: 15,
    lookbackHours: 48,
    maxPerRun: 12,
  },

  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉后不再写记忆、工具也撤掉' },
    { key: 'qzone', label: '归一说说', type: 'switch', hint: '默认开' },
    { key: 'diary', label: '归一日记', type: 'switch', hint: '默认开' },
    { key: 'bili', label: '归一 B 站', type: 'switch', hint: '默认开' },
    { key: 'douyin', label: '归一抖音', type: 'switch', hint: '默认开' },
    { key: 'everyMinutes', label: '多久同步一次（分钟）', type: 'number', min: 5, max: 120, hint: '默认 15' },
    { key: 'lookbackHours', label: '往回看多少小时', type: 'number', min: 1, max: 168, hint: '默认 48。日记一天一条，窗口要够宽' },
    { key: 'maxPerRun', label: '一次最多写几条', type: 'number', min: 1, max: 40, hint: '默认 12' },
  ],

  setup(api) {
    const log = api.log

    const stateFile = () => join(api.dataDir(), 'state.json')
    let state = null

    function loadState() {
      if (state) return state
      const p = stateFile()
      if (!existsSync(p)) { state = { cursors: {}, total: 0 }; return state }
      try {
        const j = JSON.parse(readFileSync(p, 'utf8'))
        state = { cursors: j.cursors || {}, total: Number(j.total) || 0 }
      } catch {
        state = { cursors: {}, total: 0 }
      }
      return state
    }

    function saveState(s) {
      try {
        mkdirSync(api.dataDir(), { recursive: true })
        const p = stateFile()
        const tmp = `${p}.tmp`
        writeFileSync(tmp, JSON.stringify(s, null, 1), 'utf8')
        renameSync(tmp, p)
        state = s
      } catch (error) {
        log.warn?.(`跨来源统一记忆：写入失败 ${error && error.message}`)
      }
    }

    /** plugins-data/aurabot 根目录。 */
    function baseDir() {
      return join(api.dataDir(), '..', '..')
    }

    /** 读一个来源的原始数组。 */
    function readSource(src) {
      try {
        const p = join(baseDir(), src.path)
        if (!existsSync(p)) return []
        const j = JSON.parse(readFileSync(p, 'utf8'))
        return src.pick(j)
      } catch (error) {
        log.debug?.(`跨来源统一记忆：读 ${src.id} 失败`, error && error.message)
        return []
      }
    }

    function memory() {
      try {
        return api.lazy?.('memory') || api.use?.('memory') || null
      } catch {
        return null
      }
    }

    /** 同步一个来源。 */
    function syncOne(src) {
      const s = api.settings()
      const st = loadState()
      const cursor = Number(st.cursors[src.id]) || 0
      const since = Math.max(cursor, Date.now() - (Number(s.lookbackHours) || 48) * 3600_000)

      const raws = readSource(src)
      const items = normalizeAll(src.id, raws, { since, limit: Number(s.maxPerRun) || 12 })
      if (!items.length) return { ok: true, added: 0, message: '没有新内容' }

      const mem = memory()
      if (!mem || typeof mem.addEvent !== 'function') {
        return { ok: false, added: 0, message: 'memory 模块没开，写不了' }
      }

      let added = 0
      for (const it of items) {
        try {
          mem.addEvent({
            kind: 'seen',
            text: it.text,
            meta: it.meta,
            source: 'memory-bridge',
          })
          added++
        } catch (error) {
          log.warn?.(`跨来源统一记忆：写 ${src.id} 失败 ${error && error.message}`)
        }
      }

      st.cursors[src.id] = nextCursor(items, cursor)
      st.total = (Number(st.total) || 0) + added
      saveState(st)
      return { ok: true, added, message: `写了 ${added} 条` }
    }

    /** 同步全部开启的来源。 */
    function syncAll() {
      const s = api.settings()
      if (!s.enabled) return { ok: false, message: '是关的' }
      const out = []
      for (const src of SOURCES) {
        if (s[src.id] === false) continue
        const r = syncOne(src)
        if (r.added || !r.ok) out.push(`${src.label}：${r.message}`)
      }
      return { ok: true, message: out.length ? out.join('\n') : '没有新内容要记' }
    }

    /** 读全部来源、归一、合并（不写记忆，供检索用）。 */
    function gatherAll({ hours = 72 } = {}) {
      const s = api.settings()
      const since = Date.now() - Math.max(1, hours) * 3600_000
      const all = []
      for (const src of SOURCES) {
        if (s[src.id] === false) continue
        all.push(...normalizeAll(src.id, readSource(src), { since, limit: 200 }))
      }
      all.sort((a, b) => b.at - a.at)
      return all
    }

    // ---------- 定时同步 ----------
    api.every(Math.max(5, Number(api.settings().everyMinutes) || 15) * 60_000, () => {
      if (!api.settings().enabled) return
      try {
        const r = syncAll()
        if (r.message && r.message !== '没有新内容要记') log.info(`跨来源统一记忆：${r.message}`)
      } catch (error) {
        log.warn?.(`跨来源统一记忆：定时任务出错 ${error && error.message}`)
      }
    }, '跨来源统一记忆')

    api.later(90_000, () => {
      if (!api.settings().enabled) return
      try {
        const r = syncAll()
        log.info(`跨来源统一记忆：首次同步 —— ${r.message}`)
      } catch (error) {
        log.warn?.(`跨来源统一记忆：首次同步失败 ${error && error.message}`)
      }
    })

    // ---------- 工具 ----------
    api.tool(({ chat }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'memory_bridge_search',
          description: '跨来源查自己做过的事：说说、日记、B站、抖音一起搜。别人问「你最近都干了什么」时用。',
          properties: {
            query: { type: 'string', description: '关键词，比如「猫」「日记」「宫殿」' },
            hours: { type: 'number', description: '往回看几小时，默认 72' },
          },
          required: ['query'],
          execute: async ({ query, hours } = {}) => {
            const q = String(query || '').trim()
            if (!q) return { ok: false, message: '给个关键词' }
            const items = gatherAll({ hours: Number(hours) || 72 })
            const hits = search(items, q).slice(0, 8)
            if (!hits.length) return { ok: true, message: `最近没找到跟「${q}」有关的。` }
            const lines = hits.map((it) => {
              const t = new Date(it.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
              return `- ${t} [${it.source}] ${it.text.slice(0, 100)}`
            })
            return { ok: true, message: lines.join('\n') }
          },
        }),
        api.defineTool({
          name: 'memory_bridge_recent',
          description: '看最近各来源都发生了什么（说说/日记/B站/抖音混在一起按时间排）。',
          properties: {
            hours: { type: 'number', description: '往回看几小时，默认 24' },
          },
          execute: async ({ hours } = {}) => {
            const items = gatherAll({ hours: Number(hours) || 24 })
            if (!items.length) return { ok: true, message: '这段时间各来源都没什么动静。' }
            const lines = items.slice(0, 15).map((it) => {
              const t = new Date(it.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
              return `- ${t} [${it.source}] ${it.text.slice(0, 80)}`
            })
            return { ok: true, message: `最近 ${items.length} 条：\n${lines.join('\n')}` }
          },
        }),
        api.defineTool({
          name: 'memory_bridge_sync',
          description: '立刻把各来源的新内容写进记忆（不用等定时）。',
          properties: {},
          execute: async () => {
            const r = syncAll()
            return { ok: r.ok, message: r.message }
          },
        }),
      ]
    })

    // ---------- 命令 ----------
    api.command({
      name: '最近',
      aliases: ['recent', '都干了啥'],
      desc: '看最近各来源的事：/最近；/最近 48 看 48 小时内',
      run: async (arg) => {
        if (!api.settings().enabled) return '跨来源统一记忆是关的'
        const h = Math.max(1, Math.min(168, Number(String(arg || '').trim()) || 24))
        const items = gatherAll({ hours: h })
        if (!items.length) return `最近 ${h} 小时各来源都没什么动静。`
        const st = stats(items)
        const head = Object.entries(st).map(([k, v]) => `${k} ${v} 条`).join('、')
        const lines = items.slice(0, 10).map((it) => {
          const t = new Date(it.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
          return `- ${t} [${it.source}] ${it.text.slice(0, 60)}`
        })
        return `最近 ${h} 小时共 ${items.length} 条（${head}）：\n${lines.join('\n')}`
      },
    })

    api.command({
      name: '找过',
      aliases: ['bridge-search'],
      desc: '跨来源搜：/找过 猫',
      run: async (arg) => {
        if (!api.settings().enabled) return '跨来源统一记忆是关的'
        const q = String(arg || '').trim()
        if (!q) return '用法：/找过 关键词'
        const items = gatherAll({ hours: 168 })
        const hits = search(items, q).slice(0, 8)
        if (!hits.length) return `最近一周没找到跟「${q}」有关的。`
        return hits.map((it) => {
          const t = new Date(it.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
          return `- ${t} [${it.source}] ${it.text.slice(0, 70)}`
        }).join('\n')
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const st = loadState()
      const s = api.settings()
      return {
        ok: true,
        enabled: s.enabled,
        total: st.total || 0,
        cursors: st.cursors,
        sources: SOURCES.map((x) => ({ id: x.id, label: x.label, on: s[x.id] !== false })),
      }
    })

    api.route('/recent', async (req) => {
      const url = String(req?.url || '')
      const h = Number(new URLSearchParams(url.split('?')[1] || '').get('h')) || 24
      const items = gatherAll({ hours: Math.max(1, Math.min(168, h)) })
      return { ok: true, count: items.length, stats: stats(items), items: items.slice(0, 30) }
    })

    api.route('/search', async (req) => {
      const url = String(req?.url || '')
      const q = new URLSearchParams(url.split('?')[1] || '').get('q') || ''
      const items = gatherAll({ hours: 168 })
      return { ok: true, hits: search(items, q).slice(0, 20) }
    })

    api.route('/sync', async () => syncAll())

    log.info(`跨来源统一记忆启动：${SOURCES.filter((x) => api.settings()[x.id] !== false).map((x) => x.label).join('/')}，每 ${api.settings().everyMinutes} 分钟同步`)

    return {
      sync: syncAll,
      recent: (hours = 24) => gatherAll({ hours }),
      search: (q, hours = 168) => search(gatherAll({ hours }), q),
      stats: () => stats(gatherAll({ hours: 168 })),
    }
  },
}
