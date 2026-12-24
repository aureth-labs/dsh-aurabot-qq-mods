// 文本工具：类型名称、归一化、条目排版。纯函数，无外部依赖。

export const TYPE_LABELS = {
  task: '任务',
  recipe: '菜谱',
  level: '等级/数值',
  guide: '攻略',
  data: '资料',
}

export function typeLabel(type) {
  return TYPE_LABELS[type] || type || '资料'
}

/** 搜素用的归一化：小写、全半角统一、去掉空白与标点/符号。 */
export function normalize(text) {
  return String(text ?? '').toLowerCase().normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '')
}

export function clip(text, max) {
  const value = String(text ?? '')
  if (!(max > 0)) return ''
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value
}

const TITLE_KEYS = ['name', 'title', 'quest', '任务', '任务名', '名称']
const META_KEYS = new Set([...TITLE_KEYS, 'id', '编号', 'aliases', 'alias', 'keywords', '关键词'])

export function isTitleKey(key) {
  return TITLE_KEYS.includes(key)
}

export function isMetaKey(key) {
  return META_KEYS.has(key)
}

/** 把字段值转成可读文字（嵌套对象换行、数组顿号）。 */
export function formatValue(value, depth = 0) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    return value.map((x) => formatValue(x, depth + 1)).filter(Boolean).join(depth > 0 ? '、' : '\n')
  }
  if (typeof value === 'object') {
    if (depth > 3) return ''
    return Object.entries(value)
      .map(([k, v]) => {
        const text = formatValue(v, depth + 1)
        return text ? `${k}：${text}` : ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return String(value)
}

/** 把一个索引条目排成给她看的文字，超出 maxChars 截断。 */
export function formatEntry(entry, { maxChars = 2000 } = {}) {
  const budget = Math.max(200, Number(maxChars) || 2000)
  const head = `【${typeLabel(entry.type)}】${entry.title}（id：${entry.id}）`
  const parts = [head]
  let used = head.length
  for (const [key, value] of Object.entries(entry.fields || {})) {
    if (isMetaKey(key)) continue
    const raw = formatValue(value).trim()
    if (!raw) continue
    const prefix = `\n- ${key}：`
    const room = budget - used - prefix.length
    if (room < 40) {
      parts.push('\n…（内容过长已截断，完整内容请主人到模块面板查看）')
      break
    }
    const text = clip(raw, room)
    parts.push(prefix + text)
    used += prefix.length + text.length
    if (used >= budget) break
  }
  return parts.join('')
}

/** 把搜索结果排成给她的文字。 */
export function formatSearchMessage(result, query, { maxChars = 4000 } = {}) {
  const budget = Math.max(400, Number(maxChars) || 4000)
  if (!result || !result.ok) return (result && (result.error || result.message)) || '查询失败'
  if (!result.total) {
    return `攻略库里没有查到与「${clip(query, 60)}」相关的条目。不要编答案，可以直说攻略库里没有、请主人补上对应的攻略文档或数据文件。`
  }
  const head = `攻略库命中 ${result.total} 条，返回前 ${result.items.length} 条（每条带 id，取全文用 game_guide_get）：`
  const out = [head]
  let used = head.length
  result.items.forEach((entry, index) => {
    const room = budget - used
    if (room < 150) return
    const piece = `\n${index + 1}. ${formatEntry(entry, { maxChars: Math.min(room - 20, 1000) })}`
    out.push(piece)
    used += piece.length
  })
  if (result.total > result.items.length) out.push(`\n（还有 ${result.total - result.items.length} 条未列出，可以把关键词说得更具体）`)
  return clip(out.join(''), budget)
}
