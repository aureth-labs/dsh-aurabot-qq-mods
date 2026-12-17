import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guessType, parseAmount, parseDateToken, parseEntryArg, parseYmd, ymd } from '../lib/parse.mjs'
import { appendEntry, dropLastEntry, entriesOfMonth, exportCsv, loadEntries, loadState, recentEntries, renderMonth, saveState, searchEntries, summarize } from '../lib/ledger.mjs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const NOW = new Date(2026, 11, 8, 14, 0, 0)
const tmp = () => mkdtemp(join(tmpdir(), 'expense-book-'))

test('parseAmount 认整数、小数和元字', () => {
  assert.equal(parseAmount('34'), 34)
  assert.equal(parseAmount('34.5'), 34.5)
  assert.equal(parseAmount('4.50元'), 4.5)
  assert.equal(parseAmount('0'), null)
  assert.equal(parseAmount('abc'), null)
  assert.equal(parseAmount('34.567'), null)
})

test('parseDateToken 认常用写法', () => {
  assert.equal(ymd(parseDateToken('今天', NOW)), '2026-12-08')
  assert.equal(ymd(parseDateToken('昨天', NOW)), '2026-12-07')
  assert.equal(ymd(parseDateToken('前天', NOW)), '2026-12-06')
  assert.equal(ymd(parseDateToken('3天前', NOW)), '2026-12-05')
  assert.equal(ymd(parseDateToken('12-07', NOW)), '2026-12-07')
  assert.equal(ymd(parseDateToken('12月3日', NOW)), '2026-12-03')
  assert.equal(ymd(parseDateToken('2026-11-30', NOW)), '2026-11-30')
  assert.equal(parseDateToken('乱写的', NOW), null)
  assert.equal(parseYmd('2026-12-08').getDate(), 8)
  assert.equal(parseYmd('2026-13-01'), null)
})

test('guessType 分收入和支出', () => {
  assert.equal(guessType('收入 100 紧螺丝'), '收入')
  assert.equal(guessType('买了菜心 6'), '支出')
  assert.equal(guessType('34 梅花肉'), '支出')
})

test('parseEntryArg 拆金额、项目、类别、备注、日期', () => {
  const r = parseEntryArg('34 梅花肉 吃饭 12-08 菜市场', { now: NOW })
  assert.ok(!r.error)
  assert.deepEqual(r.entry, {
    date: '2026-12-08',
    item: '梅花肉',
    amount: 34,
    type: '支出',
    category: '吃饭',
    note: '菜市场',
  })
})

test('parseEntryArg 缺金额或缺项目都报错', () => {
  assert.match(parseEntryArg('梅花肉 吃饭').error, /金额/)
  assert.match(parseEntryArg('34').error, /买了什么/)
  assert.match(parseEntryArg('').error, /写法/)
})

test('parseEntryArg 日期可以写昨天', () => {
  const r = parseEntryArg('6 菜心 昨天', { now: NOW })
  assert.equal(r.entry.date, '2026-12-07')
  assert.equal(r.entry.item, '菜心')
})

test('appendEntry 落盘并自增 id', async () => {
  const dir = await tmp()
  const a = await appendEntry(dir, { date: '2026-12-08', item: '梅花肉', amount: 34, category: '吃饭' })
  const b = await appendEntry(dir, { date: '2026-12-08', item: '菜心', amount: 6, category: '吃饭' })
  assert.equal(a.id, 1)
  assert.equal(b.id, 2)
  const items = await loadEntries(dir)
  assert.equal(items.length, 2)
  assert.equal(items[1].item, '菜心')
  const state = await loadState(dir)
  assert.equal(state.seq, 2)
})

test('坏行不影响读流水', async () => {
  const dir = await tmp()
  await appendEntry(dir, { date: '2026-12-08', item: '米', amount: 12 })
  const { appendFile } = await import('node:fs/promises')
  await appendFile(join(dir, 'ledger.jsonl'), '{坏掉的一行\n', 'utf8')
  const items = await loadEntries(dir)
  assert.equal(items.length, 1)
})

