// 跨来源统一记忆的纯逻辑：读取各来源、归一成统一条目、去重、转记忆事件。
//
// 全部是纯函数，不碰 api、不读写文件，方便单测。
//
// 起因（主人的原话）：
//   「说说、日记、刷视频、自己发的B站分享图分散在不同记忆里互不相通，
//    用户问起时她并不知道这些事。」
//
// 现状：四个来源各写各的库
//   qzone-archive/qzone.json      她说说（29 条）
//   local-diary/index.json        她日记（17 条）
//   bili.json history             B站看过/评过（40 条）
//   douyin.json history           抖音刷过（40 条）
//
// 每个库结构都不一样，检索时也各查各的。所以「昨天写了什么日记」和
// 「昨天刷了什么」在她脑子里是两件互不相干的事。
//
// 这个模块把它们归一成同一种形状，统一写进 memory（kind: 'seen'），
// 并提供跨来源检索。

/** 来源定义：路径 + 怎么把一条记录转成统一形状。 */
export const SOURCES = [
  {
    id: 'qzone',
    label: '说说',
    // 相对 plugins-data/aurabot
    path: 'modules-data/qzone-archive/qzone.json',
    // 从文件里取数组
    pick: (j) => (Array.isArray(j?.items) ? j.items : []),
  },
  {
    id: 'diary',
    label: '日记',
    path: 'modules-data/local-diary/index.json',
    pick: (j) => (Array.isArray(j) ? j : []),
  },
  {
    id: 'bili',
    label: 'B站',
    path: 'bili.json',
    pick: (j) => (Array.isArray(j?.history) ? j.history : []),
  },
  {
    id: 'douyin',
    label: '抖音',
    path: 'douyin.json',
    pick: (j) => (Array.isArray(j?.history) ? j.history : []),
  },
]

/** 只保留这些 kind（其余丢弃，比如纯 like 太轻）。 */
export const KEEP_KINDS = {
  qzone: ['', 'post'], // 说说本身没有 kind 字段
  diary: ['', 'entry'],
  bili: ['watch', 'comment', 'reply', 'shot', 'share'],
  douyin: ['watch', 'comment', 'share'],
}

/**
 * 把一条来源记录归一成统一形状。
 *
 * @param {string} sourceId
 * @param {object} raw
 * @returns {{ at: number, source: string, kind: string, text: string, title: string, meta: object } | null}
 */
export function normalize(sourceId, raw) {
  if (!raw || typeof raw !== 'object') return null
  const at = Number(raw.at) || 0
  if (!at) return null

  if (sourceId === 'qzone') {
    const text = String(raw.text || '').trim()
    if (!text) return null
    return {
      at,
      source: 'qzone',
      kind: 'post',
      // 说说正文可能很长，记忆里截到 300 字
      text: `在空间发了一条说说：${text.slice(0, 300)}`,
      title: text.slice(0, 60),
      meta: {
        platform: 'qzone',
        id: String(raw.tid || '').slice(0, 100),
        title: text.slice(0, 160),
      },
    }
  }

  if (sourceId === 'diary') {
    const day = String(raw.day || '').trim()
    const summary = String(raw.summary || '').trim()
    const mood = String(raw.mood || '').trim()
    if (!day && !summary) return null
    const parts = []
    if (day) parts.push(`${day} 写了日记`)
    if (mood) parts.push(`那天心情：${mood}`)
    if (summary) parts.push(`写的是：${summary.slice(0, 200)}`)
    return {
      at,
      source: 'diary',
      kind: 'entry',
      text: parts.join('，'),
      title: day || summary.slice(0, 40),
      meta: {
        platform: 'diary',
        id: day.slice(0, 100),
        title: (day || summary.slice(0, 60)).slice(0, 160),
      },
    }
  }

  if (sourceId === 'bili') {
    const title = String(raw.title || '').trim()
    if (!title) return null
    const kind = String(raw.kind || '')
    const note = String(raw.text || '').trim()
    const verb = kind === 'reply' ? '回复了' : kind === 'comment' ? '评论了' : kind === 'shot' ? '截了图' : '看了'
    const parts = [`在 B 站${verb}《${title}》`]
    if (note) parts.push(`当时想的：${note.slice(0, 120)}`)
    return {
      at,
      source: 'bili',
      kind,
      text: parts.join('，'),
      title,
      meta: {
        platform: 'bilibili',
        id: String(raw.bvid || '').slice(0, 100),
        title: title.slice(0, 160),
      },
    }
  }

  if (sourceId === 'douyin') {
    const title = String(raw.title || '').trim()
    if (!title) return null
    const kind = String(raw.kind || '')
    const author = String(raw.author || '').trim()
    const note = String(raw.text || '').trim()
    const verb = kind === 'comment' ? '评论了' : kind === 'share' ? '分享了' : '刷到'
    const parts = [`在抖音${verb}《${title}》`]
    if (author) parts.push(`作者是 ${author}`)
    if (note) parts.push(`当时想的：${note.slice(0, 120)}`)
    return {
      at,
      source: 'douyin',
      kind,
      text: parts.join('，'),
      title,
      meta: {
        platform: 'douyin',
        id: String(raw.awemeId || '').slice(0, 100),
        title: title.slice(0, 160),
        author: author.slice(0, 80),
      },
    }
  }

  return null
}

/**
 * 批量归一 + 过滤 + 去重。
 *
 * @param {string} sourceId
 * @param {Array} raws
 * @param {object} o
 * @param {number} o.since 只要这个时间之后的
 * @param {number} o.limit 最多几条
 * @returns {Array}
 */
export function normalizeAll(sourceId, raws, { since = 0, limit = 50 } = {}) {
  const keep = KEEP_KINDS[sourceId] || []
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(raws) ? raws : []) {
    const kind = String(raw?.kind || '')
    if (keep.length && !keep.includes(kind)) continue
    const n = normalize(sourceId, raw)
    if (!n) continue
    if (since && n.at < since) continue
    // 去重键：来源 + id（没 id 就用正文前 40 字）
    const key = `${n.source}\u0000${n.meta.id || n.text.slice(0, 40)}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(n)
  }
  out.sort((a, b) => b.at - a.at)
  return out.slice(0, limit)
}

/**
 * 跨来源检索：按关键词在标题/正文里找。
 *
 * @param {Array} items 已归一的条目
 * @param {string} query
 * @returns {Array}
 */
export function search(items, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return []
  const tokens = q.split(/[\s,，。、]+/).filter(Boolean)
  if (!tokens.length) return []
  const scored = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue
    const hay = `${it.title} ${it.text}`.toLowerCase()
    let score = 0
    for (const t of tokens) {
      if (String(it.title || '').toLowerCase().includes(t)) score += 3
      else if (hay.includes(t)) score += 1
    }
    if (score > 0) scored.push({ item: it, score })
  }
  scored.sort((a, b) => b.score - a.score || (b.item.at || 0) - (a.item.at || 0))
  return scored.map((x) => x.item)
}

/** 按来源分组统计。 */
export function stats(items) {
  const out = {}
  for (const it of Array.isArray(items) ? items : []) {
    const s = String(it?.source || '?')
    out[s] = (out[s] || 0) + 1
  }
  return out
}

/** 游标：取这批里最大的 at。 */
export function nextCursor(items, prev = 0) {
  let max = Number(prev) || 0
  for (const it of Array.isArray(items) ? items : []) {
    const at = Number(it?.at) || 0
    if (at > max) max = at
  }
  return max
}

/** 当天日期键。 */
export function dayKey(at = Date.now()) {
  const d = new Date(at)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
