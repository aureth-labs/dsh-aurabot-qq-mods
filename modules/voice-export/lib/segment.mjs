// 纯函数：切句、估时长、拼 MP3。都不联网、不碰文件，方便直接测。

/** 中文一口气念，大约每秒 4.2 个字（语速偏慢的温柔调子） */
export const DEFAULT_CHARS_PER_SECOND = 4.2

/** 一句话最长多少字：太长了她会喘不上气，太短了一句句拼着生硬 */
export const DEFAULT_MAX_CHARS = 90

/** 段与段之间留多久空（毫秒），只在有 ffmpeg 时才真的插进去 */
export const DEFAULT_GAP_MS = 300

/** 一句话结束的标点：在这些地方断开最自然 */
const SENTENCE_END = /[。！？!?…；;\n]/

/** 逗号一类：实在切不开再在这里断 */
const SOFT_END = /[，,、：:）)」』"]/

/**
 * 把长文本切成一段一段。
 * 先按句子切，句子太长再按逗号切，还长就硬切。
 * 空段和纯空白的丢掉。
 */
export function splitText(text, maxChars = DEFAULT_MAX_CHARS) {
  const limit = Math.max(20, Number(maxChars) || DEFAULT_MAX_CHARS)
  const raw = String(text ?? '').replace(/\r\n?/g, '\n').trim()
  if (!raw) return []

  const out = []
  let buf = ''

  const push = () => {
    const s = buf.trim()
    if (s) out.push(s)
    buf = ''
  }

  for (const ch of raw) {
    buf += ch
    if (SENTENCE_END.test(ch)) {
      if (buf.trim().length >= limit) {
        // 这一句本来就够长，直接成段
        push()
      } else {
        // 短句先攒着，等下句一起，听起来才连贯
        const joined = out.length ? out[out.length - 1] : ''
        if (joined && joined.length + buf.trim().length <= limit) {
          out[out.length - 1] = joined + buf.trim()
          buf = ''
        } else if (buf.trim().length >= limit * 0.5) {
          push()
        }
      }
    }
    if (buf.length >= limit * 2) {
      // 一路没有标点的长串：找最后一个逗号断开
      let cut = -1
      for (let i = buf.length - 1; i > 0; i--) {
        if (SOFT_END.test(buf[i])) {
          cut = i + 1
          break
        }
      }
      if (cut <= 0) cut = limit
      const head = buf.slice(0, cut).trim()
      if (head) out.push(head)
      buf = buf.slice(cut)
    }
  }
  push()

  // 最后再兜一次：超过 1.6 倍上限的，硬切成几段
  return out.flatMap((s) => {
    if (s.length <= limit * 1.6) return [s]
    const parts = []
    for (let i = 0; i < s.length; i += limit) parts.push(s.slice(i, i + limit).trim())
    return parts.filter(Boolean)
  })
}

/** 估一段文字念出来大概几秒 */
export function estimateSeconds(text, charsPerSecond = DEFAULT_CHARS_PER_SECOND) {
  const chars = String(text ?? '').replace(/\s+/g, '').length
  if (!chars) return 0
  const rate = Number(charsPerSecond) > 0 ? Number(charsPerSecond) : DEFAULT_CHARS_PER_SECOND
  return chars / rate
}

/**
 * 凑够目标时长：文本不够就把句子循环着再说一遍，
 * 直到估算时长够，或者超过安全上限（防手滑传个 999 分钟）。
 * 返回真正要合成的句子列表。
 */
export function planSegments(text, options = {}) {
  const maxChars = Number(options.maxChars) || DEFAULT_MAX_CHARS
  const targetSeconds = Math.max(0, Number(options.targetSeconds) || 0)
  const charsPerSecond = Number(options.charsPerSecond) || DEFAULT_CHARS_PER_SECOND
  const maxSegments = Math.max(1, Number(options.maxSegments) || 400)

  const base = splitText(text, maxChars)
  if (!base.length) return { segments: [], estimatedSeconds: 0, repeated: 0 }

  if (!targetSeconds) {
    const est = base.reduce((n, s) => n + estimateSeconds(s, charsPerSecond), 0)
    return { segments: base, estimatedSeconds: est, repeated: 0 }
  }

  const segments = [...base]
  let total = base.reduce((n, s) => n + estimateSeconds(s, charsPerSecond), 0)
  let repeated = 0

  while (total < targetSeconds && segments.length < maxSegments) {
    let added = false
    for (const s of base) {
      if (total >= targetSeconds || segments.length >= maxSegments) break
      segments.push(s)
      total += estimateSeconds(s, charsPerSecond)
      added = true
    }
    if (!added) break
    repeated++
  }

  return { segments, estimatedSeconds: total, repeated }
}

/** 去掉 MP3 开头的 ID3v2 标签，拼起来才不会在中间夹垃圾 */
export function stripId3(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 10) return buf
  if (buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return buf // 不是 "ID3"
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)
  const end = 10 + size
  return end < buf.length ? buf.subarray(end) : Buffer.alloc(0)
}

/** 几段 MP3 直接拼成一条（同采样率同码率时播放器能一口气放完） */
export function concatMp3(buffers) {
  const parts = (buffers || []).filter((b) => Buffer.isBuffer(b) && b.length > 0).map(stripId3)
  if (!parts.length) return Buffer.alloc(0)
  return Buffer.concat(parts)
}

/** 目标时长（分钟）夹到合理范围，返回秒 */
export function clampMinutes(minutes, { fallbackMinutes = 10, maxMinutes = 30 } = {}) {
  const max = Math.max(1, Number(maxMinutes) || 30)
  const fallback = Math.min(max, Math.max(1, Number(fallbackMinutes) || 10))
  const n = Number(minutes)
  if (!Number.isFinite(n) || n <= 0) return fallback * 60
  return Math.min(max, Math.max(0.5, n)) * 60
}

/** 人类看得懂的时长 */
export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0))
  const m = Math.floor(s / 60)
  const rest = s % 60
  return m ? `${m} 分 ${String(rest).padStart(2, '0')} 秒` : `${rest} 秒`
}
