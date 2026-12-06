/** @type {import('../aurabot').AurabotModule} */
// 「记忆库」—— 板块 + 条目（标题/总结/正文）+ 积分制遗忘 + 榜单。
// 来源：《如何让你的AI变成人》第七期「外置记忆库」。
//
// 规则（照作者原版）：
//   新建一条 = 90 分；每个自然日 -1 分；她打开看一次 +10 分
//   < 60 分：只剩标题 + 总结；< 30 分：只剩标题；= 0 分：删除
//   钉子：不删，但分数照掉（最后只剩标题，像"记不清细节了"）
//   榜单：每个板块前 5 名，换环境/换模型时只读榜单
//
// 与 memory-vault 的分工：那个是时间衰减的只读视图；这个是**她自己的库**，看一次就变强。
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const pad = (n) => String(n).padStart(2, '0')
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const stamp = (ms) => {
  if (!ms) return ''
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const TIER_BODY = 60
const TIER_SUMMARY = 30

const store = { file: '', data: { sections: {} }, loaded: false }

async function load() {
  if (store.loaded) return store.data
  try {
    const d = JSON.parse(await readFile(store.file, 'utf8'))
    store.data = d && typeof d === 'object' && d.sections ? d : { sections: {} }
  } catch {
    store.data = { sections: {} }
  }
  store.loaded = true
  return store.data
}

async function save() {
  try {
    await mkdir(dirname(store.file), { recursive: true })
    await writeFile(store.file, JSON.stringify(store.data, null, 2), 'utf8')
  } catch {}
}

/** 每天 -1 分；板块空了也掉分。返回是否改动。 */
function decay() {
  const today = dayKey()
  let changed = false
  for (const [secName, sec] of Object.entries(store.data.sections)) {
    const items = sec.items || []
    if (items.length) {
      sec.score = 10
      for (const it of items) {
        const last = it.decayDay || dayKey(new Date(it.createdAt || Date.now()))
        if (last === today) continue
        const days = Math.max(1, Math.round((Date.now() - new Date(last + 'T00:00:00').getTime()) / 86400000))
        it.score = Math.max(0, Number(it.score ?? 90) - days)
        it.decayDay = today
        changed = true
      }
      // 归零的删掉（钉子除外）
      const keep = []
      for (const it of items) {
        if (it.score <= 0 && !it.pinned) { changed = true; continue }
        if (it.score <= 0 && it.pinned) { it.score = 0 }
        keep.push(it)
      }
      sec.items = keep
    } else {
      const last = sec.decayDay || today
      if (last !== today) {
        const days = Math.max(1, Math.round((Date.now() - new Date(last + 'T00:00:00').getTime()) / 86400000))
        sec.score = Math.max(0, Number(sec.score ?? 10) - days)
        sec.decayDay = today
        changed = true
      }
    }
  }
  return changed
}

/** 板块空了且分掉到 0 就消失 */
function pruneSections() {
  let changed = false
  for (const [name, sec] of Object.entries(store.data.sections)) {
    if (!(sec.items || []).length && Number(sec.score ?? 10) <= 0) {
      delete store.data.sections[name]
      changed = true
    }
  }
  return changed
}

function tierOf(it) {
  if (it.score >= TIER_BODY) return 'body'
  if (it.score >= TIER_SUMMARY) return 'summary'
  return 'title'
}

function nextId(sec) {
  return (sec.items || []).reduce((m, x) => Math.max(m, Number(String(x.id).replace(/\D/g, '')) || 0), 0) + 1
}

function board() {
  const out = []
  for (const [name, sec] of Object.entries(store.data.sections)) {
    const top = [...(sec.items || [])].sort((a, b) => b.score - a.score).slice(0, 5)
    if (top.length) out.push({ section: name, items: top.map((x) => ({ id: x.id, title: x.title, score: x.score })) })
  }
  return out
}

export default {
  id: 'mem-library',
  name: '记忆库',
  version: '1.0.0',
  api: 1,
  description: '板块 + 条目的记忆库：常被想起的更强，久了会淡（积分制）',

  defaults: {
    enabled: true,
    decayPerDay: 1,
    openBonus: 10,
    startScore: 90,
    injectBoard: true,
    boardSize: 3,
  },
  settings: [
    { key: 'enabled', label: '启用记忆库', type: 'switch' },
    { key: 'decayPerDay', label: '每天掉几分', type: 'number', hint: '默认 1' },
    { key: 'openBonus', label: '她看一次加几分', type: 'number', hint: '默认 10' },
    { key: 'startScore', label: '新建一条几分', type: 'number', hint: '默认 90' },
    { key: 'injectBoard', label: '每轮带上榜单', type: 'switch', hint: '只带前几条标题，很省 token' },
    { key: 'boardSize', label: '每轮带几条', type: 'number', hint: '默认 3' },
  ],

  setup(api) {
    store.file = join(api.dataDir(), 'library.json')
    const s = () => api.settings()

    async function tick() {
      await load()
      let changed = decay()
      if (pruneSections()) changed = true
      if (changed) await save()
      return store.data
    }

    function find(section, id) {
      const sec = store.data.sections[section]
      if (!sec) return null
      return (sec.items || []).find((x) => x.id === id) || null
    }

    function ensureSection(name) {
      const key = String(name || '').trim()
      if (!key) return null
      if (!store.data.sections[key]) store.data.sections[key] = { createdAt: Date.now(), score: 10, items: [] }
      return store.data.sections[key]
    }

    async function add(section, title, summary, body) {
      await tick()
      const sec = ensureSection(section)
      if (!sec) return { ok: false, message: '板块名不能为空' }
      const t = String(title || '').trim()
      if (!t) return { ok: false, message: '标题不能为空' }
      const id = String(nextId(sec))
      sec.items.push({
        id,
        title: t.slice(0, 60),
        summary: String(summary || '').slice(0, 300),
        body: String(body || '').slice(0, 4000),
        score: Math.max(1, Number(s().startScore) || 90),
        pinned: false,
        createdAt: Date.now(),
        lastOpened: 0,
        opens: 0,
        decayDay: dayKey(),
      })
      await save()
      return { ok: true, message: `记进「${section}」：${t}（${id}）`, id }
    }

    async function open(section, id) {
      await tick()
      const it = find(section, id)
      if (!it) return { ok: false, message: `没找到 ${section} / ${id}` }
      it.score = Math.min(100, Number(it.score) + (Number(s().openBonus) || 10))
      it.opens = (it.opens || 0) + 1
      it.lastOpened = Date.now()
      await save()
      const tier = tierOf(it)
      const head = `【${section} / ${it.title}】（${it.score} 分，看过 ${it.opens} 次）`
      if (tier === 'title' || (!it.summary && !it.body)) return { ok: true, message: head }
      const parts = [head]
      if (tier !== 'title' && it.summary) parts.push(it.summary)
      if (tier === 'body' && it.body) parts.push(it.body)
      return { ok: true, message: parts.join('\n') }
    }

    /** 按当前分数给可见内容（不扣不加） */
    function view(sec, it) {
      const tier = tierOf(it)
      const line = `${it.id}（${it.score} 分${it.pinned ? ' · 钉' : ''}）：${it.title}`
      if (tier === 'title') return line
      if (tier === 'summary') return `${line}\n   ${it.summary || ''}`
      return `${line}\n   ${it.summary || ''}${it.body ? `\n   ${it.body.slice(0, 60)}…` : ''}`
    }

    api.tool(({ level, chat }) => {
      if (level !== 'full' || chat.kind !== 'private') return []
      return [
        api.defineTool({
          name: 'mem_list',
          description: '看自己记忆库里有哪些板块和条目（分数越低越模糊）。',
          properties: { section: { type: 'string', description: '只看某个板块，可空' } },
          execute: async ({ section }) => {
            await tick()
            const names = section ? [String(section).trim()].filter(Boolean) : Object.keys(store.data.sections)
            if (!names.length) return { ok: true, message: '记忆库还是空的' }
            const out = []
            for (const n of names) {
              const sec = store.data.sections[n]
              if (!sec) continue
              out.push(`## ${n}（${(sec.items || []).length} 条）`)
              for (const it of [...(sec.items || [])].sort((a, b) => b.score - a.score)) out.push(view(n, it))
            }
            return { ok: true, message: out.join('\n') }
          },
        }),
        api.defineTool({
          name: 'mem_open',
          description: '打开记忆库里的一条，看完整内容。看过会加分，所以常看的会一直清楚。',
          properties: {
            section: { type: 'string', description: '板块名' },
            id: { type: 'string', description: '条目编号，比如 做饭-1' },
          },
          required: ['section', 'id'],
          execute: async ({ section, id }) => await open(String(section), String(id)),
        }),
        api.defineTool({
          name: 'mem_add',
          description: '往记忆库里记一件事：写标题和一句总结（正文由主人补，别自己编长文）。',
          properties: {
            section: { type: 'string', description: '板块，如 做饭 / 家 / 他说过的话' },
            title: { type: 'string', description: '标题，短' },
            summary: { type: 'string', description: '一句话总结' },
          },
          required: ['section', 'title'],
          execute: async ({ section, title, summary }) => {
            const r = await add(section, title, summary, '')
            return { ok: r.ok, message: r.message }
          },
        }),
        api.defineTool({
          name: 'mem_pin',
          description: '把某条钉住：永远不会被删掉（但分数照样会掉，最后只剩标题）。',
          properties: {
            section: { type: 'string', description: '板块名' },
            id: { type: 'string', description: '条目编号' },
          },
          required: ['section', 'id'],
          execute: async ({ section, id }) => {
            await tick()
            const it = find(String(section), String(id))
            if (!it) return { ok: false, message: `没找到 ${section} / ${id}` }
            it.pinned = !it.pinned
            await save()
            return { ok: true, message: it.pinned ? `钉住了：${it.title}` : `取消钉子：${it.title}` }
          },
        }),
      ]
    })

    api.context((ctx = {}) => {
      const chat = ctx.chat
      if (!chat || chat.kind !== 'private') return ''
      if (!s().enabled || !s().injectBoard) return ''
      const b = board()
      if (!b.length) return ''
      const n = Math.max(1, Math.min(5, Number(s().boardSize) || 3))
      const lines = []
      for (const sec of b) {
        for (const it of sec.items.slice(0, n)) lines.push(`· ${sec.section}/${it.id}「${it.title}」`)
        if (lines.length >= n) break
      }
      if (!lines.length) return ''
      return `【记忆库榜单】${lines.slice(0, n).join(' ')}\n（想细看用 mem_open；想起什么新的用 mem_add 记一条）`
    })

    api.command({
      name: '库',
      aliases: ['memlib'],
      desc: '看记忆库；/库 加 板块|标题|总结|正文；/库 看 板块 编号；/库 钉 板块 编号',
      run: async (arg) => {
        const a = String(arg || '').trim()
        await tick()
        if (!a) {
          const names = Object.keys(store.data.sections)
          if (!names.length) return '记忆库还是空的。用法：/库 加 板块|标题|总结|正文'
          const out = []
          for (const n of names) {
            const sec = store.data.sections[n]
            out.push(`## ${n}（${(sec.items || []).length} 条）`)
            for (const it of [...(sec.items || [])].sort((x, y) => y.score - x.score)) out.push(view(n, it))
          }
          return out.join('\n')
        }
        const m = a.match(/^(加|看|钉|删)\s+(.+)$/)
        if (!m) return '用法：/库 加 板块|标题|总结|正文  ·  /库 看 板块 编号  ·  /库 钉 板块 编号'
        const act = m[1]
        const rest = m[2]
        if (act === '加') {
          const parts = rest.split('|').map((x) => x.trim())
          const [section, title, summary, body] = parts
          const r = await add(section, title, summary, body)
          return r.message
        }
        const mm = rest.match(/^(\S+)\s+(\S+)$/)
        if (!mm) return '要写：板块 编号'
        const [section, id] = [mm[1], mm[2]]
        if (act === '看') {
          const r = await open(section, id)
          return r.message
        }
        const it = find(section, id)
        if (!it) return `没找到 ${section} / ${id}`
        if (act === '钉') {
          it.pinned = !it.pinned
          await save()
          return it.pinned ? `钉住了：${it.title}` : `取消钉子：${it.title}`
        }
        store.data.sections[section].items = store.data.sections[section].items.filter((x) => x.id !== id)
        await save()
        return `删掉了 ${section} / ${id}`
      },
    })

    api.route('/state', async () => {
      await tick()
      return { ok: true, sections: store.data.sections, board: board() }
    })

    api.route('/add', async (req) => {
      const body = await api.core.http.body(req)
      await tick()
      const r = await add(body.section, body.title, body.summary, body.body)
      return r
    })

    api.later(900, () => tick().catch(() => {}))
    api.log.info('记忆库：已挂上（积分制 + 榜单）')
  },
}
