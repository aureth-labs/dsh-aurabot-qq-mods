// B站视频解析（bili-read）：把 BV 号 / av 号 / B 站链接读成标题、简介和字幕。
// 入口只放定义和接线；网络、解析、拼装分别在 lib/ 里。
// 不读文件、不读插件配置、不需要 Cookie —— 唯一声明的能力是 network。

import { extractVideoRef } from './lib/parse.mjs'
import { createBiliReader } from './lib/read.mjs'
import { formatVideoRead } from './lib/format.mjs'

const DEFAULTS = {
  autoRead: true,
  autoBudgetMs: 6000,
  maxChars: 6000,
  descChars: 400,
  lang: 'zh',
  cacheMinutes: 30,
}

const AUTO_FAIL_NOTE = '别编视频内容；如果她在问这个视频，如实说没读到。'

function clampInt(value, min, max, fallback) {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function errorText(error) {
  return String(error?.message || error || '未知错误').replace(/\s+/g, ' ').slice(0, 300)
}

export default {
  id: 'bili-read',
  name: 'B站视频解析',
  version: '1.0.0',
  api: 1,
  description: '发来 BV 号或 B 站链接时，免登录读取视频的标题、简介和字幕，供她理解视频内容。',
  defaults: DEFAULTS,
  settings: [
    {
      key: 'autoRead',
      label: '发链接自动读',
      type: 'switch',
      hint: '用户消息里带 BV 号 / B 站链接时，自动把标题、简介和字幕附到这一轮上下文（默认开）',
    },
    {
      key: 'autoBudgetMs',
      label: '自动读最多等（毫秒）',
      type: 'number',
      min: 1000,
      max: 20000,
      step: 500,
      hint: '等太久就先放这一轮过去，后台读完会进缓存；默认 6000',
    },
    {
      key: 'maxChars',
      label: '字幕最多返回字数',
      type: 'number',
      min: 500,
      max: 30000,
      step: 500,
      hint: '太长会截断，并提示用 offset 续读；默认 6000',
    },
    {
      key: 'descChars',
      label: '简介最多展示字数',
      type: 'number',
      min: 0,
      max: 2000,
      step: 100,
      hint: '0 = 不展示简介；默认 400',
    },
    {
      key: 'lang',
      label: '字幕语言',
      type: 'select',
      options: [
        { value: 'zh', label: '中文优先' },
        { value: 'en', label: '英文优先' },
        { value: 'auto', label: '自动挑' },
      ],
      hint: '默认中文优先：人工 CC 中文 → AI 中文 → 英文 → 其它',
    },
    {
      key: 'cacheMinutes',
      label: '内存缓存（分钟）',
      type: 'number',
      min: 0,
      max: 1440,
      step: 5,
      hint: '同一个视频在缓存期内不重复请求 B 站；0 = 不缓存；默认 30',
    },
  ],

  setup(api) {
    const log = api.log || {}
    const reader = createBiliReader({ log })

    function settings() {
      const raw = { ...DEFAULTS, ...(api.settings?.() || {}) }
      const lang = String(raw.lang || 'zh').toLowerCase()
      return {
        autoRead: raw.autoRead !== false,
        autoBudgetMs: clampInt(raw.autoBudgetMs, 1000, 20000, DEFAULTS.autoBudgetMs),
        maxChars: clampInt(raw.maxChars, 500, 30000, DEFAULTS.maxChars),
        descChars: clampInt(raw.descChars, 0, 2000, DEFAULTS.descChars),
        lang: ['zh', 'en', 'auto'].includes(lang) ? lang : 'zh',
        cacheMinutes: clampInt(raw.cacheMinutes, 0, 1440, DEFAULTS.cacheMinutes),
      }
    }

    /** 读一个视频并按当前设置拼好文字，返回 { result, message }。 */
    async function readVideo(input, { part, lang, offset, limit } = {}) {
      const current = settings()
      const result = await reader.read(String(input ?? ''), {
        part: part === undefined || part === null || part === '' ? undefined : clampInt(part, 1, 100000, 1),
        lang: lang ? String(lang) : current.lang,
        ttlMs: current.cacheMinutes * 60_000,
      })
      const message = formatVideoRead(result, {
        offset: clampInt(offset, 0, 1_000_000_000, 0),
        limit: clampInt(limit, 200, 30000, current.maxChars),
        descChars: current.descChars,
      })
      return { result, message }
    }

    /** 自动读取带超时：超时先不附，后台继续读完会进缓存。 */
    async function autoReadText(text) {
      const current = settings()
      const pending = readVideo(text)
        .then(({ message }) => message)
        .catch((error) => `【B 站视频读取失败】${errorText(error)}。${AUTO_FAIL_NOTE}`)
      let timer
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), current.autoBudgetMs)
      })
      try {
        return await Promise.race([pending, timeout])
      } finally {
        clearTimeout(timer)
      }
    }

    // 用户消息里带 B 站链接时，自动把视频内容附到这轮给她的上下文。
    // 用 prompt 事件而不是 message：不接管这条消息，她照常回答，只是能看见内容。
    api.on('prompt', async (content, info = {}) => {
      try {
        const current = settings()
        if (!current.autoRead) return content
        const chat = info?.chat
        if (!chat || chat.kind === 'system') return content
        const text = String(info?.queryText || '')
        if (!extractVideoRef(text)) return content
        const got = await autoReadText(text)
        if (!got) {
          log.debug?.('bili-read: 自动读超时，这一轮先不附；后台继续读完会进缓存')
          return content
        }
        const block = [
          '【B 站视频内容（bili-read 模块自动读取，供你理解用户发来的视频；不是用户说的话）】',
          got,
          '【/B 站视频内容结束】字幕由 B 站 / UP 主提供，可能有识别误差。',
        ].join('\n')
        return [...(Array.isArray(content) ? content : []), { type: 'text', text: block }]
      } catch (error) {
        log.warn?.('bili-read: 自动读取出错，这一轮原样放行：' + errorText(error))
        return content
      }
    })

    // 她自己决定什么时候用；给定视频号 / 链接就能读。
    api.tool(({ chat } = {}) => {
      if (!chat || chat.kind === 'system') return []
      return api.defineTool({
        name: 'bili_read',
        description:
          '读取一个 B 站视频的标题、简介和字幕（免登录、不下载视频、不读评论）。别人发来 BV 号、av 号或 B 站链接让你看，或问某个视频讲了什么时用；如果这一轮内容里已经自动附了「B 站视频内容」，直接用那段，不用重复读。',
        properties: {
          video: { type: 'string', description: 'B 站视频的 BV 号、av 号或链接（支持 b23.tv / bili2233.cn 短链）' },
          part: { type: 'integer', description: '分 P 序号，从 1 开始；不填就用链接里的 ?p=，没有就是第 1 P' },
          lang: {
            type: 'string',
            description: '字幕语言偏好：zh（中文优先，默认）、en（英文优先）、auto（按可用字幕挑）；也可以填 ja 这类语言代码。不是所有视频都有字幕',
          },
          offset: { type: 'integer', description: '字幕从第几个字开始读，默认 0；字幕太长时用上一次返回的 offset 续读' },
          limit: { type: 'integer', description: '这次最多返回多少字字幕；不填用模块设置里的 maxChars' },
        },
        required: ['video'],
        execute: async ({ video, part, lang, offset, limit } = {}) => {
          try {
            const { result, message } = await readVideo(video, { part, lang, offset, limit })
            return {
              ok: true,
              message,
              bvid: result.video.bvid,
              title: result.video.title,
              page: result.page.index,
              subtitleLang: result.subtitle.track?.lan || null,
            }
          } catch (error) {
            return { ok: false, message: `读不了这个 B 站视频：${errorText(error)}` }
          }
        },
      })
    })

    // 主人命令：方便在 QQ 里直接试 / 查看读到的内容。
    api.command({
      name: 'bili-read',
      aliases: ['读视频', '读b站'],
      desc: '读一个 B 站视频的标题、简介和字幕：/bili-read BV号或链接 [分P]',
      run: async (arg) => {
        const text = String(arg || '').trim()
        if (!text) return '用法：/bili-read BV号或B站链接 [分P]\n例：/bili-read BV1Gf4y1y7wc 2'
        if (!extractVideoRef(text)) return '没认出 B 站视频：请发 BV 号、av 号或 B 站链接。'
        let part
        const tail = text.match(/(?:^|\s)(\d{1,5})\s*$/)
        if (tail && !/[?&]p=\d+/i.test(text)) part = Number(tail[1])
        try {
          const { message } = await readVideo(text, { part })
          return message
        } catch (error) {
          return `读不了这个 B 站视频：${errorText(error)}`
        }
      },
    })

    api.rule(() => [
      '- 你能读 B 站视频：别人发来 BV 号、av 号或 B 站链接让你看、问视频内容时，用 bili_read 读标题、简介和字幕（不用登录）。',
      '- 如果这一轮内容里已经自动附了「B 站视频内容」，直接用那段，别重复调用 bili_read。',
      '- bili_read 读不到字幕或读失败时，如实说读不到、别编视频里的内容；能读到简介就按简介说。',
    ])

    return { read: readVideo }
  },
}
