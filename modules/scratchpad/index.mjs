/** @type {import('../aurabot').AurabotModule} */
// 「草稿纸」—— 让她在正式回话前先把自己的想法写在纸上，写到"定稿"为止。
// 来源：《如何让你的AI变成人》第九期「多轮思考」：草稿不进上下文，只有最终那句才算数。
// 设计：草稿只落在本地文件，工具返回极短的回执，所以几乎不占上下文预算。
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const MAX_CHARS = 6000

const store = { file: '', notes: [], final: '', loaded: false }

async function load() {
  if (store.loaded) return store
  try {
    const data = JSON.parse(await readFile(store.file, 'utf8'))
    store.notes = Array.isArray(data.notes) ? data.notes : []
    store.final = String(data.final || '')
  } catch {
    store.notes = []
    store.final = ''
  }
  store.loaded = true
  return store
}

async function save() {
  try {
    await mkdir(dirname(store.file), { recursive: true })
    await writeFile(store.file, JSON.stringify({ notes: store.notes, final: store.final }, null, 2), 'utf8')
  } catch {}
}

async function clear() {
  store.notes = []
  store.final = ''
  await save()
}

export default {
  id: 'scratchpad',
  name: '草稿纸',
  version: '1.0.0',
  api: 1,
  description: '正式回话前先把想法写在草稿纸上，草稿不进上下文',

  defaults: {
    enabled: true,
    autoHint: true,
    maxNotes: 12,
    deepThinkEnabled: true,
  },
  settings: [
    { key: 'enabled', label: '启用草稿纸', type: 'switch' },
    { key: 'autoHint', label: '每轮提醒她可以打草稿', type: 'switch', hint: '关掉更省 token，但她也想不起来用' },
    { key: 'maxNotes', label: '一页最多几条', type: 'number', hint: '默认 12 条，满了提示她先定稿' },
    { key: 'deepThinkEnabled', label: '允许 /深思 让她专门想一次', type: 'switch' },
  ],

  setup(api) {
    store.file = join(api.dataDir(), 'pad.json')
    const s = () => api.settings()

    async function write(text) {
      await load()
      const t = String(text || '').trim()
      if (!t) return { ok: false, message: '写下要记的要点' }
      const max = Math.max(1, Number(s().maxNotes) || 12)
      if (store.notes.length >= max) {
        return { ok: false, message: `这页已经写了 ${store.notes.length} 条，先整理成定稿（pad_final）再写` }
      }
      const total = store.notes.reduce((n, x) => n + x.text.length, 0)
      if (total + t.length > MAX_CHARS) return { ok: false, message: '草稿太长了，收一收再写' }
      store.notes.push({ text: t.slice(0, 500), at: Date.now() })
      await save()
      return { ok: true, message: `记下第 ${store.notes.length} 笔（草稿不进上下文，随便写）` }
    }

    api.tool(({ level, chat }) => {
      if (level !== 'full' || chat.kind !== 'private') return []
      return [
        api.defineTool({
          name: 'pad_write',
          description: '在草稿纸上记一条想法/要点。遇到需要想清楚的事（怎么做、怎么回、要不要提）先写几笔，再定稿。',
          properties: { text: { type: 'string', description: '一条想法，短句即可' } },
          required: ['text'],
          execute: async ({ text }) => await write(text),
        }),
        api.defineTool({
          name: 'pad_read',
          description: '看自己草稿纸上写到现在的内容。',
          properties: {},
          execute: async () => {
            await load()
            if (!store.notes.length && !store.final) return { ok: true, message: '草稿纸是空的' }
            const lines = store.notes.map((x, i) => `${i + 1}. ${x.text}`)
            return { ok: true, message: (lines.join('\n') || '（还没写）') + (store.final ? `\n\n定稿：${store.final}` : '') }
          },
        }),
        api.defineTool({
          name: 'pad_final',
          description: '想好了，把最终要说的话写在这。写完就用这句回复；草稿纸会清空。',
          properties: { text: { type: 'string', description: '最终决定/最终要说的话' } },
          required: ['text'],
          execute: async ({ text }) => {
            await load()
            const t = String(text || '').trim()
            if (!t) return { ok: false, message: '定稿不能为空' }
            store.final = t.slice(0, 800)
            const n = store.notes.length
            await clear()
            return { ok: true, message: `定稿了（用了 ${n} 笔草稿）：${t.slice(0, 300)}` }
          },
        }),
        api.defineTool({
          name: 'pad_clear',
          description: '把草稿纸清空（不想写了、想重新来）。',
          properties: {},
          execute: async () => {
            await clear()
            return { ok: true, message: '草稿纸清空了' }
          },
        }),
      ]
    })

    api.context((ctx = {}) => {
      const chat = ctx.chat
      if (!chat || chat.kind !== 'private') return ''
      if (!s().enabled || !s().autoHint) return ''
      const hasPad = store.notes.length > 0
      return hasPad
        ? '（你草稿纸上还有没定稿的内容：pad_read 看一眼、pad_final 定稿）'
        : '需要想清楚再回答的时候，可以先在草稿纸上写几笔（pad_write），想好了 pad_final 定稿。日常闲聊不用。'
    })

    // /深思 话题 —— 专门让她走一遍草稿纸流程
    api.command({
      name: '深思',
      aliases: ['padthink'],
      desc: '让她专门想一次：/深思 要不要给他买那个',
      run: async (arg, msg) => {
        if (!s().deepThinkEnabled) return '深思功能关掉了'
        const topic = String(arg || '').trim()
        if (!topic) return '用法：/深思 一个问题'
        const chatId = msg?.chatId || msg?.chat?.chatId || ''
        await clear()
        try {
          const out = await api.core.hub.runSystemTurn(
            'scratchpad-think',
            '草稿纸 · 深思',
            [
              `主人让你仔细想一下这件事：${topic}`,
              '流程：先用 pad_write 写几笔（可以写多条），想清楚了用 pad_final 定稿，然后用定稿的内容直接回答主人。',
              '不要解释你在用草稿纸，直接给结论和理由。',
            ].join('\n'),
            { timeoutMs: 120000, key: 'think' },
          )
          const text = String(out || '').trim()
          if (chatId) {
            try { await api.sendText(chatId, text) } catch {}
          }
          return text ? '' : '想完了，但没想出东西'
        } catch (error) {
          return `这会儿没法深思：${String(error?.message || error).slice(0, 80)}`
        }
      },
    })

    api.route('/state', async () => {
      await load()
      return { ok: true, notes: store.notes, final: store.final }
    })

    api.later(900, () => load().catch(() => {}))
    api.log.info('草稿纸：已挂上')
  },
}
