// 能力缺口自检：被问「你缺什么」的时候，别再含糊。
import { answer, describeTable, moduleList, scan } from './lib/scan.mjs'

export default {
  id: 'ability-gap',
  name: '能力缺口自检',
  version: '1.0.0',
  api: 1,
  description: '照能力表对着已装模块查一遍，答得出缺哪格、凭什么、先补哪条',
  tab: 'system',
  defaults: {
    on: true,
    maxTalk: 3,
    autoHint: true,
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具和命令都不干活' },
    { key: 'maxTalk', label: '一次说几格', type: 'number', min: 1, max: 8, step: 1, hint: '一次说太多等于没说，默认 3 格' },
    {
      key: 'autoHint',
      label: '被问缺什么先查表',
      type: 'switch',
      hint: '开着会加一句规则：先说缺哪一格，再说凭什么算缺，别泛泛说「我还不够」',
    },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false

    function run(action) {
      if (!enabled()) return { ok: false, message: '能力缺口自检关着呢' }
      const maxTalk = Number(readSettings().maxTalk) || 3
      if (action === 'table') return describeTable(api)
      if (action === 'gap') return answer(api, { maxTalk })
      if (action === 'list') return moduleList(api)
      return { ok: false, message: '只认 gap / table / list' }
    }

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'ability_gap',
        description: '查自己缺什么：gap 直接给「缺哪几格、会显出什么症状、先补哪条」，table 给八格总表，list 只列已装模块。被问「你觉得自己缺什么」或要给具体答案时用。',
        properties: {
          action: { type: 'string', enum: ['gap', 'table', 'list'], description: '要做什么' },
        },
        required: ['action'],
        execute: async ({ action }) => run(action),
      })
    })

    api.command({
      name: 'abilitygap',
      aliases: ['能力自检'],
      desc: '查能力缺口。用法：abilitygap / abilitygap table / abilitygap list',
      run: async (arg) => {
        const action = String(arg ?? '').trim() === 'table' ? 'table' : String(arg ?? '').trim() === 'list' ? 'list' : 'gap'
        const result = run(action)
        return result.message
      },
    })

    if (readSettings().autoHint !== false) {
      api.rule((kind) => {
        if (kind === 'system') return ''
        return '被问到「你缺什么」的时候，别泛泛说「我还不够」。先在心里查一遍：八格里哪一格是空的、空着会显出什么症状、先补哪一条。说得出这三样，才算真答了。'
      })
    }

    return {
      gap: () => answer(api, { maxTalk: Number(readSettings().maxTalk) || 3 }),
      table: () => describeTable(api),
      scan: () => scan(api),
    }
  },
}
