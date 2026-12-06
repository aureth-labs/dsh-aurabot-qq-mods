/** @type {import('../aurabot').AurabotModule} */
// 「时间基准」—— 让她知道自己现在几点、距上次说话多久、这个点人类通常在干嘛。
// 来源：《如何让你的AI变成人》第六期「校准时间」。
// 只负责时间和间隔，不抢 routine（此刻处境）和 travel（在哪）的活。
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const pad = (n) => String(n).padStart(2, '0')
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function clockText(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} ${WEEK[d.getDay()]}`
}

function periodOf(h) {
  if (h < 5) return '深夜'
  if (h < 8) return '清早'
  if (h < 11) return '上午'
  if (h < 13) return '中午'
  if (h < 17) return '下午'
  if (h < 19) return '傍晚'
  if (h < 23) return '晚上'
  return '深夜'
}

function humanRhythm(h) {
  if (h < 5) return '正常人在睡觉'
  if (h < 8) return '刚醒或在通勤'
  if (h < 11) return '多半在上班/上课'
  if (h < 13) return '差不多在吃午饭'
  if (h < 17) return '下午的班上到一半，容易困'
  if (h < 19) return '下班路上或在做晚饭'
  if (h < 22) return '吃完饭，最放松的时候'
  if (h < 24) return '准备洗漱睡觉'
  return '该睡了'
}

function gapText(ms) {
  if (!ms || ms < 0) return ''
  const min = Math.round(ms / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟`
  const h = Math.floor(min / 60)
  const m = min % 60
  if (h < 24) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
  const d = Math.floor(h / 24)
  return `${d} 天 ${h % 24} 小时`
}

const store = { file: '', data: { chats: {} }, loaded: false }

async function load() {
  if (store.loaded) return store.data
  try {
    store.data = JSON.parse(await readFile(store.file, 'utf8'))
    if (!store.data.chats) store.data.chats = {}
  } catch {
    store.data = { chats: {} }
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

export default {
  id: 'time-sense',
  name: '时间基准',
  version: '1.0.0',
  api: 1,
  description: '让她知道现在几点、距上次说话多久、这个点人类通常在做什么',

  defaults: {
    enabled: true,
    injectRhythm: true,
    showGap: true,
  },
  settings: [
    { key: 'enabled', label: '启用时间基准', type: 'switch', hint: '每轮注入时间与间隔' },
    { key: 'injectRhythm', label: '带上"人类这个点在干嘛"', type: 'switch', hint: '关掉只给时间和间隔' },
    { key: 'showGap', label: '带上"距上次说话多久"', type: 'switch' },
  ],

  setup(api) {
    store.file = join(api.dataDir(), 'state.json')
    const s = () => api.settings()

    api.on('activity', (a) => {
      try {
        if (!a || !a.chatId) return
        const chats = store.data.chats
        const rec = chats[a.chatId] || (chats[a.chatId] = {})
        const now = Date.now()
        if (a.kind === 'in') rec.lastIn = now
        else if (a.kind === 'out') rec.lastOut = now
        if (!rec.firstSeen) rec.firstSeen = now
        // 简单节流：每 30 秒最多落盘一次
        if (!rec.savedAt || now - rec.savedAt > 30000) {
          rec.savedAt = now
          load().then(save).catch(() => {})
        }
      } catch {}
    })

    function line(chatId) {
      const now = new Date()
      const rec = store.data.chats[chatId] || {}
      const parts = [`现在是 ${clockText(now)}（${periodOf(now.getHours())}）`]
      if (s().showGap && rec.lastOut) {
        const g = gapText(now.getTime() - rec.lastOut)
        if (g) parts.push(`她上次说话在 ${g} 前`)
      }
      if (s().injectRhythm) parts.push(humanRhythm(now.getHours()))
      return parts.join('；')
    }

    api.context((ctx = {}) => {
      const chat = ctx.chat
      if (!chat || chat.kind !== 'private') return ''
      if (!s().enabled) return ''
      const chatId = chat?.chatId || ''
      return `【时间】${line(chatId)}。别把时间说错（别把一小时说成一整天），也别拿时间当话题，除非相关。`
    })

    api.tool(({ level, chat }) => {
      if (level !== 'full' || chat.kind !== 'private') return []
      return [
        api.defineTool({
          name: 'time_now',
          description: '查现在几点、今天星期几、距离上次说话过了多久。',
          properties: {},
          execute: async () => {
            const rec = store.data.chats[chat.chatId] || {}
            const now = new Date()
            const out = [`现在 ${clockText(now)}（${periodOf(now.getHours())}）`]
            if (rec.lastOut) out.push(`她上次说话：${gapText(now.getTime() - rec.lastOut)} 前`)
            if (rec.lastIn) out.push(`对方上次说话：${gapText(now.getTime() - rec.lastIn)} 前`)
            out.push(humanRhythm(now.getHours()))
            return { ok: true, message: out.join('\n') }
          },
        }),
      ]
    })

    api.command({
      name: '时间',
      aliases: ['timesense'],
      desc: '看时间基准状态',
      run: async (_arg, msg) => {
        const chatId = msg?.chatId || msg?.chat?.chatId || ''
        return line(chatId)
      },
    })

    api.later(1200, () => load().catch(() => {}))
    api.log.info('时间基准：已挂上')
  },
}
