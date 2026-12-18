// 表情语义解读的纯逻辑：提示词构造、解读解析、缓存判定、检索。
//
// 全部是纯函数，不碰 api、不联网，方便单测。
//
// 起因（主人的原话）：
//   「你知道你发的这个表情包是什么意思吗」—— 她答不上来。
//   表情库里只有「名字 + 情绪标签」，没有「这个梗是什么、为什么好笑、什么场合用」。
//   名字是视觉模型起的（「委屈巴巴的小猫」），但那不是语义。

/** 解读文本的字数上限，超了截断（防止一条解读吃掉太多上下文）。 */
export const MAX_READING_CHARS = 400

/** 缓存有效期：解读是稳定的，缓存 30 天足够。 */
export const TTL_MS = 30 * 24 * 3600_000

/**
 * 构造「让视觉模型解读表情」的提示词。
 *
 * 刻意问五个具体问题，而不是「描述这张图」：
 * 描述会得到「一只猫」，解读要的是「这个表情在表达什么、什么时候用」。
 */
export function readingPrompt({ name = '', tags = [], hint = '' } = {}) {
  const known = []
  if (name) known.push(`现有的名字是「${name}」`)
  if (Array.isArray(tags) && tags.length) known.push(`标签是 ${tags.join('、')}`)
  const context = known.length ? `（${known.join('，')}）` : ''
  return [
    `请解读这个 QQ 表情包${context}。`,
    '',
    '回答这五件事，每条一句，不要复述画面：',
    '1. 画面里是什么（一句话，具体到动作/表情/文字）',
    '2. 图上的文字（有就照抄，没有就写「无」）',
    '3. 它在表达什么情绪或态度',
    '4. 什么场合适合发（举一个具体的聊天场景）',
    '5. 有没有梗或出处（不确定就写「不确定」，别编）',
    '',
    hint ? `补充线索：${hint}` : '',
    '',
    '要求：总长不超过 200 字，口语，不要「这张图展示了」这种开头。',
  ].filter(Boolean).join('\n')
}

/**
 * 解析模型返回的解读文本。
 *
 * 不要求模型严格按 1-5 编号，所以做宽松解析：
 *   · 有编号就按编号拆
 *   · 没有编号就整段当解读
 * 无论如何都截断到 MAX_READING_CHARS。
 */
export function parseReading(text) {
  const raw = String(text || '').trim()
  if (!raw) return { ok: false, reading: '', parts: {} }

  // 去掉常见的客套开头
  const cleaned = raw
    .replace(/^(好的|收到)[，,。]\s*/i, '')
    .replace(/^(这张图|这幅图|这个表情包?)(展示|显示|描绘)了?/, '')
    .trim()

  const parts = {}
  // 匹配 1. / 1、 / 1） 这种编号
  const lines = cleaned.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  const labels = ['scene', 'text', 'emotion', 'usage', 'origin']
  let matched = 0
  for (const line of lines) {
    const m = /^([1-5１-５])[.、)）:：]\s*(.+)$/.exec(line)
    if (m) {
      const idx = Number(m[1].replace(/[１-５]/, (c) => String(c.charCodeAt(0) - 0xFF10))) - 1
      if (idx >= 0 && idx < labels.length) {
        parts[labels[idx]] = m[2].trim()
        matched++
      }
    }
  }

  const reading = cleaned.slice(0, MAX_READING_CHARS).trim()
  return { ok: true, reading, parts, structured: matched >= 3 }
}

/**
 * 判断一条缓存的解读还能不能用。
 *
 * 三个条件：有内容、没过期、图片没变（md5 一致）。
 */
export function cacheUsable(entry, { md5 = '', now = Date.now() } = {}) {
  if (!entry || typeof entry !== 'object') return false
  // 主动跳过的（图太小/格式认不出）：也算「处理过了」，别再反复重试
  if (entry.skipped === true) return true
  if (!String(entry.reading || '').trim()) return false
  if (md5 && entry.md5 && entry.md5 !== md5) return false
  const at = Number(entry.at) || 0
  if (!at) return false
  if (now - at > TTL_MS) return false
  return true
}

/**
 * 检索：按名字、标签、解读正文匹配。
 *
 * @param {Array} items 表情库条目 [{md5,name,tags,reading}]
 * @param {string} query
 * @returns {Array} 命中的条目（按相关度）
 */
export function search(items, query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return []
  const tokens = q.split(/[\s,，。、]+/).filter((x) => x.length >= 1)
  const scored = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue
    let score = 0
    const name = String(it.name || '').toLowerCase()
    const reading = String(it.reading || '').toLowerCase()
    const tags = (it.tags || []).join(' ').toLowerCase()
    for (const t of tokens) {
      if (name.includes(t)) score += 4
      if (tags.includes(t)) score += 2
      if (reading.includes(t)) score += 1
    }
    if (score > 0) scored.push({ item: it, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.map((x) => x.item)
}

/** 一条表情 → 一段给人看的解读文字。 */
export function render(item) {
  if (!item) return ''
  const head = [item.name || '（未命名）', (item.tags || []).length ? `#${(item.tags || []).join(' #')}` : ''].filter(Boolean).join(' ')
  const body = String(item.reading || '').trim()
  return body ? `${head}\n${body}` : `${head}\n（还没解读过）`
}

/** 解读质量自检：太短、纯画面描述、明显空话都算不合格。 */
export function looksThin(reading) {
  const s = String(reading || '').trim()
  if (s.length < 30) return { thin: true, reason: '太短，说不出什么' }
  if (/^(这张|这幅|这个)(图|表情包?)(展示|显示|描绘)了?/.test(s)) {
    return { thin: true, reason: '只是在描述画面' }
  }
  if (/(无法|不能)(确定|判断|识别)/.test(s) && s.length < 60) {
    return { thin: true, reason: '模型没看懂' }
  }
  return { thin: false }
}

/** 今天日期键。 */
export function dayKey(at = Date.now()) {
  const d = new Date(at)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