test('dropLastEntry 删掉最后一条', async () => {
  const dir = await tmp()
  await appendEntry(dir, { date: '2026-12-08', item: 'a', amount: 1 })
  await appendEntry(dir, { date: '2026-12-08', item: 'b', amount: 2 })
  const removed = await dropLastEntry(dir)
  assert.equal(removed.item, 'b')
  const items = await loadEntries(dir)
  assert.equal(items.length, 1)
  assert.equal(items[0].item, 'a')
})

test('dropLastEntry 空账返回 null', async () => {
  const dir = await tmp()
  assert.equal(await dropLastEntry(dir), null)
})

test('summarize 分开算支出、收入和类别', () => {
  const items = [
    { id: 1, date: '2026-12-08', item: '肉', amount: 34, type: '支出', category: '吃饭' },
    { id: 2, date: '2026-12-08', item: '菜心', amount: 6, type: '支出', category: '吃饭' },
    { id: 3, date: '2026-12-08', item: '紧螺丝', amount: 100, type: '收入', category: '' },
    { id: 4, date: '2026-12-07', item: '车票', amount: 22.86, type: '支出', category: '交通' },
  ]
  const s = summarize(items)
  assert.equal(s.count, 4)
  assert.equal(s.expense, 62.86)
  assert.equal(s.income, 100)
  assert.equal(s.categories[0].category, '吃饭')
  assert.equal(s.categories[0].total, 40)
  assert.equal(s.categories[1].category, '交通')
})

test('entriesOfMonth 只取那个月，按日期升序', () => {
  const items = [
    { id: 2, date: '2026-12-08', item: 'b', amount: 2, type: '支出' },
    { id: 1, date: '2026-11-30', item: 'a', amount: 1, type: '支出' },
    { id: 3, date: '2026-12-01', item: 'c', amount: 3, type: '支出' },
  ]
  const list = entriesOfMonth(items, '2026-12')
  assert.deepEqual(list.map((it) => it.item), ['c', 'b'])
})

test('renderMonth 有账单和空账两种说法', () => {
  const items = [{ id: 1, date: '2026-12-08', item: '肉', amount: 34, type: '支出', category: '吃饭', note: '' }]
  const text = renderMonth(items, '2026-12', { balance: 2000 })
  assert.match(text, /2026-12 共 1 笔/)
  assert.match(text, /支出 34/)
  assert.match(text, /当前余额 2000/)
  assert.match(renderMonth([], '2026-12'), /还没有记账/)
})

test('searchEntries 找得到项目也找得到备注', () => {
  const items = [
    { id: 1, date: '2026-12-08', item: '梅花肉', amount: 34, type: '支出', category: '吃饭', note: '菜市场' },
    { id: 2, date: '2026-12-08', item: '菜心', amount: 6, type: '支出', category: '吃饭', note: '' },
  ]
  assert.equal(searchEntries(items, '梅花').length, 1)
  assert.equal(searchEntries(items, '菜市场')[0].item, '梅花肉')
  assert.equal(searchEntries(items, '不存在').length, 0)
  assert.equal(searchEntries(items, '').length, 2)
})

test('recentEntries 新的在前', () => {
  const items = [
    { id: 1, at: '2026-12-08T01:00:00.000Z', date: '2026-12-08', item: 'a', amount: 1 },
    { id: 2, at: '2026-12-08T02:00:00.000Z', date: '2026-12-08', item: 'b', amount: 2 },
  ]
  assert.equal(recentEntries(items, 1)[0].item, 'b')
})

test('exportCsv 带 BOM、能处理逗号', async () => {
  const dir = await tmp()
  const file = await exportCsv(dir, [
    { id: 1, date: '2026-12-08', item: '肉, 梅花', amount: 34, type: '支出', category: '吃饭', note: '' },
  ])
  const text = await readFile(file, 'utf8')
  assert.ok(text.startsWith('\ufeff'))
  assert.match(text, /"肉, 梅花"/)
})

test('saveState 读回余额', async () => {
  const dir = await tmp()
  await saveState(dir, { seq: 0, balance: 2001.61, updatedAt: '' })
  const state = await loadState(dir)
  assert.equal(state.balance, 2001.61)
})
