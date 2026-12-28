export const TAG = '重要事件'
export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100
export const MAX_TEXT_LENGTH = 200

export const HELP_TEXT = [
  '重要事件用法：',
  '重要事件 记 <一句话> —— 写进永久记忆',
  '重要事件 列表 [条数] —— 翻出以前记过的',
  '不写“记”字，直接跟内容也会当成记录。',
].join('\n')

function clampLimit(value) {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n)) return DEFAULT_LIMIT
  return Math.max(1, Math.min(MAX_LIMIT, n))
}

export function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

export function validateEventText(value, { maxChars = MAX_TEXT_LENGTH } = {}) {
  const text = normalizeText(value)
  if (!text) return { ok: false, message: '要记的内容是空的。' }
  const limit = Math.max(1, Math.min(MAX_TEXT_LENGTH, Math.trunc(Number(maxChars)) || MAX_TEXT_LENGTH))
  if (text.length > limit) {
    return { ok: false, message: `太长了，这条 ${text.length} 字，上限 ${limit} 字。缩成一句话再记。` }
  }
  return { ok: true, text, length: text.length }
}

export function buildMemoryEntry({ text, userId = '', userName = '主人', chatId = '', now = Date.now() }) {
  return {
    text: normalizeText(text),
    about: String(userId || ''),
    aboutName: String(userName || '主人'),
    tags: [TAG],
    importance: 1,
    source: 'tool',
    chatId: String(chatId || ''),
    saidAt: Number(now) || Date.now(),
    status: 'fact',
    tier: 0,
  }
}

export function parseCommand(arg) {
  const raw = String(arg ?? '').trim()
  if (!raw || raw === '帮助' || raw.toLowerCase() === 'help' || raw === '?') {
    return { action: 'help' }
  }
  const list = raw.match(/^(?:列表|清单|看看|列一下)(?:\s+(\d+))?$/)
  if (list) return { action: 'list', limit: clampLimit(list[1]) }
  const add = raw.match(/^(?:记录|记(?:一下|一条)?|添加|加)\s*[：:，,]?\s*([\s\S]+)$/)
  if (add) return { action: 'add', text: add[1].trim() }
  return { action: 'add', text: raw }
}

export function isImportantEvent(item, { userId = '', now = Date.now() } = {}) {
  if (!item || typeof item !== 'object') return false
  if (!Array.isArray(item.tags) || !item.tags.includes(TAG)) return false
  if (item.tier !== 0) return false
  if (item.invalidAt || item.supersededBy) return false
  if (item.validFrom && Number(item.validFrom) > now) return false
  if (item.validUntil && Number(item.validUntil) <= now) return false
  if (userId && String(item.about || '') !== String(userId)) return false
  return true
}

export function dateText(value) {
  const d = new Date(Number(value) || 0)
  if (Number.isNaN(d.getTime()) || !value) return '日期未知'
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function formatList(items, { userId = '', limit = DEFAULT_LIMIT, now = Date.now() } = {}) {
  const list = (Array.isArray(items) ? items : [])
    .filter((item) => isImportantEvent(item, { userId, now }))
    .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
    .slice(0, clampLimit(limit))
  if (!list.length) return '还没有记过重要事件。'
  return [
    `重要事件（${list.length} 条）`,
    ...list.map((item, i) => `${i + 1}. ${dateText(item.at || item.saidAt)} ${item.text}`),
  ].join('\n')
}
