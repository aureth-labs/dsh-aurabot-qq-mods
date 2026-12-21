// 只从公开的 OneBot 消息 / get_msg 返回值里取 video 段，不扫描磁盘，也不接受用户直接提供 URL。

const MAX_DEPTH = 5

export function decodeCq(value) {
  return String(value ?? '')
    .replace(/&#44;/g, ',').replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&#38;/g, '&')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\\([\\,[\]])/g, '$1')
}

export function parseCqVideoSegments(text) {
  const out = []
  const re = /\[CQ:video((?:,[^\]]*)?)\]/g
  for (const match of String(text ?? '').matchAll(re)) {
    const data = Object.create(null)
    const kv = /(?:^|,)([A-Za-z0-9_.-]+)=((?:\\.|[^,])*)/g
    for (const part of match[1].matchAll(kv)) data[part[1]] = decodeCq(part[2])
    out.push({ type: 'video', data: { ...data } })
  }
  return out
}

function segmentsFrom(input, depth = 0, seen = new WeakSet()) {
  if (depth > MAX_DEPTH || input == null) return []
  if (Array.isArray(input)) return input.filter((part) => part && typeof part === 'object' && !Array.isArray(part))
  if (typeof input === 'string') return parseCqVideoSegments(input)
  if (typeof input !== 'object') return []
  if (seen.has(input)) return []
  seen.add(input)
  if (Array.isArray(input.message)) return segmentsFrom(input.message, depth + 1, seen)
  if (typeof input.message === 'string') return parseCqVideoSegments(input.message)
  if (input.message && typeof input.message === 'object') return segmentsFrom(input.message, depth + 1, seen)
  if (input.data && typeof input.data === 'object') return segmentsFrom(input.data, depth + 1, seen)
  if (Array.isArray(input.segments)) return segmentsFrom(input.segments, depth + 1, seen)
  return []
}

/** @param {unknown} payload 原始 OneBot 事件或 get_msg 返回值 */
export function extractVideoSegments(payload) {
  return segmentsFrom(payload)
    .filter((segment) => segment?.type === 'video')
    .map((segment) => ({ type: 'video', data: segment.data && typeof segment.data === 'object' ? segment.data : {} }))
}

/** @param {unknown} payload */
export function extractVideoData(payload) {
  return extractVideoSegments(payload).map((segment) => segment.data)
}

const URL_KEYS = ['url', 'file', 'path', 'media']

/** 从 video 段数据里提取可用的 http(s) 地址；真正的安全校验在下载器里。 */
export function videoUrls(data) {
  const out = []
  if (!data || typeof data !== 'object') return out
  for (const key of URL_KEYS) {
    const raw = typeof data[key] === 'string' ? decodeCq(data[key]).trim() : ''
    if (/^https?:\/\//i.test(raw) && !out.includes(raw)) out.push(raw)
  }
  return out
}

/** get_msg 的 message_id 参数尽量保持数字类型，但避免把超大 ID 丢掉精度。 */
export function messageIdParam(value) {
  const text = String(value ?? '').trim()
  if (/^\d{1,16}$/.test(text) && Number.isSafeInteger(Number(text))) return Number(text)
  return text
}

export function listVideoUrlsFromMessage(payload) {
  const out = []
  for (const data of extractVideoData(payload)) {
    for (const url of videoUrls(data)) if (!out.includes(url)) out.push(url)
  }
  return out
}

/** 判断一条消息除了视频占位符之外是否还有用户文字（@ 自己的部分已被宿主从 text 移除）。 */
export function isVideoOnlyText(text) {
  return !String(text ?? '').replace(/\[视频\]/g, '').replace(/\s+/g, '')
}

