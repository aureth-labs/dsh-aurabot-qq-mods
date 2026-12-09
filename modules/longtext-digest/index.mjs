// 长文提炼：先切、再挑、够格才记。
import { digest, keep, recent } from './lib/flow.mjs'

export default {
  id: 'longtext-digest',
  name: '长文提炼',
  version: '1.0.0',
  api: 1,
  description: '一段长文字先切段打分挑重点，再判断哪些值得学，够格的补成四样才入库',
  tab: 'memory',
  defaults: {
    on: true,
    aboutName: '爸爸',
    passLimit: 5,
    pointLimit: 6,
    autoHint: true,
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具和命令都不干活' },
    { key: 'aboutName', label: '这条关于谁', type: 'text', placeholder: '爸爸', hint: '入库时写在「人物」那一栏' },
    { key: 'passLimit', label: '先看几段', type: 'number', min: 1, max: 12, step: 1, hint: '打分最高的一段先摆前面，默认 5 段' },
    { key: 'pointLimit', label: '最多挑几句', type: 'number', min: 1, max: 20, step: 1, hint: '默认 6 句，挑太多等于没挑' },
    {
      key: 'autoHint',
      label: '长文进来先提醒自己切段',
      type: 'switch',
      hint: '开着会加一句规则：超过几段的字，先切再挑，别通篇复述',
    },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false

    async function run(action, payload = {}) {
      if (!enabled()) return { ok: false, message: '长文提炼关着呢' }
      const settings = readSettings()
      const text = String(payload.text ?? '').trim()
      const aboutName = String(payload.about ?? '').trim() || String(settings.aboutName ?? '爸爸')
      const passLimit = Number(settings.passLimit) || 5
      const pointLimit = Number(settings.pointLimit) || 6

      if (action === 'digest') return digest(text, { limit: passLimit, points: pointLimit })
      if (action === 'keep') return await keep(api, text, { aboutName, limit: pointLimit, dryRun: true })
      if (action === 'save') return await keep(api, text, { aboutName, limit: pointLimit, dryRun: false })
      if (action === 'recent') return recent(api, pointLimit)
      return { ok: false, message: '只认 digest / keep / save / recent' }
    }

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'longtext_digest',
        description: '看长文字并挑重点：digest 只挑不记（给最像重点的段和能拿走的具体句子）、keep 出可入库的草稿、save 真写进记忆、recent 看最近提炼过什么。有人说「你好好看看这段」「哪些值得学」「记下你需要的」时用。',
        properties: {
          action: { type: 'string', enum: ['digest', 'keep', 'save', 'recent'], description: '要做什么' },
          text: { type: 'string', description: '要看的那段长文字' },
          about: { type: 'string', description: '这条关于谁，默认按设置里的' },
        },
        required: ['action'],
        execute: async ({ action, text, about }) => await run(action, { text, about }),
      })
    })

    api.command({
      name: 'digest',
      aliases: ['长文提炼'],
      desc: '看长文挑重点。用法：digest 正文 / digest keep 正文 / digest save 正文 / digest recent',
      run: async (arg) => {
        const body = String(arg ?? '').trim()
        const [head = '', ...rest] = body.split(/\s+/)
        const action = ['keep', 'save', 'recent'].includes(head) ? head : 'digest'
        const text = action === 'digest' ? body : rest.join(' ')
        const result = await run(action, { text })
        return result.message
      },
    })

    if (readSettings().autoHint !== false) {
      api.rule((kind) => {
        if (kind === 'system') return ''
        return '来了一段长文字，别急着通篇复述。先把它切成几块，挑出真带态度的几段，再看哪几句能变成下次能照做的一步。挑不出能拿走的东西，就直说这段看完就过。'
      })
    }

    return {
      digest: (text) => digest(text, { limit: 5, points: 6 }),
      keep: async (text, about) => await keep(api, text, { aboutName: about || '爸爸', limit: 6, dryRun: true }),
      save: async (text, about) => await keep(api, text, { aboutName: about || '爸爸', limit: 6, dryRun: false }),
      recent: () => recent(api, 5),
    }
  },
}
