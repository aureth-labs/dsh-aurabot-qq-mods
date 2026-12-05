// 表情语义解读（sticker-sense）—— 让她知道自己发的表情包到底在说什么。
//
// 起因（主人的原话）：
//   「你知道你发的这个表情包是什么意思吗」—— 她答不上来。
//
// 表情库里只有「名字 + 情绪标签」：名字是视觉模型起的一句话（「委屈巴巴的小猫」），
// 但那不是语义 —— 说不出「这图在表达什么、什么场合用、有没有梗」。
//
// 这个模块做的事：
//   1. 给表情库里的每张图生成一份「语义解读」（画面 / 文字 / 情绪 / 场合 / 梗）
//   2. 解读存进自己的数据目录，不污染表情库
//   3. 给她一个工具，发之前能查、被问到时能答
//
// 复用插件已有的视觉能力（askModel / canSeeImages / visionModelOf），不另配 API key。
//
// 纯逻辑在 lib/reading.mjs，是纯函数，可单测。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import {
  MAX_READING_CHARS,
  cacheUsable,
  dayKey,
  looksThin,
  parseReading,
  readingPrompt,
  render,
  search,
} from './lib/reading.mjs'

export default {
  id: 'sticker-sense',
  name: '表情语义解读',
  version: '1.0.0',
  api: 1,
  description: '给表情库里的每张图生成语义解读（画面/文字/情绪/场合/梗），被问「这表情什么意思」时答得上来',

  defaults: {
    enabled: true,
    autoOnCollect: true,
    maxPerRun: 3,
    maxReadingChars: 400,
  },

  settings: [
    { key: 'enabled', label: '启用表情解读', type: 'switch', hint: '关掉后不解读、工具也撤掉' },
    { key: 'autoOnCollect', label: '收到新表情自动解读', type: 'switch', hint: '默认开。只解读新收的，不重跑旧的' },
    { key: 'maxPerRun', label: '一次最多解读几张', type: 'number', min: 1, max: 20, hint: '默认 3。每张要调一次视觉模型，别贪多' },
    { key: 'maxReadingChars', label: '每条解读最多多少字', type: 'number', min: 100, max: 1000, hint: '默认 400' },
  ],

  setup(api) {
    const log = api.log

    const file = () => join(api.dataDir(), 'readings.json')
    let cache = null

    function loadAll() {
      if (cache) return cache
      const p = file()
      if (!existsSync(p)) { cache = { items: {} }; return cache }
      try {
        const j = JSON.parse(readFileSync(p, 'utf8'))
        cache = j && typeof j === 'object' && j.items ? j : { items: {} }
      } catch (error) {
        log.warn?.(`表情解读：读取失败 ${error && error.message}`)
        cache = { items: {} }
      }
      return cache
    }

    function saveAll(data) {
      try {
        mkdirSync(api.dataDir(), { recursive: true })
        const p = file()
        const tmp = `${p}.tmp`
        writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8')
        renameSync(tmp, p)
        cache = data
      } catch (error) {
        log.warn?.(`表情解读：写入失败 ${error && error.message}`)
      }
    }

    /** 拿表情库（走 stickers 模块的公开导出）。 */
    function stickerLibrary() {
      try {
        const st = api.use('stickers')
        if (!st) return []
        const lib = typeof st.library === 'function' ? st.library() : null
        if (Array.isArray(lib)) return lib
        if (lib && Array.isArray(lib.items)) return lib.items
        return []
      } catch (error) {
        log.debug?.('表情解读：拿不到表情库', error && error.message)
        return []
      }
    }

    /**
     * 按文件头判断图片类型。
     *
     * 踩过的坑：原来硬编码 'image/png'，结果一张 .jpg 的表情报
     * 「Declared image type does not match its bytes」，反复失败。
     * 表情库里 png / jpg / gif / webp 都有，必须按真实字节判断。
     */
    function mimeOf(buf) {
      if (!buf || buf.length < 12) return ''
      const b = buf
      if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
      if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
      if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
      if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
        && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
      return ''
    }

    /** 太小的图（缩略图级）模型看不清，直接跳过，别浪费一次调用。 */
    const MIN_IMAGE_BYTES = 2048

    /** 拿某张表情的图片字节（走 stickers 的 segmentFor / 或直接读文件）。 */
    function stickerBytes(item) {
      try {
        const st = api.use('stickers')
        if (st && typeof st.segmentFor === 'function') {
          const seg = st.segmentFor(item)
          const b64 = seg?.data?.file || seg?.data?.file_base || ''
          const m = /base64:\/\/(.+)$/.exec(String(b64))
          if (m) {
            const buf = Buffer.from(m[1], 'base64')
            const mime = mimeOf(buf)
            if (buf.length >= MIN_IMAGE_BYTES && mime) return { buf, mime }
          }
        }
      } catch {}
      // 退路：直接读表情库目录里的文件
      // 注意路径：表情库在 plugins-data/aurabot/stickers/，
      // 而 api.dataDir() 指的是 modules-data/<id>/，两者不是同一个父目录。
      // 所以这里用 api.dataDir() 往上退三层再进 stickers。
      try {
        const file = String(item?.file || '')
        if (file) {
          const base = api.dataDir()                       // .../plugins-data/aurabot/modules-data/sticker-sense
          const stickersDir = join(base, '..', '..', 'stickers')
          const p = join(stickersDir, file)
          if (existsSync(p)) {
            const buf = readFileSync(p)
            const mime = mimeOf(buf)
            if (buf.length >= MIN_IMAGE_BYTES && mime) return { buf, mime }
          }
        }
      } catch (error) {
        log.debug?.('表情解读：读文件失败', error && error.message)
      }
      return null
    }

    /** 调视觉模型解读一张。 */
    async function readOne(item, { force = false } = {}) {
      const s = api.settings()
      if (!s.enabled) return { ok: false, message: '表情解读是关的' }
      if (!item || !item.md5) return { ok: false, message: '这张表情没有 md5，认不出' }

      const all = loadAll()
      const prev = all.items[item.md5]
      if (!force && cacheUsable(prev, { md5: item.md5 })) {
        return { ok: true, cached: true, reading: prev.reading, message: render({ ...item, reading: prev.reading }) }
      }

      // 拿图
      const bytes = stickerBytes(item)
      if (!bytes) {
        // 记一笔「跳过」，避免每次 fill 都反复重试同一张
        all.items[item.md5] = {
          md5: item.md5,
          name: String(item.name || ''),
          tags: Array.isArray(item.tags) ? item.tags : [],
          reading: '',
          skipped: true,
          skipReason: '图片太小或格式认不出，模型看不清',
          at: Date.now(),
          day: dayKey(),
        }
        saveAll(all)
        return { ok: false, skipped: true, message: '这张图太小或格式认不出，跳过' }
      }

      // 调模型
      let text = ''
      try {
        const ask = await importVisionAsk()
        if (!ask) return { ok: false, message: '插件没提供可用的看图接口' }
        text = await ask({
          prompt: readingPrompt({ name: item.name, tags: item.tags }),
          buf: bytes.buf,
          mime: bytes.mime,
        })
      } catch (error) {
        log.warn?.(`表情解读：调模型失败 ${error && error.message}`)
        return { ok: false, message: `调模型失败：${error && error.message ? error.message : error}` }
      }

      const parsed = parseReading(text)
      if (!parsed.ok) return { ok: false, message: '模型没给出解读' }

      const thin = looksThin(parsed.reading)
      const cap = Math.max(100, Number(s.maxReadingChars) || MAX_READING_CHARS)
      const reading = parsed.reading.slice(0, cap)

      all.items[item.md5] = {
        md5: item.md5,
        name: String(item.name || ''),
        tags: Array.isArray(item.tags) ? item.tags : [],
        reading,
        parts: parsed.parts,
        thin: thin.thin,
        thinReason: thin.reason || '',
        at: Date.now(),
        day: dayKey(),
      }
      saveAll(all)

      return {
        ok: true,
        reading,
        thin: thin.thin,
        message: render({ ...item, reading }),
      }
    }

    /**
     * 借插件的视觉能力。
     *
     * 插件把 askModel / canSeeImages / visionModelOf 放在 core/llm.js，
     * 模块通过 api.lib('core/llm.js') 拿到（API.md 里列在「内部源码」）。
     */
    async function importVisionAsk() {
      let llm = null
      try {
        llm = api.lib('core/llm.js')
      } catch (error) {
        log.debug?.('表情解读：拿不到 core/llm.js', error && error.message)
        return null
      }
      if (!llm || typeof llm.askModel !== 'function') return null

      return async ({ prompt, buf, mime }) => {
        const cfg = api.config()
        const target = typeof llm.visionModelOf === 'function' ? llm.visionModelOf(cfg) : null
        // 模型看不了图就别硬发
        if (typeof llm.canSeeImages === 'function') {
          const ok = await llm.canSeeImages(api.dsh, cfg, target)
          if (ok === false) throw new Error('当前模型看不了图，换一个能看图的模型')
        }
        const call = (extra = {}) => llm.askModel(api.dsh, {
          module: 'sticker-sense',
          cfg,
          ...(target ? { model: target } : {}),
          system: '你看图说人话。不要复述画面，直接说这个表情在表达什么。',
          text: prompt,
          images: [{ data: buf.toString('base64'), mediaType: mime }],
          maxTokens: 1200,
          temperature: 0.3,
          ...extra,
        })
        let t = await call()
        // 推理模型可能把预算吃光，正文空着回来：关思考再试一次
        if (!t) t = await call({ reasoningEffort: 'off', maxTokens: 2500, temperature: 0.1 })
        return t || ''
      }
    }

    /** 批量补解读（只补没解读过的）。 */
    async function fillMissing({ limit } = {}) {
      const s = api.settings()
      if (!s.enabled) return { ok: false, message: '表情解读是关的' }
      const lib = stickerLibrary()
      if (!lib.length) return { ok: false, message: '表情库是空的' }
      const all = loadAll()
      const todo = lib.filter((it) => it && it.md5 && !cacheUsable(all.items[it.md5], { md5: it.md5 }))
      const n = Math.max(1, Math.min(20, Number(limit) || Number(s.maxPerRun) || 3))
      const batch = todo.slice(0, n)
      if (!batch.length) return { ok: true, message: `表情库 ${lib.length} 张，都解读过了`, done: 0 }

      let ok = 0
      const fails = []
      for (const it of batch) {
        const r = await readOne(it)
        if (r.ok) ok++
        else fails.push(`${it.name || it.md5.slice(0, 6)}：${r.message}`)
      }
      return {
        ok: true,
        done: ok,
        remaining: Math.max(0, todo.length - ok),
        message: [
          `解读了 ${ok} 张，还剩 ${Math.max(0, todo.length - ok)} 张没解读。`,
          fails.length ? `失败 ${fails.length} 张：${fails.slice(0, 3).join('；')}` : '',
        ].filter(Boolean).join('\n'),
      }
    }

    // ---------- 收到新表情时自动解读 ----------
    api.on('message', async (msg) => {
      const s = api.settings()
      if (!s.enabled || s.autoOnCollect === false) return false
      try {
        const list = Array.isArray(msg?.stickers) ? msg.stickers : []
        if (!list.length) return false
        // 只处理前几张，别一次烧太多
        for (const seg of list.slice(0, Math.max(1, Number(s.maxPerRun) || 3))) {
          const md5 = String(seg?.md5 || seg?.data?.md5 || '').trim()
          if (!md5) continue
          const lib = stickerLibrary()
          const item = lib.find((x) => x && x.md5 === md5)
          if (!item) continue
          const all = loadAll()
          if (cacheUsable(all.items[md5], { md5 })) continue
          await readOne(item)
        }
      } catch (error) {
        log.debug?.('表情解读：自动解读失败', error && error.message)
      }
      return false // 不接管消息
    })

    // ---------- 工具 ----------
    api.tool(({ chat }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'sticker_sense',
          description: '查一个表情包是什么意思。按名字或关键词搜，返回画面/文字/情绪/什么场合用。别人问「你发的这个表情什么意思」时用。',
          properties: {
            query: { type: 'string', description: '表情的名字或关键词，比如「委屈」「小猫」「无语」' },
          },
          required: ['query'],
          execute: async ({ query } = {}) => {
            const q = String(query || '').trim()
            if (!q) return { ok: false, message: '要给个关键词' }
            const lib = stickerLibrary()
            if (!lib.length) return { ok: false, message: '表情库是空的' }
            const all = loadAll()
            // 把解读并进条目再搜
            const merged = lib.map((it) => ({ ...it, reading: all.items[it.md5]?.reading || '' }))
            const hits = search(merged, q)
            if (!hits.length) {
              return { ok: false, message: `表情库里没找到「${q}」。可以换个词，或者用 sticker_fill 先给表情补解读。` }
            }
            const top = hits.slice(0, 3)
            const lines = top.map((it, i) => `${i + 1}. ${render(it)}`)
            const unread = top.filter((it) => !it.reading).length
            return {
              ok: true,
              message: [
                ...lines,
                unread ? `\n（其中 ${unread} 张还没解读过，用 sticker_fill 补一下）` : '',
              ].filter(Boolean).join('\n\n'),
            }
          },
        }),
        api.defineTool({
          name: 'sticker_fill',
          description: '给表情库补语义解读（只补没解读过的）。想让自己更懂表情时用。',
          properties: {
            limit: { type: 'number', description: '这次补几张，默认按设置' },
          },
          execute: async ({ limit } = {}) => {
            const r = await fillMissing({ limit })
            return { ok: r.ok, message: r.message }
          },
        }),
        api.defineTool({
          name: 'sticker_sense_status',
          description: '看表情库解读了多少张、还有多少没解读。',
          properties: {},
          execute: async () => {
            const lib = stickerLibrary()
            const all = loadAll()
            const done = lib.filter((it) => cacheUsable(all.items[it.md5], { md5: it.md5 })).length
            const thin = Object.values(all.items).filter((x) => x.thin).length
            return {
              ok: true,
              message: `表情库 ${lib.length} 张，已解读 ${done} 张，还没解读 ${lib.length - done} 张${thin ? `；其中 ${thin} 张解读偏薄` : ''}`,
            }
          },
        }),
      ]
    })

    // ---------- 规则 ----------
    api.rule(() => {
      if (!api.settings().enabled) return ''
      return [
        '你发过什么表情、那个表情什么意思，你心里得有数。',
        '别人问「你这个表情什么意思」时，用 sticker_sense 查，别含糊带过。',
        '查不到就说还没解读过，别编一个意思出来。',
      ].join('\n')
    })

    // ---------- 命令 ----------
    api.command({
      name: '表情',
      aliases: ['sticker', '表情意思'],
      desc: '查表情意思：/表情 委屈；/表情 补 5 补解读',
      run: async (arg) => {
        if (!api.settings().enabled) return '表情解读是关的'
        const raw = String(arg || '').trim()
        if (!raw) {
          const lib = stickerLibrary()
          const all = loadAll()
          const done = lib.filter((it) => cacheUsable(all.items[it.md5], { md5: it.md5 })).length
          return `表情库 ${lib.length} 张，已解读 ${done} 张。\n查：/表情 委屈\n补：/表情 补 5`
        }
        if (raw.startsWith('补')) {
          const n = Number(raw.replace(/^补\s*/, '')) || undefined
          const r = await fillMissing({ limit: n })
          return r.message
        }
        const lib = stickerLibrary()
        const all = loadAll()
        const merged = lib.map((it) => ({ ...it, reading: all.items[it.md5]?.reading || '' }))
        const hits = search(merged, raw)
        if (!hits.length) return `没找到「${raw}」。`
        return hits.slice(0, 3).map((it, i) => `${i + 1}. ${render(it)}`).join('\n\n')
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const lib = stickerLibrary()
      const all = loadAll()
      const done = lib.filter((it) => cacheUsable(all.items[it.md5], { md5: it.md5 })).length
      return {
        ok: true,
        enabled: api.settings().enabled,
        total: lib.length,
        read: done,
        missing: Math.max(0, lib.length - done),
        stored: Object.keys(all.items).length,
      }
    })

    api.route('/search', async (req) => {
      const url = String(req?.url || '')
      const q = new URLSearchParams(url.split('?')[1] || '').get('q') || ''
      const lib = stickerLibrary()
      const all = loadAll()
      const merged = lib.map((it) => ({ ...it, reading: all.items[it.md5]?.reading || '' }))
      return { ok: true, hits: search(merged, q).slice(0, 10) }
    })

    api.route('/fill', async (req) => {
      const url = String(req?.url || '')
      const n = Number(new URLSearchParams(url.split('?')[1] || '').get('n')) || undefined
      return await fillMissing({ limit: n })
    })

    log.info(`表情语义解读启动：表情库 ${stickerLibrary().length} 张，已解读 ${Object.keys(loadAll().items).length} 张`)

    return {
      readOne,
      fill: fillMissing,
      search: (q) => {
        const lib = stickerLibrary()
        const all = loadAll()
        return search(lib.map((it) => ({ ...it, reading: all.items[it.md5]?.reading || '' })), q)
      },
      readings: () => loadAll().items,
    }
  },
}
