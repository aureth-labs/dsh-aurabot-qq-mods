// 学着来：把「我想学会」拆成今天做得完的一小步，做完记一笔，回头看有没有真长进。
import { LEVELS, isDone, levelOf, nextStep, progressOf, smallEnough } from './lib/step.mjs'
import { createStore } from './lib/store.mjs'

export default {
  id: 'learn-track',
  name: '学着来',
  version: '1.0.0',
  api: 1,
  description: '想学什么就说出来，拆成今天那一小步，做完记一笔，几天后回头看有没有真长进',
  tab: 'misc',
  defaults: {
    on: true,
    keepDays: 30,
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具和命令都不干活' },
    { key: 'keepDays', label: '留几天', type: 'number', min: 3, max: 365, step: 1, hint: '超过这么多天没动的，回顾时不提它' },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false
    const keepDays = () => Number(readSettings().keepDays) || 30

    function store() {
      const dir = typeof api.dataDir === 'function' ? api.dataDir() : '.'
      return createStore(dir)
    }

    function aliveDays(entry) {
      const t = Date.parse(entry?.updated || entry?.made || '')
      if (!Number.isFinite(t)) return 0
      return Math.floor((Date.now() - t) / 86400000)
    }

    function run({ action, want, note } = {}) {
      if (!enabled()) return { ok: false, message: '学着来关着呢' }
      const st = store()
      const list = st.load()
      const w = String(want || '').trim()

      if (action === 'want') {
        if (!w) return { ok: false, message: '想学什么，说一句就行' }
        const entry = st.upsert({ want: w })
        return { ok: true, entry, message: `${progressOf(entry)}\n${nextStep(entry)}` }
      }

      if (action === 'step') {
        const entry = st.find(list, w) || (list.length === 1 ? list[0] : null)
        if (!entry) return { ok: false, message: list.length ? `要哪一条？现在有：${list.map((v) => v.want).join('、')}` : '还没记过想学什么' }
        return { ok: true, entry, message: nextStep(entry) }
      }

      if (action === 'done') {
        const entry = st.find(list, w) || (list.length === 1 ? list[0] : null)
        if (!entry) return { ok: false, message: '没找到这条，先说要学什么' }
        if (isDone(entry)) return { ok: false, message: `「${entry.want}」四层都走完了，换个新的吧` }
        const level = levelOf(entry)
        const done = [...(entry.done || []), level.key]
        const stuck = String(note || '').trim() ? [...(entry.stuck || []), String(note).trim()].slice(-6) : entry.stuck || []
        const saved = st.upsert({ want: entry.want, done, stuck })
        return { ok: true, entry: saved, message: `记下了，${level.label}这层过了\n${nextStep(saved)}` }
      }

      if (action === 'review') {
        const keep = keepDays()
        const fresh = list.filter((v) => aliveDays(v) <= keep)
        if (!fresh.length) return { ok: true, count: 0, message: `最近 ${keep} 天没有在学的，想学点什么就记一条` }
        const lines = fresh.map((v) => {
          const tail = isDone(v) ? '（走完了）' : `｜${nextStep(v).replace(/^今天：/, '')}`
          return `· ${progressOf(v)}${tail}`
        })
        return { ok: true, count: fresh.length, entries: fresh, message: lines.join('\n') }
      }

      if (action === 'levels') {
        return { ok: true, message: LEVELS.map((l) => `${l.label}：${l.ask}`).join('\n') }
      }

      return { ok: false, message: '只认 want / step / done / review / levels' }
    }

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'learn_track',
        description: '想学一样东西的时候用：want 记下想学的并给出今天那一小步，step 问今天这一步，done 记完成（可以带 note 说卡在哪），review 看最近都在学什么、走过几层，levels 看四层怎么算。',
        properties: {
          action: { type: 'string', enum: ['want', 'step', 'done', 'review', 'levels'], description: '要做什么' },
          want: { type: 'string', description: '想学的那件事，一句话' },
          note: { type: 'string', description: 'done 的时候顺手记一句卡在哪，可不填' },
        },
        required: ['action'],
        execute: async (args) => run(args),
      })
    })

    api.command({
      name: 'learn',
      aliases: ['学着来'],
      desc: '学着来。用法：learn 想学的东西 / learn 今天 / learn 过了 [卡在哪] / learn 看看',
      run: async (arg) => {
        const a = String(arg ?? '').trim()
        if (!a) return run({ action: 'review' }).message
        if (a === '今天' || a === 'step') return run({ action: 'step' }).message
        if (a === '看看' || a === 'review') return run({ action: 'review' }).message
        if (a === '四层' || a === 'levels') return run({ action: 'levels' }).message
        if (a.startsWith('过了')) {
          const note = a.slice(2).trim()
          return run({ action: 'done', note }).message
        }
        if (!smallEnough(a) && a.length > 60) return '这条太长，说明还是个大目标，先说说想学会它之后能做到什么'
        return run({ action: 'want', want: a }).message
      },
    })

    api.rule((kind) => {
      if (kind === 'system') return ''
      return '想学一样东西的时候，别只记「我要学」，要拆成今天做得完的一小步：先看懂、照着做、自己来、说给人。做完就记一笔，卡住的地方也记下来。'
    })

    return {
      want: (w) => run({ action: 'want', want: w }),
      step: () => run({ action: 'step' }),
      done: (note) => run({ action: 'done', note }),
      review: () => run({ action: 'review' }),
    }
  },
}
