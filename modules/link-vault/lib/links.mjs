// 链接库的纯逻辑：URL 识别、平台归一、时长提取、去重键、检索打分。
//
// 全部是纯函数，不读写文件、不碰 api，方便单测。
//
// 设计要点（来自主人的实际痛点）：
//   他发过一条 4 分 41 秒的视频，她只记了标题，七天后想找找不到。
//   所以「存的时候」要把 URL、标题、时长一起留下；
//   「找的时候」要能靠任意碎片（标题片段、时长、作者、平台）命中。

/** 认得的主流平台。顺序有意义：先匹配更具体的。 */
const PLATFORMS = [
  { id: 'bili', name: 'B站', hosts: ['bilibili.com', 'b23.tv', 'bili2233.cn'] },
  { id: 'douyin', name: '抖音', hosts: ['douyin.com', 'iesdouyin.com', 'v.douyin.com'] },
  { id: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtu.be'] },
  { id: 'zhihu', name: '知乎', hosts: ['zhihu.com'] },
  { id: 'weibo', name: '微博', hosts: ['weibo.com', 'weibo.cn'] },
  { id: 'xhs', name: '小红书', hosts: ['xiaohongshu.com', 'xhslink.com'] },
  { id: 'tieba', name: '贴吧', hosts: ['tieba.baidu.com'] },
  { id: 'github', name: 'GitHub', hosts: ['github.com'] },
]

/** 一条消息里可能出现的 URL。排除掉图片/表情这类非「内容」链接。 */
const URL_RE = /https?:\/\/[^\s<>"'）)】\]，,。；;！!？?]+/gi

/** 这些后缀的 URL 不当成「看到的内容」，多半是图片资源。 */
const ASSET_RE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|mp3|wav|m4a|amr|silk)(\?|$)/i

/**
 * 从一段文字里抽出所有 URL。
 * @returns {string[]} 去重后的 URL（保持出现顺序）
 */
export function extractUrls(text) {
  const s = String(text || '')
  const out = []
  const seen = new Set()
  for (const m of s.matchAll(URL_RE)) {
    let u = m[0].replace(/[.,;:!?]+$/, '')
    if (ASSET_RE.test(u)) continue
    if (seen.has(u)) continue
    seen.add(u)
    out.push(u)
  }
  return out
}

/** 从文字里抽 BV 号（没带链接也算，很多人只发 BV 号）。 */
export function extractBvid(text) {
  const m = /(BV[0-9A-Za-z]{10})/.exec(String(text || ''))
  return m ? m[1] : ''
}

/**
 * URL → 平台。
 * @returns {{ id: string, name: string } | null}
 */
export function platformOf(url) {
  let host = ''
  try {
    host = new URL(String(url)).hostname.toLowerCase()
  } catch {
    return null
  }
  for (const p of PLATFORMS) {
    if (p.hosts.some((h) => host === h || host.endsWith('.' + h))) return { id: p.id, name: p.name }
  }
  return { id: 'web', name: '网页' }
}

/**
 * 从文字里找「时长」。支持这几种写法：
 *   4:41 / 04:41 / 1:04:41
 *   4分41秒 / 4 分 41 秒 / 四分四十一秒（中文数字也认）
 *   281秒
 * @returns {{ text: string, seconds: number } | null}  text 是归一后的 '4:41'
 */
export function extractDuration(text) {
  const s = String(text || '')
  if (!s) return null

  // 1) mm:ss 或 h:mm:ss
  const clock = /(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d)/.exec(s)
  if (clock) {
    const a = Number(clock[1])
    const b = Number(clock[2])
    const c = clock[3] !== undefined ? Number(clock[3]) : null
    const seconds = c === null ? a * 60 + b : a * 3600 + b * 60 + c
    if (seconds > 0 && seconds < 86400) {
      return { text: clock[0], seconds }
    }
  }

  // 2) X分Y秒
  const ms = /(\d{1,3})\s*分\s*(\d{1,2})\s*秒/.exec(s)
  if (ms) {
    const seconds = Number(ms[1]) * 60 + Number(ms[2])
    return { text: `${Number(ms[1])}:${String(Number(ms[2])).padStart(2, '0')}`, seconds }
  }

  // 3) 中文数字：四分四十一秒
  const cn = /([一二三四五六七八九十百零两]+)\s*分\s*([一二三四五六七八九十百零两]+)\s*秒/.exec(s)
  if (cn) {
    const m = cnToNum(cn[1])
    const sec = cnToNum(cn[2])
    if (m > 0 && sec >= 0 && sec < 60) {
      return { text: `${m}:${String(sec).padStart(2, '0')}`, seconds: m * 60 + sec }
    }
  }

  // 4) 纯秒数
  const only = /(\d{2,5})\s*秒/.exec(s)
  if (only) {
    const seconds = Number(only[1])
    if (seconds > 0 && seconds < 86400) {
      const m = Math.floor(seconds / 60)
      const sec = seconds % 60
      return { text: `${m}:${String(sec).padStart(2, '0')}`, seconds }
    }
  }

  return null
}

/** 中文数字 → 数字（够用到 99 就够，时长不会更大）。 */
export function cnToNum(str) {
  const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  const s = String(str || '')
  if (!s) return 0
  // 纯数字字符
  if (/^\d+$/.test(s)) return Number(s)
  let total = 0
  let cur = 0
  for (const ch of s) {
    if (ch === '十') {
      total += (cur || 1) * 10
      cur = 0
    } else if (ch === '百') {
      total += (cur || 1) * 100
      cur = 0
    } else if (ch in digits) {
      cur = digits[ch]
    }
  }
  return total + cur
}

/** 秒数 → '4:41'。 */
export function formatDuration(seconds) {
  const n = Math.max(0, Math.round(Number(seconds) || 0))
  const h = Math.floor(n / 3600)
  const m = Math.floor((n % 3600) / 60)
  const s = n % 60
  const mm = h ? String(m).padStart(2, '0') : String(m)
  return h ? `${h}:${mm}:${String(s).padStart(2, '0')}` : `${mm}:${String(s).padStart(2, '0')}`
}

/**
 * 去重键：同一条内容不管存几次，只留一条。
 *
 * B站优先用 BV 号（长短链都归到同一个 BV）；
 * 其他平台去掉 query 和末尾斜杠后比；实在取不到就退化成整个 URL。
 */
export function dedupeKey(url, extra = {}) {
  const u = String(url || '').trim()
  if (extra.bvid) return `bili:${extra.bvid}`
  const bv = /(BV[0-9A-Za-z]{10})/.exec(u)
  if (bv) return `bili:${bv[1]}`
  try {
    const parsed = new URL(u)
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    let path = parsed.pathname.replace(/\/+$/, '')
    // 抖音短链的 path 才是关键，保留
    return `${host}${path}`.toLowerCase()
  } catch {
    return u.toLowerCase()
  }
}

/** 一条记录要不要合并（同 key 就合并）。 */
export function shouldMerge(a, b) {
  if (!a || !b) return false
  return dedupeKey(a.url, a) === dedupeKey(b.url, b)
}

/**
 * 合并两条同源记录：新的覆盖旧的，但保留旧的 note（如果新的没写）。
 */
export function mergeRecords(oldRec, newRec) {
  if (!oldRec) return newRec
  if (!newRec) return oldRec
  const note = String(newRec.note || '').trim() || String(oldRec.note || '').trim()
  const title = String(newRec.title || '').trim() || String(oldRec.title || '').trim()
  const duration = newRec.duration || oldRec.duration || ''
  const tags = [...new Set([...(oldRec.tags || []), ...(newRec.tags || [])])]
  const sources = [...new Set([...(oldRec.sources || [oldRec.source]).filter(Boolean), ...(newRec.sources || [newRec.source]).filter(Boolean)])]
  return {
    ...oldRec,
    ...newRec,
    title,
    note,
    duration,
    tags,
    sources,
    firstAt: oldRec.firstAt || oldRec.at || newRec.at,
    at: Math.max(Number(oldRec.at) || 0, Number(newRec.at) || 0),
  }
}

/**
 * 检索打分。查询词和记录的各字段比对，命中越多分越高。
 *
 * 字段权重：标题 3、备注 2、时长 3（时长是精确特征）、作者 2、平台名 1、URL 1。
 * 时长特殊处理：查询里有「4:41」或「4分41秒」时，直接和记录的 seconds 比，命中给高分。
 *
 * @returns {number} 0 表示不匹配
 */
export function score(rec, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return 0
  if (!rec) return 0

  let total = 0

  // 时长精确匹配（最强特征）
  const qd = extractDuration(q)
  if (qd && rec.seconds) {
    if (Math.abs(qd.seconds - rec.seconds) <= 1) total += 10
  }

  // 分词：按空白切，中文再按 2 字滑窗补
  const tokens = new Set()
  for (const t of q.split(/[\s,，。、]+/)) {
    const s = t.trim()
    if (s.length >= 2) tokens.add(s)
  }
  if (tokens.size === 0 && q.length >= 2) tokens.add(q)

  const fields = [
    { text: String(rec.title || ''), w: 3 },
    { text: String(rec.note || ''), w: 2 },
    { text: String(rec.author || ''), w: 2 },
    { text: String(rec.platformName || rec.platform || ''), w: 1 },
    { text: String(rec.url || ''), w: 1 },
    { text: (rec.tags || []).join(' '), w: 1 },
  ]

  for (const tok of tokens) {
    for (const f of fields) {
      if (!f.text) continue
      if (f.text.toLowerCase().includes(tok)) total += f.w
    }
  }

  // 整串直接命中标题，加分
  if (rec.title && String(rec.title).toLowerCase().includes(q)) total += 5

  return total
}

/** 按相关度排序（同分按时间新的在前）。 */
export function rank(records, query, limit = 5) {
  const scored = []
  for (const r of Array.isArray(records) ? records : []) {
    const s = score(r, query)
    if (s > 0) scored.push({ rec: r, s })
  }
  scored.sort((a, b) => (b.s - a.s) || ((Number(b.rec.at) || 0) - (Number(a.rec.at) || 0)))
  return scored.slice(0, Math.max(1, limit)).map((x) => x.rec)
}

/** 一条记录 → 一行给人看的文字。 */
export function render(rec) {
  const parts = []
  parts.push(rec.title ? `《${rec.title}》` : '（无标题）')
  if (rec.duration) parts.push(rec.duration)
  if (rec.platformName || rec.platform) parts.push(rec.platformName || rec.platform)
  if (rec.author) parts.push(`by ${rec.author}`)
  const head = parts.join(' · ')
  const note = rec.note ? `\n  ${rec.note}` : ''
  return `${head}\n  ${rec.url}${note}`
}
