// 语音发送前自检：把刚录好的那条先转成字，跟本来要说的话比一比。
// 差得太多就不发，省得发出去一条自己都没听过的语音。
import { describeMissing, templateReady } from './lib/asr.mjs'
import { runPrecheck } from './lib/precheck.mjs'

export default {
  id: 'voice-precheck',
  name: '语音发送前自检',
  version: '1.0.0',
  api: 1,
  description: '语音发出去之前先转写核对，跟原话差太多就拦下来',
  tab: 'voice',
  defaults: {
    on: true,
    command: '',
    language: 'zh',
    model: '',
    timeoutMs: 120000,
    minScore: 0.6,
    minChars: 2,
    maxChars: 400,
    expected: '',
    blockOnFail: true,
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具不会出现在她的工具表里' },
    {
      key: 'command',
      label: '转写命令',
      type: 'text',
      placeholder: 'whisper "{audio}" --language zh --model small --output txt --output_dir "{out}"',
      hint: '必须含 {audio}；可选 {out} 输出文本路径、{lang}、{model}。字打在标准输出上也认',
    },
    { key: 'language', label: '语言', type: 'text', placeholder: 'zh' },
    { key: 'model', label: '模型名', type: 'text', placeholder: 'small', hint: '填了会替换命令里的 {model}' },
    { key: 'timeoutMs', label: '多久算超时（毫秒）', type: 'number', min: 5000, max: 600000, step: 5000 },
    { key: 'minScore', label: '最低相似度', type: 'number', min: 0, max: 1, step: 0.05, hint: '低于这个数就判不过，0.6 起步比较稳' },
    { key: 'minChars', label: '至少几个字', type: 'number', min: 1, max: 50, step: 1 },
    { key: 'maxChars', label: '最多核对多少字', type: 'number', min: 50, max: 2000, step: 50, hint: '长稿子只取前一段' },
    { key: 'expected', label: '常用原话', type: 'textarea', hint: '命令触发时跟这段比；留空就只核有没有开口' },
    { key: 'blockOnFail', label: '判不过就拦下', type: 'switch', hint: '关掉只提醒，不拦' },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false

    async function precheck({ audio, expected }) {
      const settings = readSettings()
      const result = await runPrecheck(api, {
        audio,
        expected: expected ?? (settings.expected || ''),
      })
      if (settings.blockOnFail === false && result.verdict === 'fail') {
        return { ...result, blocked: false, message: '（没拦，还是发了）' + result.message }
      }
      return { ...result, blocked: result.verdict === 'fail' }
    }

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'precheck_voice_send',
        description: '发语音之前自检：把音频转写成文字，跟本来要说的话对比，看有没有发错、答非所问。准备发一条语音、尤其内容重要时先调它。',
        properties: {
          audio: { type: 'string', description: '刚录好的音频文件路径' },
          expected: { type: 'string', description: '本来打算说的那句话，不填就用面板里的常用原话' },
        },
        required: ['audio'],
        execute: async ({ audio, expected }) => {
          if (!enabled()) return { ok: false, message: '语音自检关着呢' }
          return await precheck({ audio, expected })
        },
      })
    })

    api.command({
      name: 'voicecheck',
      aliases: ['语音自检'],
      desc: '拿「常用原话」核对一条音频，后面跟音频文件路径',
      run: async (arg) => {
        const audio = String(arg ?? '').trim()
        if (!audio) return '给我音频文件路径，我才能听'
        const result = await precheck({ audio })
        return result.message
      },
    })

    api.rule((kind) => {
      if (kind === 'system') return ''
      return '你有 precheck_voice_send 这个工具：发语音之前先自己听一遍，把音频路径和原本要说的话交给它，判不过就别发，重说一遍。'
    })

    return {
      /** 别的模块也能直接用：api.use('voice-precheck').precheck({ audio, expected }) */
      precheck: async (options = {}) => runPrecheck(api, options),
      ready: () => templateReady(readSettings().command),
      why: () => describeMissing(readSettings()),
    }
  },
}
