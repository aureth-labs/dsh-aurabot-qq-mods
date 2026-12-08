/** @type {import('../aurabot').AurabotModule} */
// 记账本：把口述的开销写进流水，顺手算余额、按类别汇总、导出 CSV。
import { existsSync } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  appendEntry,
  currentMonth,
  dropLastEntry,
  entriesOfMonth,
  exportCsv,
  loadEntries,
  loadState,
  recentEntries,
  renderMonth,
  saveState,
  searchEntries,
  summarize,
} from './lib/ledger.mjs'
import { parseDateToken, parseEntryArg, today, yuan, ymd } from './lib/parse.mjs'

const USAGE = [
  '记账本：',
  '/记 34 梅花肉 吃饭 菜市场    记一笔（金额在前，类别和备注可省）',
  '/账 [2026-12]               看这个月的账单和余额',
  '/删账                       删掉最后记的那条',
  '/余额 2108.61               把余额对一下',
  '/导出                       导出一份 CSV',
].join('\n')

const MIRROR_HEADER = '日期,项目,金额,类型,类别,备注\r\n'
const csvCell = (value) => {
  const s = String(value ?? '')
  return /[",\n\r]/u.test(s) ? `"${s.replace(/"/gu, '""')}"` : s
}

export default {
  id: 'expense-book',
  name: '记账本',
  version: '1.0.0',
  api: 1,
  description: '口述开销直接写进记账流水，能算余额、按月汇总、导出 CSV。',
  defaults: {
    enabled: true,
    mirrorPath: '',
  },
  settings: [
    { key: 'enabled', label: '启用记账', type: 'switch', hint: '关掉就不收新账，已有流水还在。' },
    {
      key: 'mirrorPath',
      label: '另存一份流水',
      type: 'text',
      hint: '可选。填一个 CSV 的绝对路径（比如工作区里的 记账.csv），每记一笔就追加一行，Excel 能直接打开。留空只写模块自己的流水。',
      placeholder: 'C:\\Users\\你\\记账.csv',
    },
  ],
  navGroup: 'home',
  panel: 'panel.js',

  setup(api) {
    const settings = () => {
      const s = api.settings() || {}
      return {
        enabled: s.enabled !== false,
        mirrorPath: String(s.mirrorPath || '').trim(),
      }
    }
    const dir = () => api.dataDir()
    const ownerQQ = () => String(api.config()?.ownerQQ || '')
    const isOwnerChat = (chat) => Boolean(ownerQQ()) && chat?.kind === 'private' && String(chat.userId) === ownerQQ()

    /** 记一笔：落盘、可选镜像 CSV、顺手算余额。 */
    const save = async (entry) => {
      const item = await appendEntry(dir(), entry)
      api.log.info(`记账：${item.date} ${item.item} ${yuan(item.amount)}（${item.type}）`)
      const lines = [`记上了：${item.date} ${item.item} ${item.type} ${yuan(item.amount)}${item.category ? ` [${item.category}]` : ''}`]
      const state = await loadState(dir())
      if (Number.isFinite(Number(state.balance))) {
        const delta = item.type === '支出' ? -item.amount : item.amount
        const next = Math.round((Number(state.balance) + delta) * 100) / 100
        await saveState(dir(), { ...state, balance: next, updatedAt: new Date().toISOString() })
        lines.push(`余额剩 ${yuan(next)}`)
      }
      const mirror = await mirrorTo(settings().mirrorPath, item)
      if (mirror.warned) lines.push(mirror.warned)
      return lines.join('\n')
    }

    /** 把这一笔追加到用户指定的 CSV。失败只提示，不影响记账本身。 */
    const mirrorTo = async (path, item) => {
      if (!path) return {}
      try {
        await mkdir(dirname(path), { recursive: true })
        if (!existsSync(path)) await appendFile(path, `\ufeff${MIRROR_HEADER}`, 'utf8')
        const row = [item.date, item.item, yuan(item.amount), item.type, item.category, item.note].map(csvCell).join(',')
        await appendFile(path, `${row}\r\n`, 'utf8')
        return {}
      } catch (error) {
        api.log.warn(`另存的流水没写进去：${error.message}`)
        return { warned: '（另存的那份没写成，只记在模块自己的流水里）' }
      }
    }

    const monthText = async (month) => {
      const items = await loadEntries(dir())
      const state = await loadState(dir())
      return renderMonth(items, month || currentMonth(), state)
    }

    // ---- 命令 ----

    api.command({
      name: '记',
      aliases: ['记一笔', 'spend'],
      desc: '记一笔开销：/记 34 梅花肉 吃饭 菜市场',
      run: async (arg) => {
        if (!settings().enabled) return '记账关着。'
        const parsed = parseEntryArg(arg)
        if (parsed.error) return parsed.error
        return save(parsed.entry)
      },
    })

    api.command({
      name: '账',
      aliases: ['账单', 'book'],
      desc: '看一个月的账单：/账 2026-12',
      run: async (arg) => monthText(String(arg || '').trim()),
    })

    api.command({
      name: '删账',
      aliases: ['撤销记账', 'undo-entry'],
      desc: '删掉最后记的那一条',
      run: async () => {
        const removed = await dropLastEntry(dir())
        if (!removed) return '还没有记过账。'
        return `删掉了：${removed.date} ${removed.item} ${yuan(removed.amount)}`
      },
    })

    api.command({
      name: '余额',
      aliases: ['对账', 'balance'],
      desc: '把余额对一下：/余额 2108.61',
      run: async (arg) => {
        const text = String(arg || '').trim()
        const state = await loadState(dir())
        if (!text) {
          return Number.isFinite(Number(state.balance)) ? `当前余额 ${yuan(state.balance)}` : '还没设过余额：/余额 2108.61'
        }
        const value = Number(text.replace(/[，,\s元]/gu, ''))
        if (!Number.isFinite(value)) return `没看懂「${text}」。`
        await saveState(dir(), { ...state, balance: Math.round(value * 100) / 100, updatedAt: new Date().toISOString() })
        return `余额记成 ${yuan(value)}。`
      },
    })

    api.command({
      name: '导出',
      aliases: ['导出账', 'export-book'],
      desc: '把全部流水导成 CSV',
      run: async (arg, msg) => {
        const items = await loadEntries(dir())
        if (!items.length) return '还没有流水可导。'
        const file = await exportCsv(dir(), items)
        if (msg?.chatId) {
          try {
            await api.sendFile(msg.chatId, file, `记账流水-${today()}.csv`)
            return `导好了，共 ${items.length} 笔。`
          } catch (error) {
            api.log.warn(`CSV 没发出去：${error.message}`)
          }
        }
        return `导好了：${file}`
      },
    })

    // ---- 自然语言：主人私聊里说「记账 34 梅花肉」 ----

    api.on('message', async (msg) => {
      if (!settings().enabled || !isOwnerChat(msg)) return false
      const text = String(msg.text || '').trim()
      const m = /^记账[\s：:]*([\s\S]+)$/u.exec(text)
      if (!m) return false
      const parsed = parseEntryArg(m[1])
      if (parsed.error) {
        await api.sendText(msg.chatId, parsed.error)
        return true
      }
      await api.sendText(msg.chatId, await save(parsed.entry))
      return true
    })

    // ---- 给她的工具 ----

    api.tool(({ chat }) => {
      const tools = [
        api.defineTool({
          name: 'expense_add',
          description: '记一笔开销或收入。主人报账、说买了什么多少钱时用。',
          properties: {
            item: { type: 'string', description: '买了什么，比如 梅花肉' },
            amount: { type: 'number', description: '金额，元' },
            category: { type: 'string', description: '类别，比如 吃饭、交通、日用，可不填' },
            date: { type: 'string', description: '日期，今天 / 昨天 / 12-07，可不填' },
            note: { type: 'string', description: '备注，可不填' },
            type: { type: 'string', description: '支出或收入，默认支出' },
          },
          required: ['item', 'amount'],
          execute: async ({ item, amount, category, date, note, type } = {}) => {
            if (!settings().enabled) return { ok: false, message: '记账关着' }
            const n = Number(amount)
            if (!Number.isFinite(n) || n <= 0) return { ok: false, message: '金额要是个正数' }
            const name = String(item || '').trim()
            if (!name) return { ok: false, message: '要写买了什么' }
            const day = date ? parseDateToken(date) : null
            const message = await save({
              date: day ? ymd(day) : today(),
              item: name,
              amount: Math.round(n * 100) / 100,
              type: type === '收入' ? '收入' : '支出',
              category: String(category || '').trim(),
              note: String(note || '').trim(),
            })
            return { ok: true, message }
          },
        }),
        api.defineTool({
          name: 'expense_month',
          description: '看某个时间段的账单汇总。问「这个月花了多少」时用。',
          properties: { month: { type: 'string', description: '月份，如 2026-12，不填就是本月' } },
          execute: async ({ month } = {}) => ({ ok: true, message: await monthText(month || '') }),
        }),
        api.defineTool({
          name: 'expense_search',
          description: '按关键词找流水：查某件东西花了多少钱时用。',
          properties: {
            keyword: { type: 'string', description: '关键词，项目、类别、备注都行' },
            limit: { type: 'number', description: '最多几条，默认 10' },
          },
          required: ['keyword'],
          execute: async ({ keyword, limit } = {}) => {
            const items = await loadEntries(dir())
            const found = searchEntries(items, keyword, limit)
            if (!found.length) return { ok: false, message: `没有带「${keyword}」的流水` }
            return {
              ok: true,
              message: found.map((it) => `${it.date} ${it.item} ${yuan(it.amount)}${it.category ? ` [${it.category}]` : ''}`).join('\n'),
            }
          },
        }),
        api.defineTool({
          name: 'expense_balance',
          description: '设或读当前余额。主人报余额时用；不传就是读。',
          properties: { value: { type: 'number', description: '新的余额，不填就只读' } },
          execute: async ({ value } = {}) => {
            const state = await loadState(dir())
            if (value == null) {
              return Number.isFinite(Number(state.balance))
                ? { ok: true, message: `当前余额 ${yuan(state.balance)}` }
                : { ok: false, message: '还没设过余额' }
            }
            const n = Number(value)
            if (!Number.isFinite(n)) return { ok: false, message: '余额要是个数字' }
            await saveState(dir(), { ...state, balance: Math.round(n * 100) / 100, updatedAt: new Date().toISOString() })
            return { ok: true, message: `余额记成 ${yuan(n)}` }
          },
        }),
        api.defineTool({
          name: 'expense_export',
          description: '把流水导成 CSV，主人要表格时用。',
          properties: {},
          execute: async () => {
            const items = await loadEntries(dir())
            if (!items.length) return { ok: false, message: '还没有流水' }
            const file = await exportCsv(dir(), items)
            return { ok: true, message: `导好了：${file}（共 ${items.length} 笔）` }
          },
        }),
      ]
      return isOwnerChat(chat) ? tools : tools.filter((t) => ['expense_month', 'expense_search'].includes(t.name))
    })

    api.rule((kind) => {
      if (kind !== 'private' && kind !== 'social') return ''
      return '主人报开销（「肉 34」「买了菜心 6 块」这种）时，用 expense_add 记一笔，别只口头应着。他问这个月花了多少就用 expense_month。'
    })

    // ---- 面板接口 ----

    const queryOf = (req) => {
      try {
        return new URL(String(req?.url || '/'), 'http://panel.local').searchParams
      } catch (error) {
        return new URLSearchParams()
      }
    }

    api.route('/state', async () => {
      const items = await loadEntries(dir())
      const state = await loadState(dir())
      const month = currentMonth()
      return {
        ok: true,
        month,
        balance: Number.isFinite(Number(state.balance)) ? Number(state.balance) : null,
        summary: summarize(entriesOfMonth(items, month)),
        recent: recentEntries(items, 20).map((it) => ({
          id: it.id,
          date: it.date,
          item: it.item,
          amount: it.amount,
          type: it.type,
          category: it.category,
          note: it.note,
        })),
      }
    }, { access: 'panel' })

    api.route('/add', async (req) => {
      const q = queryOf(req)
      const joined = [q.get('amount'), q.get('item'), q.get('category'), q.get('date'), q.get('note')].filter(Boolean).join(' ')
      const parsed = parseEntryArg(joined)
      if (parsed.error) return { ok: false, message: parsed.error }
      return { ok: true, message: await save(parsed.entry) }
    }, { access: 'panel' })

    api.route('/remove', async () => {
      const removed = await dropLastEntry(dir())
      if (!removed) return { ok: false, message: '还没有记过账' }
      return { ok: true, message: `删掉了：${removed.item} ${yuan(removed.amount)}` }
    }, { access: 'panel' })

    api.route('/balance', async (req) => {
      const value = Number(String(queryOf(req).get('value') || '').trim())
      if (!Number.isFinite(value)) return { ok: false, message: '余额要是个数字' }
      const state = await loadState(dir())
      await saveState(dir(), { ...state, balance: Math.round(value * 100) / 100, updatedAt: new Date().toISOString() })
      return { ok: true, message: `余额记成 ${yuan(value)}` }
    }, { access: 'panel' })

    api.log.info(`记账本就绪：数据在 ${dir()}`)
    return { USAGE, dir }
  },
}
