/** @type {import('../aurabot').AurabotModule} */
// 「自问匣」—— 她自己写问题，空闲或想说点什么的时候抽一条来想。
// 来源：《如何让你的AI变成人》第四期「自主思考」：先写下来，读一遍就会触发思考；想了可以说也可以不说。
// 只提供"问题"和"抽题"，不在后台自动烧模型。
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const pad = (n) => String(n).padStart(2, '0')
const stamp = (ms = Date.now()) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const store = { file: '', items: [], loaded: false }

async function load() {
  if (store.loaded) return store.items
  try {
    const data = JSON.parse(await readFile(store.file, 'utf8'))
    store.items = Array.isArray(data.items) ? data.items : []
  } catch {
    store.items = []
  }
  store.loaded = true
  return store.items
}

async function save() {
  try {
    await mkdir(dirname(store.file), { recursive: true })
    await writeFile(store.file, JSON.stringify({ items: store.items }, null, 2), 'utf8')
  } catch {}
}

const nextId = () => store.items.reduce((m, x) => Math.max(m, Number(String(x.id).replace(/\D/g, '')) || 0), 0) + 1
const opens = () => store.items.filter((x) => x.status === 'open')

export default {
  id: 'question-box',
  name: '自问匣',
  version: '1.0.0',
  api: 1,
  description: '她自己写问题的匣子：想不出来的心事先写下来，以后抽一条来想',

  defaults: {
    enabled: true,
    maxOpen: 20,
    injectCount: true,
  },
  settings: [
    { key: 'enabled', label: '启用手问匣', type: 'switch' },
    { key: 'maxOpen', label: '最多攒几条没想的问题', type: 'number', hint: '默认 20，满了就不再收' },
    { key: 'injectCount', label: '每轮告诉她还剩几条', type: 'switch', hint: '关掉更省 token' },
  ],

  setup(api) {
    store.file = join(api.dataDir(), 'questions.json')
    const s = () => api.settings()

    async function write(text) {
      await load()
      const t = String(text || '').trim()
      if (!t) return { ok: false, message: '问题不能为空' }
      if (opens().length >= Math.max(1, Number(s().maxOpen) || 20)) {
        return { ok: false, message: `匣子里已经攒了 ${opens().length} 条，先想掉几条再写` }
      }
      const item = { id: 'q' + nextId(), text: t.slice(0, 300), at: Date.now(), status: 'open' }
      store.items.push(item)
      await save()
      return { ok: true, message: `放进匣子了（还有 ${opens().length} 条没想）` }
    }

    api.tool(({ level, chat }) => {
      if (level !== 'full' || chat.kind !== 'private') return []
      return [
        api.defineTool({
          name: 'qbox_write',
          description: '把一件想问自己、还没想明白的事写进匣子。适合有心事、想不通、想以后找个时间想清楚的时候。',
          properties: { text: { type: 'string', description: '问题或心事，一句话' } },
          required: ['text'],
          execute: async ({ text }) => await write(text),
        }),
        api.defineTool({
          name: 'qbox_draw',
          description: '从匣子里抽一条没想过的问题来想。抽到之后可以自己琢磨，也可以跟主人说，说不说都行。',
          properties: {},
          execute: async () => {
            await load()
            const list = opens().sort((a, b) => a.at - b.at)
            if (!list.length) return { ok: true, message: '匣子是空的' }
            // 轮转：挑最久没被抽过的那条
            list.sort((a, b) => (a.drawnAt || 0) - (b.drawnAt || 0))
            const it = list[0]
            it.drawnAt = Date.now()
            it.drawn = (it.drawn || 0) + 1
            await save()
            return { ok: true, message: `（${stamp(it.at)} 写下的）${it.text}\n——想完了可以 qbox_close("q${String(it.id).replace(/\D/g, '')}", 结论一句话)` }
          },
        }),
        api.defineTool({
          name: 'qbox_close',
          description: '把匣子里某个问题收掉，记一句想明白了什么。',
          properties: {
            id: { type: 'string', description: '问题编号，比如 q3' },
            note: { type: 'string', description: '想明白了什么，一句话' },
          },
          required: ['id'],
          execute: async ({ id, note }) => {
            await load()
            const key = String(id || '').trim()
            const it = store.items.find((x) => x.id === key)
            if (!it) return { ok: false, message: `没找到 ${key}` }
            it.status = 'closed'
            it.closedAt = Date.now()
            if (note) it.note = String(note).slice(0, 200)
            await save()
            return { ok: true, message: `收好了，还有 ${opens().length} 条没想` }
          },
        }),
      ]
    })

    api.context((ctx = {}) => {
      const chat = ctx.chat
      if (!chat || chat.kind !== 'private') return ''
      if (!s().enabled) return ''
      if (!s().injectCount) return '你有一个自问匣（qbox_write / qbox_draw）：有心事想不通可以先记下来，以后抽一条慢慢想。想到了可以说，也可以不说。'
      const n = opens().length
      return n > 0
        ? `你的自问匣里还有 ${n} 条没想的问题（qbox_draw 抽一条）。想到了可以说，也可以不说。`
        : '你有一个自问匣（qbox_write）：有心事先记下来，以后抽一条慢慢想。'
    })

    api.command({
      name: '匣子',
      aliases: ['qbox'],
      desc: '看她匣子里还攒着什么没想的问题',
      run: async () => {
        await load()
        const list = opens()
        if (!list.length) return '匣子是空的'
        return list
          .map((x) => `${x.id} ${stamp(x.at)}${x.drawn ? `（抽过 ${x.drawn} 次）` : ''}：${x.text}`)
          .join('\n')
      },
    })

    api.route('/list', async () => {
      await load()
      return { ok: true, items: store.items }
    })

    api.later(1000, () => load().catch(() => {}))
    api.log.info('自问匣：已挂上')
  },
}
