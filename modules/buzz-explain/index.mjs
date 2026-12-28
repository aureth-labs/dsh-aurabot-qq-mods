/**
 * buzz-explain —— 热词解释
 * 做什么：遇到不认识的网络热词 / 梗 / 新词时，用 Bing 搜一下，把几条结果的标题和摘要带回来，
 *   她自己看着答（不瞎编）。
 * 用到的接口：api.settings（设置）、api.tool/defineTool（工具 explain_buzz）、api.command（/梗）。
 * 外网：只访问 https://cn.bing.com/search（只读）。
 * 契约：扩展接口 v1（api: 1）；capabilities: network。
 */
import { parseBingHtml, bingUrl } from './lib/bing.mjs'

export { parseBingHtml, bingUrl, decodeEntities, stripTags } from './lib/bing.mjs'

export const DEFAULTS = { enabled: true, topN: 5, suffix: ' 是什么梗' }

export const SETTINGS = [
  { key: 'enabled', label: '启用', type: 'switch', hint: '关掉就不给工具' },
  { key: 'topN', label: '带回几条结果', type: 'number', min: 1, max: 8, step: 1 },
  { key: 'suffix', label: '搜索词后缀', type: 'text', hint: '比如「 是什么梗」「 什么意思」' },
]

export function normalize(raw = {}) {
  const n = Number(raw.topN)
  return {
    enabled: raw.enabled !== false,
    topN: Number.isFinite(n) ? Math.max(1, Math.min(8, Math.trunc(n))) : DEFAULTS.topN,
    suffix: raw.suffix == null ? DEFAULTS.suffix : String(raw.suffix),
  }
}

/** 去 Bing 搜一下，返回 [{title, url, snippet}] */
export async function searchBuzz(term, { fetchImpl, suffix = DEFAULTS.suffix, topN = DEFAULTS.topN } = {}) {
  const q = String(term || '').trim()
  if (!q) return []
  const f = fetchImpl || ((u, o) => fetch(u, o))
  const r = await f(bingUrl(q + String(suffix || '')), {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
      'accept-language': 'zh-CN,zh;q=0.9',
      accept: 'text/html',
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error('Bing HTTP ' + r.status)
  const html = await r.text()
  return parseBingHtml(html, topN)
}

export default {
  id: 'buzz-explain',
  name: '热词解释',
  version: '1.0.0',
  api: 1,
  description: '遇到不认识的网络热词、梗、新词时，用 Bing 搜一下把几条结果摘要拿回来',
  defaults: DEFAULTS,
  settings: SETTINGS,

  setup(api) {
    const cfg = () => normalize(api.settings() || {})

    api.rule(() => (cfg().enabled ? '碰到不认识的网络热词或梗，先调 explain_buzz 搜一下再答，别瞎编。' : ''))

    api.tool(({ level }) => {
      if (!cfg().enabled || level !== 'full') return []
      return [
        api.defineTool({
          name: 'explain_buzz',
          description: '遇到不认识的网络热词/梗时用：Bing 搜一下，返回几条结果的标题和摘要，照着答，别编。',
          properties: { term: { type: 'string', description: '要查的词，比如「奶蛙飞车」' } },
          required: ['term'],
          execute: async ({ term }) => {
            try {
              const c = cfg()
              const hits = await searchBuzz(String(term || ''), { suffix: c.suffix, topN: c.topN })
              if (!hits.length) return { ok: false, message: `没搜到「${term}」的结果` }
              const lines = hits.map((h, i) => `${i + 1}. ${h.title}${h.snippet ? ' —— ' + h.snippet : ''}${h.url ? '\n   ' + h.url : ''}`)
              return { ok: true, message: `「${term}」的搜索结果：\n` + lines.join('\n').slice(0, 4000) }
            } catch (e) { return { ok: false, message: '搜不了：' + (e && e.message ? e.message : e) } }
          },
        }),
      ]
    })

    api.command({
      name: '梗',
      aliases: ['buzz'],
      desc: '/梗 词 —— 搜一下这个词是什么梗',
      run: async (arg) => {
        const term = String(arg || '').trim()
        if (!term) return '用法：/梗 奶蛙飞车'
        try {
          const c = cfg()
          const hits = await searchBuzz(term, { suffix: c.suffix, topN: c.topN })
          if (!hits.length) return `没搜到「${term}」`
          return hits.map((h, i) => `${i + 1}. ${h.title}${h.snippet ? '：' + h.snippet : ''}`).join('\n').slice(0, 1500)
        } catch (e) { return '搜不了：' + (e && e.message ? e.message : e) }
      },
    })
  },
}
