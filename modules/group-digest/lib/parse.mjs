// 群聊摘要：纯函数在这里。不碰 api、不读文件，方便直接跑测试。

export const DEFAULTS = {
  groups: '',   // 允许查询的群号，每行一个；空 = 不限制
  limit: 50,    // 一次取多少条
  window: 0,    // 只看最近多少分钟；0 = 不限
  style: 'bullet', // bullet 分条 / paragraph 成段
}

// QQ 群是纯数字；抖音群是 `dy` + sha1(群名) 前 10 位（插件中枢就是这么生成 chatId 的）
const GROUP_ID_RE = /^(\d{5,20}|dy[0-9a-f]{6,20})$/

/** 把面板里的多行文本拆成群号列表：支持换行、逗号、空格，去重，非数字忽略。 */
export function parseGroupList(text) {
  const out = []
  for (const raw of String(text || '').split(/[\s,，;；、]+/)) {
    const id = raw.trim()
    if (!GROUP_ID_RE.test(id)) continue
    if (!out.includes(id)) out.push(id)
  }
  return out
}

/** 群号白名单：空名单表示不限制。 */
export function isAllowed(groups, groupId) {
  return !groups.length || groups.includes(String(groupId || ''))
}

/** 命令参数：`<群号或群名> [条数]`。群名可以带空格，条数是末尾的纯数字。 */
export function parseArg(arg) {
  const text = String(arg || '').trim()
  if (!text) return null
  const parts = text.split(/\s+/)
  let limit = 0
  if (parts.length > 1 && /^\d{1,3}$/.test(parts[parts.length - 1])) {
    limit = clampLimit(Number(parts.pop()))
  }
  const query = parts.join(' ').trim()
  return query ? { query, limit } : null
}

export function clampLimit(value, fallback = DEFAULTS.limit) {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(200, Math.max(10, n))
}

export function clampWindow(value) {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(1440, n)
}

/** 时间戳是否落在最近 minutes 分钟内；minutes 为 0 表示不限制。 */
export function withinWindow(at, now, minutes) {
  if (!minutes) return true
  const t = Number(at) || 0
  if (!t) return false
  return now - t <= minutes * 60_000
}

/** 群号是不是纯数字（能直接当 group id 用）。 */
export function looksLikeGroupId(query) {
  return GROUP_ID_RE.test(String(query || '').trim())
}

export function formatTime(at) {
  const t = Number(at)
  // 0 / 负数 / 非数字都当成「没有时间」，不要显示成 1970 年
  if (!Number.isFinite(t) || t <= 0) return '--:--'
  const d = new Date(t)
  if (Number.isNaN(d.getTime())) return '--:--'
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * 把消息整理成「[时:分] 名字：内容」的文本。
 * items: [{ at, name, text, self }]。空消息丢掉，单条过长截断，超出 limit 从尾部保留。
 */
export function formatTranscript(items, { limit = DEFAULTS.limit, maxChars = 160 } = {}) {
  const rows = []
  for (const item of Array.isArray(items) ? items : []) {
    const text = String(item?.text || '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    const name = String(item?.name || (item?.self ? '她' : '某人')).trim() || '某人'
    const body = text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
    rows.push(`[${formatTime(item?.at)}] ${name}：${body}`)
  }
  return rows.slice(-clampLimit(limit)).join('\n')
}

/** 给模型看的摘要提示词。transcript 已经排好序、截过长度。 */
export function buildSummaryPrompt({ title, transcript, count, style = 'bullet' }) {
  const shape = style === 'paragraph'
    ? '写成一段通顺的话，别用列表、别加标题'
    : '写成分条要点，每条一行，以「- 」开头'
  return [
    `群「${title}」最近的 ${count} 条消息如下：`,
    '',
    transcript,
    '',
    `请只根据上面的消息，用中文概括这个群这段时间在聊什么：${shape}。`,
    '要求：不编造没出现的内容；人名照原样写；提到具体事情时带上关键细节（谁、什么、结果）；总长度不超过 200 字。',
  ].join('\n')
}

/** 把「最近消息」缩成她看的一小段（工具返回用），太长就再截。 */
export function trimForTool(text, maxChars = 4000) {
  const body = String(text || '').trim()
  if (body.length <= maxChars) return body
  return `${body.slice(0, maxChars)}\n…（后面还有，先看这些）`
}
