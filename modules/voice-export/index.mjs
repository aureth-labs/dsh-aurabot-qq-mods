// 长声音导出：把一段长文字切成句子，一句一句念出来，拼成一条纯净人声 MP3，
// 再当成文件发出去。聊天里的语音条太短，这个专门对付「给我来十分钟」这种要求。
import { exportVoice } from './lib/export.mjs'
import { clampMinutes, formatDuration } from './lib/segment.mjs'
import { describeMissing, ttsReady } from './lib/tts.mjs'

export default {
  id: 'voice-export',
  name: '长声音导出',
  version: '1.0.0',
  api: 1,
  description: '把长文本切段合成，拼成一条纯净人声 MP3，当文件发出去',
  tab: 'voice',
  defaults: {
    on: true,
    defaultMinutes: 10,
    maxMinutes: 30,
    charsPerSegment: 90,
    charsPerSecond: 4.2,
    maxSegments: 400,
    tries: 3,
    timeoutMs: 90000,
    apiBase: 'https://api.breeze.blue',
    apiKey: '',
    voiceId: '',
    model: 'breeze-tts-2',
    language: 'zh',
    instructions: '',
    outputFormat: 'mp3_24000_128',
    apiUrl: '',
    apiKeyHeader: 'authorization',
    sendFile: true,
    script: '',
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具不会出现在她的工具表里' },
    { key: 'defaultMinutes', label: '默认时长（分钟）', type: 'number', min: 1, max: 30, step: 1 },
    { key: 'maxMinutes', label: '最长时长（分钟）', type: 'number', min: 1, max: 60, step: 1, hint: '防止手滑要三个小时' },
    { key: 'charsPerSegment', label: '每段多少字', type: 'number', min: 20, max: 300, step: 10 },
    { key: 'charsPerSecond', label: '每秒约几个字', type: 'number', min: 1, max: 10, step: 0.1, hint: '只用来估时长，凑够分钟数' },
    { key: 'tries', label: '每段最多试几次', type: 'number', min: 1, max: 6, step: 1 },
    { key: 'apiBase', label: 'Breeze 地址', type: 'text', placeholder: 'https://api.breeze.blue' },
    { key: 'apiKey', label: 'API Key', type: 'password' },
    { key: 'voiceId', label: '音色 ID', type: 'text', placeholder: 'voc_xxx' },
    { key: 'model', label: '模型', type: 'text', placeholder: 'breeze-tts-2' },
    { key: 'language', label: '语言', type: 'text', placeholder: 'zh' },
    { key: 'instructions', label: '语气提示', type: 'textarea', hint: '比如「温柔、慢一点」' },
    { key: 'outputFormat', label: '输出格式', type: 'text', placeholder: 'mp3_24000_128', hint: '选 mp3 才能直接拼成一条' },
    { key: 'apiUrl', label: '自定义接口', type: 'text', hint: '填了就不走 Breeze；写 {text} 会用 GET 把文字塞进网址' },
    { key: 'apiKeyHeader', label: '自定义接口的 key 放哪个头', type: 'text', placeholder: 'authorization' },
    { key: 'sendFile', label: '做完直接发文件', type: 'switch' },
    { key: 'script', label: '常用稿子', type: 'textarea', hint: '命令触发时念这段；留空就用命令里带的文字' },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false

    /** 真的做一次，然后把文件发出去 */
    async function runExport({ text, minutes, tag, chatId, name }) {
      if (!enabled()) return { ok: false, message: '长声音导出关着呢，先去面板打开' }
      const body = String(text ?? '').trim()
      if (!body) return { ok: false, message: '没给文字，我不知道念什么' }

      const settings = readSettings()
      if (!ttsReady(settings)) return { ok: false, message: describeMissing(settings) }

      const target = clampMinutes(minutes, {
        fallbackMinutes: Number(settings.defaultMinutes) || 10,
        maxMinutes: Number(settings.maxMinutes) || 30,
      })

      try {
        const result = await exportVoice(api, { text: body, minutes: target / 60, tag: tag || (name || '') })
        let sent = false
        if (settings.sendFile !== false && chatId) {
          try {
            await api.sendFile(chatId, result.file, result.name)
            sent = true
          } catch (error) {
            api.log.warn(`[voice-export] 文件没发出去：${error.message}`)
          }
        }
        const notes = [
          `做好了：${formatDuration(result.seconds)}，${result.format.toUpperCase()}，${result.segments} 段拼的`,
          sent ? '已经当文件发过去了' : '文件在数据目录里，没能发出去',
        ]
        if (result.repeated) notes.push('文字不够长，后面是重复念的')
        if (result.format !== 'mp3') notes.push('这次接口回的是 WAV，不是 MP3')
        return { ok: true, message: notes.join('；') }
      } catch (error) {
        api.log.error(`[voice-export] 失败：${error.message}`)
        return { ok: false, message: '没做成：' + error.message }
      }
    }

    api.tool(({ chat, level }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'export_voice_mp3',
        description: '把一段较长的文字念成一条纯净人声音频（MP3），当文件发给对方。别人要「十几分钟的长音频」「整段念给我听」时用。',
        properties: {
          text: { type: 'string', description: '要念的完整文字' },
          minutes: { type: 'number', description: '希望多长，单位分钟，不填就用默认值' },
        },
        required: ['text'],
        execute: async ({ text, minutes }) => {
          if (level === 'full' || chat.kind === 'private') {
            return await runExport({ text, minutes, chatId: chat.chatId })
          }
          // 群里别人也能要，但不替他们念一大段私人稿子：只走简短模式
          return await runExport({ text, minutes: Math.min(Number(minutes) || 2, 3), chatId: chat.chatId })
        },
      })
    })

    api.command({
      name: 'voicempexport',
      aliases: ['长声音'],
      desc: '把「常用稿子」念成一条长音频发过来，后面可跟分钟数',
      run: async (arg, msg) => {
        const settings = readSettings()
        const script = String(settings.script ?? '').trim()
        const minutes = Number(String(arg ?? '').trim()) || undefined
        if (!script) return '还没填常用稿子：面板「语音」页最下面填一段，或者让我直接念聊天里的文字'
        const chatId = msg?.chatId || (msg?.userId ? `private:${msg.userId}` : '')
        const result = await runExport({ text: script, minutes, tag: 'cmd', chatId })
        return result.message
      },
    })

    api.rule((kind) => {
      if (kind === 'system') return ''
      return '你有 export_voice_mp3 这个工具：对方要十几分钟的长音频、要把一整段文字念成一条语音文件时，用它，别一句一句发语音条。念之前把文字整理成能顺口念的样子。'
    })

    return {
      /** 别的模块也能直接用：api.use('voice-export').export({ text, minutes }) */
      export: async (options = {}) => exportVoice(api, options),
      ready: () => ttsReady(readSettings()),
    }
  },
}
