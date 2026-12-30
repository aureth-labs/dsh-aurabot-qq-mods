// 从聊天文字里认出 B 站视频，以及字幕轨 / 文本的小工具。纯函数，不联网。

// BV 号固定 12 位：BV + 10 位大小写字母数字。用户常把前缀写成小写，这里把前缀统一成 BV。
const BV_RE = /\bBV[0-9A-Za-z]{10}\b/i
const AV_RE = /\bav(\d{3,})\b/i
// 短链：b23.tv（常见）和 bili2233.cn（分享面板偶尔用）。带不带 https:// 都认。
const SHORT_RE = /\b(?:https?:\/\/)?(?:b23\.tv|bili2233\.cn)\/[0-9A-Za-z]+/i
const URL_RE = /https?:\/\/[^\s<>"'`]+/gi

function normalizeShort(raw) {
  const text = String(raw || '').trim()
  if (/^https?:\/\//i.test(text)) return text.replace(/^http:\/\//i, 'https://')
  return 'https://' + text
}

const BILI_HOSTS = ['bilibili.com', 'b23.tv', 'bili2233.cn']
const isBiliHost = (host) => {
  const h = String(host || '').toLowerCase()
  return BILI_HOSTS.some((allowed) => h === allowed || h.endsWith('.' + allowed))
}

/** 链接里的 ?p=N（分P）。没写协议、只贴 bilibili.com/... 的也认；别的域名的 p 不算。 */
export function extractPage(input) {
  const text = String(input ?? '')
  for (const match of text.matchAll(URL_RE)) {
    const raw = match[0].replace(/[),.;!?，。；！？、]+$/, '')
    try {
      const url = new URL(raw)
      if (!isBiliHost(url.hostname)) continue
      const page = Number(url.searchParams.get('p'))
      if (Number.isInteger(page) && page > 0) return page
    } catch {
      // 不是合法网址，继续找下一个
    }
  }
  const bare = text.match(/bilibili\.com\/[^\s]*?[?&]p=(\d+)/i)
  return bare ? Number(bare[1]) || 1 : 1
}

/**
 * 从一段文字里认出第一个 B 站视频。
 * 返回 { kind: 'bvid', bvid, page } / { kind: 'aid', aid, page } / { kind: 'short', url, page }，认不出返回 null。
 */
export function extractVideoRef(input) {
  const text = String(input ?? '')
  const page = extractPage(text)
  const short = text.match(SHORT_RE)
  if (short) return { kind: 'short', url: normalizeShort(short[0]), page }
  const bv = text.match(BV_RE)
  if (bv) return { kind: 'bvid', bvid: 'BV' + bv[0].slice(2), page }
  const av = text.match(AV_RE)
  if (av) return { kind: 'aid', aid: av[1], page }
  return null
}

// 自动挑字幕时的优先级：人工 CC 中文 > AI 中文原文 > 英文 > 日文 > 韩文。
const AUTO_ORDER = [
  'zh-hans', 'zh-cn', 'zh', 'zh-hant', 'zh-tw', 'zh-hk', 'zh-sg',
  'ai-zh', 'en', 'en-us', 'en-gb', 'ai-en',
  'ja', 'ja-jp', 'ai-ja', 'ko', 'ko-kr', 'ai-ko',
]

const lanOf = (track) => String(track?.lan || '').toLowerCase()

function autoRank(track) {
  const index = AUTO_ORDER.indexOf(lanOf(track))
  return index < 0 ? AUTO_ORDER.length : index
}

/**
 * 从字幕轨列表里挑一条。
 * prefer：zh（默认）/ en / auto，也可以是具体语言代码（如 ja、zh-CN）或语言名（如 中文）。
 */
export function pickSubtitleTrack(tracks, prefer = 'zh') {
  const list = (Array.isArray(tracks) ? tracks : []).filter((t) => t && typeof t.subtitle_url === 'string' && t.subtitle_url)
  if (!list.length) return null
  const p = String(prefer || 'zh').toLowerCase()
  if (p === 'auto') return [...list].sort((a, b) => autoRank(a) - autoRank(b))[0]

  const score = (track) => {
    const lan = lanOf(track)
    const isAi = lan.startsWith('ai-')
    const bare = isAi ? lan.slice(3) : lan
    if (lan === p) return 0
    if (!isAi && bare === p) return 1
    if (!isAi && bare.startsWith(p + '-')) return 2
    if (lan === 'ai-' + p) return 3
    if (lan.startsWith('ai-' + p + '-')) return 4
    if (lan.startsWith(p)) return 5
    if (String(track.lan_doc || '').toLowerCase().includes(p)) return 6
    return 99
  }

  const ranked = list
    .map((track, index) => ({ track, index, score: score(track) }))
    .filter((item) => item.score < 99)
    .sort((a, b) => a.score - b.score || autoRank(a.track) - autoRank(b.track) || a.index - b.index)
  if (ranked.length) return ranked[0].track
  // 一条都对不上：按自动优先级兜底，别让「语言偏好」把唯一可用的字幕弄丢。
  return [...list].sort((a, b) => autoRank(a) - autoRank(b))[0]
}

/** 字幕段（接口的 body 数组）→ 纯文字，一句一行。 */
export function subtitleText(segments) {
  return (Array.isArray(segments) ? segments : [])
    .map((segment) => String(segment?.content ?? '').replace(/\r\n?/g, '\n').trim())
    .filter(Boolean)
    .join('\n')
}

/** 把字幕字段规整成 { from, to, content }，丢掉空句。 */
export function normalizeSegments(raw) {
  const list = Array.isArray(raw) ? raw : []
  return list
    .map((segment) => ({
      from: Number(segment?.from) || 0,
      to: Number(segment?.to) || 0,
      content: String(segment?.content ?? '').replace(/\r\n?/g, '\n'),
    }))
    .filter((segment) => segment.content.trim())
}

/** 按字符（不是 UTF-16 码元）截取字幕，返回是否还有后续。 */
export function clipText(text, { offset = 0, limit = 6000 } = {}) {
  const chars = Array.from(String(text ?? ''))
  const total = chars.length
  const start = Math.min(Math.max(Math.trunc(Number(offset)) || 0, 0), total)
  const max = Math.max(0, Math.trunc(Number(limit)) || 0)
  const end = Math.min(total, start + max)
  return { text: chars.slice(start, end).join(''), start, end, total, hasMore: end < total }
}

/** 只返回给调用方看的字幕轨信息，别把带 auth_key 的 subtitle_url 传出去。 */
export function publicTrack(track) {
  if (!track) return null
  const lan = String(track.lan || '')
  return { lan, lanDoc: String(track.lan_doc || track.lan || ''), ai: lan.startsWith('ai-') }
}
