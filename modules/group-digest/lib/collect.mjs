// 群聊摘要：取消息（原话档案 → 聊天流水兜底）、认群、交给模型概括。
// 只读，不发消息、不写文件。数据都来自 api.core.hub 的现有接口。

import { createHash } from 'node:crypto'
import { clampLimit, clampWindow, formatTime, looksLikeGroupId, withinWindow } from './parse.mjs'

const SYSTEM = '你是群聊记录整理助手。只根据用户给的消息写摘要，不补充、不编造；看不清的地方就说「看不出」。'

/** 原话档案里的消息（开启「对话上下文」时的首选来源）。 */
function fromArchive(api, chatId, limit) {
  try {
    const rows = api.core.hub.recentMessagesOf?.(chatId, limit)
    if (!Array.isArray(rows) || !rows.length) return []
    return rows.map((row) => {
      const self = row.role === 'assistant' || row.who === 'bot'
      return {
        at: Number(row.at ?? row.t ?? row.ts) || 0,
        name: self ? '她' : (row.name || row.who || '某人'),
        text: String(row.text || ''),
        self,
      }
    })
  } catch (error) {
    return []
  }
}

/** 聊天流水兜底：只读最近几天，按 chatId 过滤，跳过被忘掉的条目。 */
function fromChatLog(api, chatId, { limit, windowMinutes, now }) {
  const hub = api.core.hub
  let days = []
  try { days = hub.chatLogDays?.() || [] } catch (error) { days = [] }
  const rows = []
  for (const day of days.slice(-3).reverse()) {
    let list = []
    try { list = hub.chatLogOf?.(day) || [] } catch (error) { list = [] }
    for (let i = list.length - 1; i >= 0; i--) {
      const row = list[i]
      if (String(row?.chatId || '') !== chatId) continue
      if (row.forgottenAt) continue
      if (!String(row.text || '').trim()) continue
      if (!withinWindow(row.t, now, windowMinutes)) continue
      const self = row.who === 'bot'
      rows.push({ at: Number(row.t) || 0, name: self ? '她' : (row.who || '某人'), text: String(row.text), self })
      if (rows.length >= limit) return rows.reverse()
    }
  }
  return rows.reverse()
}

/**
 * 取某个群最近的消息，按时间正序。
 * 返回 { chatId, items, from }：from 说明用的是档案还是流水。
 */
export function collect(api, groupId, options = {}) {
  const id = String(groupId || '').trim()
  if (!looksLikeGroupId(id)) return { chatId: '', items: [], from: '' }
  const chatId = `group:${id}`
  const limit = clampLimit(options.limit)
  const windowMinutes = clampWindow(options.window)
  const now = Date.now()

  let items = fromArchive(api, chatId, limit)
  let from = 'archive'
  if (!items.length) {
    items = fromChatLog(api, chatId, { limit, windowMinutes, now })
    from = 'log'
  }
  items = items.filter((item) => withinWindow(item.at, now, windowMinutes))
  items.sort((a, b) => a.at - b.at)
  return { chatId, items: items.slice(-limit), from }
}

/** 群号或群名 → { id, title }；认不出返回 null。 */
export function resolveGroup(api, query) {
  const needle = String(query || '').trim()
  if (!needle) return null
  if (looksLikeGroupId(needle)) {
    let title = ''
    try { title = api.core.hub.groupName?.(needle) || '' } catch (error) { title = '' }
    return { id: needle, title: title || needle }
  }
  let sessions = []
  try { sessions = api.core.hub.sessions?.() || [] } catch (error) { sessions = [] }
  const list = sessions
    .filter((s) => /^group:/.test(String(s?.chatId || '')))
    .map((s) => ({ id: String(s.chatId).slice('group:'.length), title: String(s.title || s.name || '') }))
  const hit = list.find((g) => g.title === needle)
    || list.find((g) => g.title.includes(needle))
  if (hit) return hit
  // 抖音群的中枢 chatId 是 group:dy + sha1(群名) 前 10 位，按名字算出来当兜底
  const guessed = `dy${createHash('sha1').update(needle).digest('hex').slice(0, 10)}`
  return { id: guessed, title: needle }
}

/** 让模型把消息概括成一段/几条。模型不给结果时降级成最后几条原话。 */
export async function summarize(api, { items, prompt }) {
  try {
    const text = await api.ask({ system: SYSTEM, text: prompt, maxTokens: 600 })
    const body = String(text || '').trim()
    if (!body) throw new Error('模型没给结果')
    return body
  } catch (error) {
    // 降级：把首尾消息摆出来，至少让主人知道这段时间在聊什么
    const head = items.slice(-12).map((item) => `[${formatTime(item.at)}] ${item.name}：${String(item.text).slice(0, 80)}`)
    return [`（概括失败：${error.message}；下面是最后几条原话）`, ...head].join('\n')
  }
}
