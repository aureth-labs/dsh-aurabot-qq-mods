// 识图接力：配好就认，没配好就说没配好。
import { configOf, look, readiness, recentLooks } from './lib/look.mjs'

export default {
  id: 'vision-relay',
  name: '识图接力',
  version: '1.0.0',
  api: 1,
  description: '把图交给配好的视觉模型认一遍，认出来的才说；没配好或认不出就直说',
  tab: 'chat',
  defaults: {
    on: true,
    baseUrl: '',
    apiKey: '',
    model: '',
    maxTokens: 600,
    timeoutMs: 45000,
    cache: true,
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具和命令都不干活' },
    {
      key: 'baseUrl',
      label: '服务地址',
      type: 'text',
      placeholder: 'https://api.xxx.com 或 https://api.xxx.com/v1',
      hint: 'OpenAI 那种 /v1/chat/completions 的口子，末尾带不带 /v1 都行，会自动补',
    },
    { key: 'apiKey', label: 'key', type: 'text', placeholder: 'sk-…', hint: '只存在本机设置里，不外传' },
    { key: 'model', label: '模型名', type: 'text', placeholder: '比如某个能看图的模型', hint: '服务方给的名字，照抄' },
    { key: 'maxTokens', label: '最多回多少字', type: 'number', min: 100, max: 2000, step: 50, hint: '默认 600' },
    { key: 'timeoutMs', label: '等多久算超时', type: 'number', min: 5000, max: 120000, step: 1000, hint: '毫秒，默认 45000' },
    { key: 'cache', label: '同一张图不重复问', type: 'switch', hint: '问过一遍的图和问题会记下来，第二回直接给旧的，省钱' },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false

    async function run(source, question) {
      if (!enabled()) return { ok: false, why: '识图接力关着呢' }
      const settings = readSettings()
      return await look(api, source, { question, settings, useCache: settings.cache !== false })
    }

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'vision_read',
        description: '认一张图：传本机路径或 http 地址，加上想问什么。配好视觉模型才认，认不出就说认不出，不猜长相、表情、身份。有人发图问「这是什么」时用。',
        properties: {
          source: { type: 'string', description: '图片的本机路径或 http(s) 地址' },
          question: { type: 'string', description: '想问什么，比如「图里写的是什么字」「这是什么东西」' },
        },
        required: ['source'],
        execute: async ({ source, question }) => await run(source, question),
      })
    })

    api.command({
      name: 'vision',
      aliases: ['识图'],
      desc: '认图。用法：vision <路径或网址> [想问的话] / vision status / vision recent',
      run: async (arg) => {
        const body = String(arg ?? '').trim()
        if (!body || body === 'status') {
          const state = readiness(configOf(readSettings()))
          return state.ready
            ? '配好了，能认图'
            : `还没配好：缺 ${state.missing.join('、')}。配好之前我不硬猜。`
        }
        if (body === 'recent') {
          const items = recentLooks(api, 5)
          if (items.length === 0) return '还没认过图'
          return items.map((item) => `${String(item.at).slice(0, 16).replace('T', ' ')}｜${String(item.text).slice(0, 40)}`).join('\n')
        }
        const [source, ...rest] = body.split(/\s+/)
        const result = await run(source, rest.join(' '))
        return result.ok ? result.text : result.why
      },
    })

    return {
      readiness: () => readiness(configOf(readSettings())),
      read: async (source, question) => await run(source, question),
      recent: () => recentLooks(api, 5),
    }
  },
}
