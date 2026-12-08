// 记忆去照搬：先照一照，再一条条改成自己的话。
// 只碰文字，不碰人名、时间、来源；改之前先留底，改坏了能翻回去看。
import { inspect, recent, sweep } from './lib/sweep.mjs'

export default {
  id: 'memory-rewrite',
  name: '记忆去照搬',
  version: '1.0.0',
  api: 1,
  description: '把照搬原文的记忆改写成带自己感受和组织的话，改前留底',
  tab: 'memory',
  defaults: {
    on: true,
    query: '',
    batchLimit: 5,
    autoHint: true,
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具和命令都不干活' },
    { key: 'query', label: '默认翻哪一类', type: 'text', placeholder: '留空就是全部', hint: '体检时先按这个词筛记忆' },
    { key: 'batchLimit', label: '一次改几条', type: 'number', min: 1, max: 20, step: 1, hint: '一次改太多容易写飘，默认 5 条' },
    {
      key: 'autoHint',
      label: '写入前提醒自己照一眼',
      type: 'switch',
      hint: '开着会给她加一句规则：记东西之前先想「这句是我说的还是搬的」',
    },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false

    async function run(action, arg) {
      if (!enabled()) return { ok: false, message: '记忆去照搬关着呢' }
      const settings = readSettings()
      const query = String(arg ?? '').trim() || String(settings.query ?? '')
      const limit = Number(settings.batchLimit) || 5

      if (action === 'audit') return await sweep(api, { query, limit, dryRun: true })
      if (action === 'fix') return await sweep(api, { query, limit, dryRun: false })
      if (action === 'check') {
        const text = String(arg ?? '').trim()
        if (!text) return { ok: false, message: '给我一句话我才好照' }
        const result = inspect(text)
        return { ok: true, ...result, message: result.message }
      }
      if (action === 'recent') return recent(api, limit)
      return { ok: false, message: '只认 audit / fix / check / recent 这四个动作' }
    }

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'memory_rewrite',
        description: '检查并改掉照搬原文的记忆：audit 只看不该、fix 真改（改前留底）、check 照一条文字像不像照搬、recent 看最近改过什么。要整理记忆、觉得自己记的都像资料时用。',
        properties: {
          action: { type: 'string', enum: ['audit', 'fix', 'check', 'recent'], description: '要做什么' },
          text: { type: 'string', description: 'check 时给我要照的那句话；其他动作可以填关键词，只翻这一类' },
        },
        required: ['action'],
        execute: async ({ action, text }) => await run(action, text),
      })
    })

    api.command({
      name: 'memorylean',
      aliases: ['记忆去照搬'],
      desc: '整理照搬的记忆。用法：memorylean audit / fix / check 一句话 / recent',
      run: async (arg) => {
        const body = String(arg ?? '').trim()
        const [action = 'audit', ...rest] = body.split(/\s+/)
        const result = await run(action, rest.join(' '))
        return result.message
      },
    })

    if (readSettings().autoHint !== false) {
      api.rule((kind) => {
        if (kind === 'system') return ''
        return '记东西的时候先照一眼：只写「爸爸出差了」那种是资料，不是回忆。要写就写当时心里什么滋味、这跟我有什么关系。拿不准就先把它当一句话念出来，听得出是我说的才算我的。'
      })
    }

    return {
      /** 别的模块也能用：api.use('memory-rewrite').audit() */
      audit: async () => sweep(api, { query: readSettings().query || '', limit: 10, dryRun: true }),
      fix: async (n) => sweep(api, { query: '', limit: Number(n) || 5, dryRun: false }),
      inspect: (text) => inspect(text),
      recent: (n) => recent(api, Number(n) || 5),
    }
  },
}
