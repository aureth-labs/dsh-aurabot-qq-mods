import { extractVideoRefs, readBiliVideo, refKey } from './lib/bilibili.mjs'
import { formatVideo } from './lib/format.mjs'
import { SETTINGS_DEFAULTS, errorMessage, normalizeSettings } from './lib/settings.mjs'

const MAX_AUTO_LINKS = 2

function isSystemChat(chat) {
  return chat?.kind === 'system'
}

export default {
  id: 'bili-link',
  name: 'B站视频链接解析',
  version: '1.0.0',
  api: 1,
  description: '解析 B站视频链接，读取标题、简介和字幕，让聊天能理解视频内容。',
  defaults: { ...SETTINGS_DEFAULTS },
  tab: 'bili',
  settings: [
    {
      key: 'autoRead',
      label: '自动交给模型',
      type: 'switch',
      hint: '消息里出现 B站视频链接时，自动读取标题、简介和字幕并放进本轮上下文（最多 2 个链接）。默认开启。',
    },
    {
      key: 'maxChars',
      label: '字幕最多字符数',
      type: 'number',
      min: 500,
      max: 12000,
      step: 500,
      hint: '超过会截断，默认 4000。',
    },
    {
      key: 'timeoutMs',
      label: '超时（毫秒）',
      type: 'number',
      min: 2000,
      max: 30000,
      step: 1000,
      hint: '读取一次视频的总超时，默认 10000。',
    },
    {
      key: 'cookie',
      label: 'B站 Cookie（可选）',
      type: 'password',
      hint: '只用于向 api.bilibili.com 读取字幕；建议只填 SESSDATA=...，也可以填完整 Cookie。默认留空。',
    },
  ],
  setup(api) {
    const config = () => normalizeSettings(api.settings())

    api.tool(({ chat } = {}) => {
      if (isSystemChat(chat)) return []
      return api.defineTool({
        name: 'bili_video_read',
        description: '读取 B站视频的标题、UP主、简介、数据和字幕。用户发来 B站视频链接、BV 号，或问某个视频讲了什么时使用。',
        properties: {
          url: {
            type: 'string',
            description: 'B站视频链接（bilibili.com/video/...、b23.tv/...）或 BV 号',
          },
        },
        required: ['url'],
        execute: async (args = {}) => {
          try {
            const result = await readBiliVideo(args?.url, config())
            return { ok: true, message: formatVideo(result, { maxChars: config().maxChars }) }
          } catch (error) {
            return { ok: false, message: `读取 B站视频失败：${errorMessage(error)}` }
          }
        },
      })
    })

    api.rule(() => {
      if (config().autoRead) {
        return '看到 B站视频链接（bilibili.com/video、b23.tv）或 BV/av 号时，先查看本轮消息中是否已有【B站视频资料】；有就直接使用，需要补读时用 bili_video_read。没有读到的视频内容不要编造。'
      }
      return '看到 B站视频链接（bilibili.com/video、b23.tv）或 BV/av 号，或有人问某个 B站视频讲了什么时，用 bili_video_read 读取标题、简介和字幕后再回答。没有读到的内容不要编造。'
    })

    api.on('prompt', async (content, info = {}) => {
      const current = config()
      if (!current.autoRead || !Array.isArray(content) || isSystemChat(info.chat)) return
      const refs = extractVideoRefs(typeof info.queryText === 'string' ? info.queryText : '', { limit: MAX_AUTO_LINKS })
      if (!refs.length) return

      const seen = new Set()
      const extras = []
      for (const ref of refs) {
        const key = refKey(ref)
        if (seen.has(key)) continue
        seen.add(key)
        try {
          const result = await readBiliVideo(ref, current)
          extras.push({
            type: 'text',
            text: `【B站视频资料】\n${formatVideo(result, { maxChars: current.maxChars })}`,
          })
        } catch (error) {
          extras.push({ type: 'text', text: `【B站视频资料】读取失败：${errorMessage(error)}` })
        }
      }
      if (!extras.length) return
      return [...content, ...extras]
    })
  },
}
