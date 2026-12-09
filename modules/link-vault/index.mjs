// 链接库（link-vault）—— 存她看到的、也存主人发的；带标题、地址、时长，能搜回来。
//
// 起因：主人发过一条 4 分 41 秒的视频，她只记了标题，七天后想找找不到，
// 日记里写着「他说你把链接发我一下，我不知道是哪个了」。
//
// 这个模块补的就是这一步：
//   · 存：URL + 标题 + 时长 + 作者 + 平台 + 备注，一起落盘
//   · 搜：标题片段、时长（4:41 / 4分41秒）、作者、平台都能命中
//   · 去重：同一条内容（同一个 BV 号 / 同一个 path）只留一条，新的覆盖旧的
//
// 纯逻辑在 lib/links.mjs，是纯函数，可单测。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  dedupeKey,
  extractBvid,
  extractDuration,
  extractUrls,
  formatDuration,
  mergeRecords,
  platformOf,
  rank,
  render,
} from './lib/links.mjs'

const MAX_RECORDS = 5000

export default {
  id: 'link-vault',
  name: '链接库',
  version: '1.0.0',
  api: 1,
  description: '存她看到和主人发来的链接（标题+地址+时长+作者），支持关键词与时长检索、自动去重',

  defaults: {
    enabled: true,
    autoCapture: true,
    captureOwner: true,
    captureSelf: true,
    maxRecords: 5000,
    maxRender: 5,
    ownerOnly: false,
  },

  settings: [
    { key: 'enabled', label: '启用链接库', type: 'switch', hint: '关掉后不自动存、工具也撤掉' },
    { key: 'autoCapture', label: '自动抓链接', type: 'switch', hint: '默认开。聊天里出现的链接自动存一条' },
    { key: 'captureOwner', label: '存主人发的', type: 'switch', hint: '默认开' },
    { key: 'captureSelf', label: '存她自己看的', type: 'switch', hint: '默认开。从她看过的内容里抓' },
    { key: 'maxRecords', label: '最多存多少条', type: 'number', min: 100, max: 50000, hint: '默认 5000，超了删最旧的' },
    { key: 'maxRender', label: '一次最多列几条', type: 'number', min: 1, max: 20, hint: '默认 5' },
    { key: 'ownerOnly', label: '只有主人能查', type: 'switch', hint: '默认关。开着时群里别人问不到' },
  ],

  setup(api) {
    const log = api.log

    const file = () => join(api.dataDir(), 'links.jsonl')

    // ---------- 存储 ----------
    let cache = null

    function load() {
      if (cache) return cache
      const p = file()
      if (!existsSync(p)) { cache = []; return cache }
      const out = []
      try {
        for (const line of readFileSync(p, 'utf8').split('\n')) {
          const t = line.trim()
          if (!t) continue
          try { out.push(JSON.parse(t)) } catch { /* 坏行跳过 */ }
        }
      } catch (error) {
        log.warn?.(`链接库读取失败：${error && error.message}`)
      }
      cache = out
      return cache
    }

    function save(list) {
      const p = file()
      try {
        mkdirSync(api.dataDir(), { recursive: true })
        const tmp = `${p}.tmp`
        const lines = list.map((r) => JSON.stringify(r)).join('\n')
        writeFileSync(tmp, lines ? lines + '\n' : '', 'utf8')
        renameSync(tmp, p)
        cache = list
      } catch (error) {
        log.warn?.(`链接库写入失败：${error && error.message}`)
      }
    }

    /** 存一条（自动去重）。 */
    function put(rec) {
      const list = load()
      const key = dedupeKey(rec.url, rec)
      const idx = list.findIndex((r) => r.key === key)
      let merged
      if (idx >= 0) {
        merged = mergeRecords(list[idx], { ...rec, key })
        list[idx] = merged
      } else {
        merged = { ...rec, key, id: rec.id || randomUUID().slice(0, 8) }
        list.push(merged)
      }
      const cap = Math.max(100, Number(api.settings().maxRecords) || MAX_RECORDS)
      if (list.length > cap) list.splice(0, list.length - cap)
      save(list)
      return merged
    }

    /** 从一段文字里抓链接并存。 */
    function captureFrom(text, { source = 'owner', note = '' } = {}) {
      const s = String(text || '')
      if (!s) return []
      const s2 = api.settings()
      if (s2.captureOwner === false && source === 'owner') return []
      if (s2.captureSelf === false && source === 'self') return []

      const urls = extractUrls(s)
      const bvid = extractBvid(s)
      // 只有 BV 号没有链接时，补成完整地址
      if (!urls.length && bvid) urls.push(`https://www.bilibili.com/video/${bvid}`)
      if (!urls.length) return []

      const dur = extractDuration(s)
      const saved = []
      for (const url of urls) {
        const plat = platformOf(url)
        const bv = /(BV[0-9A-Za-z]{10})/.exec(url)?.[1] || bvid
        const rec = put({
          url,
          bvid: bv || '',
          title: '',
          author: '',
          platform: plat?.id || 'web',
          platformName: plat?.name || '网页',
          duration: dur?.text || '',
          seconds: dur?.seconds || 0,
          note,
          source,
          sources: [source],
          tags: [],
          at: Date.now(),
        })
        saved.push(rec)
      }
      if (saved.length) log.info(`链接库：存了 ${saved.length} 条（${source}）`)
      return saved
    }

    // ---------- 自动抓：主人发的 + 她看到的 ----------
    api.on('message', async (msg) => {
      if (!api.settings().enabled || api.settings().autoCapture === false) return false
      try {
        const text = String(msg?.text || '')
        if (!text) return false
        const urls = extractUrls(text)
        const bv = extractBvid(text)
        if (!urls.length && !bv) return false
        captureFrom(text, {
          source: api.isOwner(msg?.userId) ? 'owner' : 'guest',
          note: '',
        })
      } catch (error) {
        log.debug?.('链接库自动抓失败：', error && error.message)
      }
      return false // 不接管消息
    })

    // ---------- 工具 ----------
    api.tool(({ chat }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'link_save',
          description: '把一条链接存进库，带上标题、备注。别人发你好东西、或你看到值得留的，存一条，以后能搜回来。',
          properties: {
            url: { type: 'string', description: '链接地址' },
            title: { type: 'string', description: '标题，尽量写全' },
            note: { type: 'string', description: '备注：时长、看点、为什么存。比如「4分41秒，讲呼吸的」' },
            author: { type: 'string', description: '作者 / UP 主，可空' },
          },
          required: ['url'],
          execute: async ({ url, title, note, author } = {}) => {
            const u = String(url || '').trim()
            if (!/^https?:\/\//i.test(u)) return { ok: false, message: '链接要以 http:// 或 https:// 开头' }
            const plat = platformOf(u)
            const dur = extractDuration(`${note || ''} ${title || ''}`)
            const rec = put({
              url: u,
              bvid: /(BV[0-9A-Za-z]{10})/.exec(u)?.[1] || '',
              title: String(title || '').trim(),
              author: String(author || '').trim(),
              platform: plat?.id || 'web',
              platformName: plat?.name || '网页',
              duration: dur?.text || '',
              seconds: dur?.seconds || 0,
              note: String(note || '').trim(),
              source: 'tool',
              sources: ['tool'],
              tags: [],
              at: Date.now(),
            })
            return { ok: true, message: `存好了：\n${render(rec)}` }
          },
        }),
        api.defineTool({
          name: 'link_find',
          description: '在链接库里搜。标题片段、时长（4:41 / 4分41秒）、作者、平台都能搜。找「那条几分的视频」时用这个。',
          properties: {
            query: { type: 'string', description: '关键词，比如「呼吸」「4:41」「B站」' },
            limit: { type: 'number', description: '最多几条，默认 5' },
          },
          required: ['query'],
          execute: async ({ query, limit } = {}) => {
            const q = String(query || '').trim()
            if (!q) return { ok: false, message: '要给个关键词' }
            const all = load()
            const n = Math.max(1, Math.min(20, Number(limit) || Number(api.settings().maxRender) || 5))
            const hits = rank(all, q, n)
            if (!hits.length) {
              return { ok: false, message: `库里没找到「${q}」。可以换个词，或者用 link_list 看看最近存了什么。` }
            }
            return {
              ok: true,
              message: `找到 ${hits.length} 条：\n\n${hits.map((r, i) => `${i + 1}. ${render(r)}`).join('\n\n')}`,
            }
          },
        }),
        api.defineTool({
          name: 'link_list',
          description: '看链接库里最近存的几条。',
          properties: {
            limit: { type: 'number', description: '几条，默认 10' },
          },
          execute: async ({ limit } = {}) => {
            const all = load()
            if (!all.length) return { ok: true, message: '库里还是空的' }
            const n = Math.max(1, Math.min(30, Number(limit) || 10))
            const recent = [...all].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0)).slice(0, n)
            return { ok: true, message: `最近 ${recent.length} 条：\n\n${recent.map((r, i) => `${i + 1}. ${render(r)}`).join('\n\n')}` }
          },
        }),
      ]
    })

    // ---------- 规则 ----------
    api.rule(() => {
      if (!api.settings().enabled) return ''
      return [
        '你有一个链接库，存着你看过的和主人发你的东西，带标题、地址、时长。',
        '别人问「那条几分的视频」「上次那个链接」时，用 link_find 搜，别凭印象说不知道。',
        '看到好东西、别人发你链接时，用 link_save 存一条，标题和时长尽量写全。',
        '搜不到就老实说没找到，别编一个链接出来。',
      ].join('\n')
    })

    // ---------- 命令 ----------
    api.command({
      name: '链接',
      aliases: ['link', '链'],
      desc: '查链接库：/链接 呼吸 或 /链接 4:41；/链接 存 URL 标题',
      run: async (arg, msg) => {
        if (!api.settings().enabled) return '链接库是关的'
        const s = api.settings()
        if (s.ownerOnly !== false && !api.isOwner(msg?.userId)) return '只有主人能查链接库'
        const raw = String(arg || '').trim()

        if (!raw) {
          const all = load()
          if (!all.length) return '库里还是空的。发个链接给我就自动存了。'
          const recent = [...all].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0)).slice(0, 5)
          return `最近 5 条：\n\n${recent.map((r, i) => `${i + 1}. ${render(r)}`).join('\n\n')}\n\n共 ${all.length} 条。搜：/链接 关键词`
        }

        // /链接 存 URL [标题]
        if (raw.startsWith('存 ')) {
          const rest = raw.slice(2).trim()
          const urls = extractUrls(rest)
          if (!urls.length) return '要存的话给我一个链接：/链接 存 https://... 标题'
          const title = rest.replace(urls[0], '').trim()
          const saved = captureFrom(urls[0], { source: 'command', note: title })
          return saved.length ? `存好了：\n${render(saved[0])}` : '没存成'
        }

        const hits = rank(load(), raw, Number(s.maxRender) || 5)
        if (!hits.length) return `没找到「${raw}」。`
        return `找到 ${hits.length} 条：\n\n${hits.map((r, i) => `${i + 1}. ${render(r)}`).join('\n\n')}`
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const all = load()
      return { ok: true, count: all.length, enabled: api.settings().enabled }
    })

    api.route('/search', async (req) => {
      const url = String(req?.url || '')
      const q = new URLSearchParams(url.split('?')[1] || '').get('q') || ''
      if (!q) return { ok: false, message: '缺 ?q=' }
      return { ok: true, hits: rank(load(), q, 20) }
    })

    api.route('/recent', async (req) => {
      const url = String(req?.url || '')
      const n = Number(new URLSearchParams(url.split('?')[1] || '').get('n')) || 20
      const all = [...load()].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0)).slice(0, n)
      return { ok: true, list: all }
    })

    log.info(`链接库启动：已有 ${load().length} 条`)

    return {
      save: (rec) => put(rec),
      capture: captureFrom,
      find: (q, n) => rank(load(), q, n),
      list: () => [...load()],
      count: () => load().length,
      formatDuration,
    }
  },
}
