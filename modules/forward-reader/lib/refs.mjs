// 从一条收到的消息里找出「合并转发」，统一成 { id } 或 { nodes } 两种形状。
//
// 各协议端给的字段名不统一（id / res_id / forward_id），有的网关干脆把节点
// 直接塞进消息段里（type: 'node'，常见于 NapCat 的 forward 段 content），
// 所以这里把「要不要再拉一次」的信息保留下来，拉取交给 gateway。

const ID_KEYS = ['id', 'res_id', 'forward_id']

const idOf = (data) => {
  for (const key of ID_KEYS) {
    const value = data?.[key]
    if (value !== undefined && value !== null && String(value) !== '') return String(value)
  }
  return ''
}

const nodeListOf = (value) => {
  if (Array.isArray(value)) return value.filter((n) => n && typeof n === 'object')
  if (value && typeof value === 'object') return [value]
  return []
}

/** 节点长这样：{ sender: { user_id, nickname }, message|content: [消息段] }。 */
const isNodeLike = (value) => Boolean(
  value && typeof value === 'object' && (value.sender || 'message' in value || 'content' in value) &&
  !('id' in value) && !('res_id' in value),
)

/** 一个消息段 → 转发引用；不是转发就返回 null。 */
export function refOfSegment(seg) {
  if (!seg || typeof seg !== 'object') return null
  const data = seg.data || {}

  if (seg.type === 'forward') {
    const inline = nodeListOf(data.content ?? data.messages)
    if (inline.length) return { nodes: inline }
    const id = idOf(data)
    return id ? { id } : null
  }

  if (seg.type === 'node') {
    // 网关把节点本身当消息段发过来：内容已经在手上，不用再拉。
    const segments = data.content ?? data.message
    if (Array.isArray(segments) || typeof segments === 'string') {
      return {
        nodes: [{
          sender: { user_id: data.user_id, nickname: data.nickname, card: data.card },
          message: segments,
          time: data.time,
        }],
      }
    }
    const id = idOf(data)
    return id ? { id } : null
  }

  return null
}

/** 插件给的 msg.forwards 可能是字符串、引用对象，也可能已经是节点。 */
export function refOfEntry(entry) {
  if (entry === null || entry === undefined) return null
  if (typeof entry === 'string' || typeof entry === 'number') {
    const id = String(entry)
    return id ? { id } : null
  }
  if (typeof entry !== 'object') return null
  if (isNodeLike(entry)) return { nodes: [entry] }

  const inline = nodeListOf(entry.nodes ?? entry.messages)
  const id = idOf(entry)
  if (inline.length) return id ? { id, nodes: inline } : { nodes: inline }
  return id ? { id } : null
}

/** 一条收到的消息里所有合并转发，按出现顺序去重。 */
export function refsOfMessage(msg) {
  const raw = []
  const segments = msg?.raw?.message
  if (Array.isArray(segments)) for (const seg of segments) raw.push(refOfSegment(seg))
  if (Array.isArray(msg?.forwards)) for (const entry of msg.forwards) raw.push(refOfEntry(entry))

  const out = []
  const seen = new Set()
  for (const ref of raw) {
    if (!ref) continue
    if (ref.id) {
      const key = `id:${ref.id}`
      if (seen.has(key)) continue
      seen.add(key)
    }
    out.push(ref)
  }
  return out
}

/** 拉取用的 ID：引用里能拿到的那个。 */
export function fetchIdOf(ref) {
  return ref && typeof ref === 'object' ? String(ref.id || '') : ''
}
