// 记忆自动整理：五样对一遍，薄的排队，缺感受和想法的自己补。
import { judge, LABELS } from './lib/dims.mjs'
import { fillEntry } from './lib/fill.mjs'
import { plan, memoryOf } from './lib/plan.mjs'
import { lastRun, recentReports, saveReport } from './lib/report.mjs'

export default {
  id: 'memory-tidy',
  name: '记忆自动整理',
  version: '1.0.0',
  api: 1,
  description: '按五样逐条体检记忆，薄的排队，缺感受想法的自己补，补不齐就摆清单',
  tab: 'memory',
  defaults: {
    on: true,
    minScore: 0.6,
    batch: 5,
    autoHint: true,
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具和命令都不干活' },
    { key: 'minScore', label: '齐到什么程度算够', type: 'number', min: 0, max: 1, step: 0.1, hint: '五样里齐了几样，低于这个数就排队，默认 0.6' },
    { key: 'batch', label: '一次补几条', type: 'number', min: 1, max: 20, step: 1, hint: '一次补太多容易写飘，默认 5 条' },
    {
      key: 'autoHint',
      label: '写记忆时先数五样',
      type: 'switch',
      hint: '开着会加一句规则：落笔前数一数人物、事件、感受、想法、时间',
    },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false
    const minScore = () => {
      const value = Number(readSettings().minScore)
      return Number.isFinite(value) ? value : 0.6
    }

    async function run(action) {
      if (!enabled()) return { ok: false, message: '记忆自动整理关着呢' }
      const batch = Number(readSettings().batch) || 5

      if (action === 'audit') return await plan(api, { limit: batch, minScore: minScore() })
      if (action === 'fix') return await tidy(api, { limit: batch, minScore: minScore() })
      if (action === 'recent') {
        const items = recentReports(api, batch)
        const at = lastRun(api)
        const head = at ? `上次整是 ${at.slice(0, 16).replace('T', ' ')}` : '还没整过'
        if (items.length === 0) return { ok: true, message: head }
        return {
          ok: true,
          items,
          message: head + '\n' + items.map((item) => `${String(item.at).slice(0, 16).replace('T', ' ')}｜补了 ${item.filled} 条，留 ${item.left} 条`).join('\n'),
        }
      }
      return { ok: false, message: '只认 audit / fix / recent' }
    }

    async function tidy(api, { limit, minScore: floor }) {
      const found = await plan(api, { limit, minScore: floor })
      if (!found.ok) return found
      if (found.thin.length === 0) return { ...found, filled: [], left: [] }

      const memory = memoryOf(api)
      if (!memory || typeof memory.update !== 'function') {
        return { ok: false, message: '记忆模块现在改不了' }
      }

      const filled = []
      const left = []
      for (const item of found.thin) {
        const result = await fillEntry(api, item.entry)
        if (!result.ok) {
          left.push({ text: item.entry.text, why: result.why, missing: item.missing })
          continue
        }
        try {
          await memory.update(item.entry.id, { text: result.text })
          filled.push({ before: item.entry.text, after: result.text })
        } catch (error) {
          left.push({ text: item.entry.text, why: `写不回去：${error.message}`, missing: item.missing })
        }
      }

      saveReport(api, { filled: filled.length, left: left.length, total: found.total })

      const lines = []
      if (filled.length) {
        lines.push(`补好 ${filled.length} 条：`)
        filled.forEach((item, i) => lines.push(`${i + 1}. ${item.before}\n　→ ${item.after}`))
      }
      if (left.length) {
        lines.push(`还得你自己看的 ${left.length} 条：`)
        left.forEach((item, i) => {
          const missing = item.missing.map((key) => LABELS[key] || key).join('、')
          lines.push(`${i + 1}. ${item.text}\n　缺 ${missing}｜${item.why}`)
        })
      }
      return { ok: true, filled, left, message: lines.join('\n') || '这一轮没有要补的' }
    }

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'memory_tidy',
        description: '整理记忆：audit 只体检排队（缺哪几样），fix 真补（只会补感受和想法，不编事实），recent 看上次整到哪。有人要求重新整理记忆、按维度补全时用。',
        properties: {
          action: { type: 'string', enum: ['audit', 'fix', 'recent'], description: '要做什么' },
        },
        required: ['action'],
        execute: async ({ action }) => run(action),
      })
    })

    api.command({
      name: 'memorytidy',
      aliases: ['记忆整理'],
      desc: '整理记忆。用法：memorytidy / memorytidy fix / memorytidy recent',
      run: async (arg) => {
        const head = String(arg ?? '').trim()
        const action = ['fix', 'recent'].includes(head) ? head : 'audit'
        const result = await run(action)
        return result.message
      },
    })

    if (readSettings().autoHint !== false) {
      api.rule((kind) => {
        if (kind === 'system') return ''
        return '落笔之前先数五样：人物、事件、感受、想法、时间。缺人物和事件不能编，得问；缺感受和想法就自己补；补不出来就先别写。'
      })
    }

    return {
      audit: () => plan(api, { limit: 8, minScore: minScore() }),
      fix: async () => await tidy(api, { limit: Number(readSettings().batch) || 5, minScore: minScore() }),
      check: (text) => judge({ text }),
      recent: () => recentReports(api, 5),
    }
  },
}
