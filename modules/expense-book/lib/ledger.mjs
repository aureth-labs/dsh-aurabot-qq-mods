// 记账本的数据层：读写 JSONL 流水、算余额、渲染成人看的文字。不碰 api，方便单测。

import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ymd, yuan } from './parse.mjs'

export const LEDGER_FILE = 'ledger.jsonl'
export const STATE_FILE = 'state.json'
export const CSV_FILE = 'ledger.csv'

export const ledgerPath = (dir) => join(dir, LEDGER_FILE)
export const statePath = (dir) => join(dir, STATE_FILE)
export const csvPath = (dir) => join(dir, CSV_FILE)

const emptyState = () => ({ seq: 0, balance: null, cardBalance: null, updatedAt: '' })

async function readText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    return ''
  }
}

/** 读流水。坏行跳过，不整份丢。 */
export async function loadEntries(dir) {
  const text = await readText(ledgerPath(dir))
  const items = []
  for (const line of text.split(/\r?\n/u)) {
    const s = line.trim()
    if (!s) continue
    try {
      const item = JSON.parse(s)
      if (item && typeof item === 'object' && item.amount != null) items.push(item)
    } catch (error) {
      // 坏行跳过
    }
  }
  return items
}

export async function loadState(dir) {
  const text = await readText(statePath(dir))
  if (!text.trim()) return emptyState()
  try {
    const data = JSON.parse(text)
    return { ...emptyState(), ...(data && typeof data === 'object' ? data : {}) }
  } catch (error) {
    return emptyState()
  }
}

export async function saveState(dir, state) {
  await mkdir(dir, { recursive: true })
  await writeFile(statePath(dir), JSON.stringify(state, null, 2), 'utf8')
  return state
}

/** 追加一条流水，返回落盘的条目。 */
export async function appendEntry(dir, entry, now = new Date()) {
  await mkdir(dir, { recursive: true })
  const state = await loadState(dir)
  const seq = (Number(state.seq) || 0) + 1
  const item = {
    id: seq,
    date: String(entry.date || ymd(now)),
    item: String(entry.item || '').trim(),
    amount: Math.round(Number(entry.amount) * 100) / 100,
    type: entry.type === '收入' ? '收入' : '支出',
    category: String(entry.category || '').trim(),
    note: String(entry.note || '').trim(),
    at: new Date(now).toISOString(),
  }
  await appendFile(ledgerPath(dir), `${JSON.stringify(item)}\n`, 'utf8')
  await saveState(dir, { ...state, seq, updatedAt: item.at })
  return item
}

/** 删掉最后一条（记错了）。返回被删的那条。 */
export async function dropLastEntry(dir) {
  const items = await loadEntries(dir)
  if (!items.length) return null
  const removed = items[items.length - 1]
  const keep = items.slice(0, -1)
  await mkdir(dir, { recursive: true })
  await writeFile(ledgerPath(dir), keep.map((it) => `${JSON.stringify(it)}\n`).join(''), 'utf8')
  return removed
}

/** 某个月的流水，按日期升序。 */
export function entriesOfMonth(items, month) {
  const key = String(month || '').slice(0, 7)
  return items
    .filter((it) => String(it.date || '').startsWith(key))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id)
}

export const currentMonth = (now = new Date()) => ymd(now).slice(0, 7)

/** 汇总：总支出、总收入、按类别、按笔数。 */
export function summarize(items) {
  const byCategory = new Map()
  let expense = 0
  let income = 0
  for (const it of items) {
    const amount = Number(it.amount) || 0
    if (it.type === '收入') {
      income += amount
      continue
    }
    expense += amount
    const key = it.category || '未分类'
    const row = byCategory.get(key) || { category: key, total: 0, count: 0 }
    row.total += amount
    row.count += 1
    byCategory.set(key, row)
  }
  const categories = [...byCategory.values()].sort((a, b) => b.total - a.total)
  return {
    count: items.length,
    expense: Math.round(expense * 100) / 100,
    income: Math.round(income * 100) / 100,
    categories,
  }
}

/** 一条流水的单行文字。 */
export const renderLine = (it) => {
  const sign = it.type === '收入' ? '+' : '-'
  const cat = it.category ? ` [${it.category}]` : ''
  const note = it.note ? `（${it.note}）` : ''
  return `${it.date} ${it.item}${cat} ${sign}${yuan(it.amount)}${note}`
}

/** 一个月的账单文字。 */
export function renderMonth(items, month, state = {}) {
  const list = entriesOfMonth(items, month)
  if (!list.length) return `${month} 还没有记账。`
  const sum = summarize(list)
  const head = `${month} 共 ${sum.count} 笔：支出 ${yuan(sum.expense)}，收入 ${yuan(sum.income)}`
  const body = list.map(renderLine)
  const cats = sum.categories.length
    ? ['按类别：', ...sum.categories.map((c) => `${c.category} ${yuan(c.total)}（${c.count} 笔）`)]
    : []
  const tail = Number.isFinite(Number(state.balance)) ? [`当前余额 ${yuan(state.balance)}`] : []
  return [head, ...body, ...cats, ...tail].join('\n')
}

/** 最近 n 条，新的在前。 */
export function recentEntries(items, n = 5) {
  return [...items].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')) || b.id - a.id).slice(0, Math.max(1, Number(n) || 5))
}

/** 关键词找流水：项目、类别、备注、金额都能搜。 */
export function searchEntries(items, keyword, n = 10) {
  const key = String(keyword || '').trim().toLowerCase()
  if (!key) return recentEntries(items, n)
  return [...items]
    .filter((it) => `${it.item} ${it.category} ${it.note} ${it.amount} ${it.date}`.toLowerCase().includes(key))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.id - a.id)
    .slice(0, Math.max(1, Number(n) || 10))
}

const csvCell = (value) => {
  const s = String(value ?? '')
  return /[",\n]/u.test(s) ? `"${s.replace(/"/gu, '""')}"` : s
}

/** 导出 CSV（Excel 能直接开）。 */
export async function exportCsv(dir, items) {
  const header = ['日期', '项目', '金额', '类型', '类别', '备注']
  const rows = [...items]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id)
    .map((it) => [it.date, it.item, yuan(it.amount), it.type, it.category, it.note].map(csvCell).join(','))
  const text = `\ufeff${[header.join(','), ...rows].join('\r\n')}\r\n`
  await mkdir(dir, { recursive: true })
  await writeFile(csvPath(dir), text, 'utf8')
  return csvPath(dir)
}
