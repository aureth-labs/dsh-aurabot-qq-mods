// 「补一句」的纯逻辑：判断该不该补、补什么、怎么不烦人。
//
// 全部是纯函数，不碰 api、不联网，方便单测。
//
// 起因（主人的原话）：
//   「不会主动按照意思发消息，只有被叫到才回，像个被动应答的机器人。」
//
// 查了 purpose 引擎的状态：连续三天 lastOutcome = silent。
// 根因不在引擎不跑，而在它的提示词里有一句：
//   「如果翻完这些真的没有想说的，不要硬发：写【目的】无、【状态】跳过，然后结束回合。」
// 模型很听话，天天跳过。
//
// 所以这个模块不是重写引擎，而是在它沉默之后补一句：
// 用更宽的标准判断「有没有话说」，并且自己算什么时候能补。

/** 每天最多补几条（默认 3，别烦人）。 */
export const DEFAULT_DAILY = 3

/** 两条之间至少隔多久（默认 90 分钟）。 */
export const MIN_GAP_MS = 90 * 60_000

/**
 * 同一聊天里两条消息的最小间隔（默认 3 秒）。
 *
 * 踩过的坑：2026-12-04 19:23 那次 8 秒内连发三条长私聊，网关全返回成功，
 * 但对方一条都没收到 —— 腾讯侧静默风控，插件这一层看不见。
 * 13:40 那批密度也高但到了，说明是概率问题；加个间隔能降低触发率。
 */
export const SEND_GAP_MS = 3_000

/** 多久没聊天才算「冷场」，值得主动说一句（默认 2 小时）。 */
export const DEFAULT_IDLE_MS = 2 * 3600_000

/**
 * 判断现在该不该补一句。
 *
 * 这是整个模块的核心。和 purpose 引擎的区别：
 *   purpose 问「有没有一个明确的、值得说的目的」
 *   这个模块问「有没有话可说」—— 门槛低得多
 *
 * @param {object} o
 * @param {number} o.now
 * @param {number} o.lastChatAt       最后一次任何聊天
 * @param {number} o.lastOwnerChatAt  主人最后一次说话
 * @param {number} o.lastProactiveAt  她最后一次主动发（purpose 或本模块）
 * @param {number} o.countToday       今天已经补了几条
 * @param {number} o.daily            每日上限
 * @param {number} o.idleMs           多久没聊算冷场
 * @param {number} o.minGapMs         两条之间的最小间隔
 * @param {number|string} o.awakeFrom 醒着开始（小时）
 * @param {number|string} o.awakeTo   醒着结束（小时）
 * @param {boolean} o.muted           当前私聊被静音
 * @param {boolean} o.enabled         插件总开关
 * @param {boolean} o.purposeSilent   purpose 引擎这一轮是不是判了沉默
 * @returns {{ ok: boolean, reason: string, nextAt?: number }}
 */
export function shouldSpeak(o = {}) {
  const now = num(o.now, Date.now())
  const daily = Math.max(0, num(o.daily, DEFAULT_DAILY))
  const countToday = Math.max(0, num(o.countToday, 0))
  const idleMs = Math.max(0, num(o.idleMs, DEFAULT_IDLE_MS))
  const minGapMs = Math.max(0, num(o.minGapMs, MIN_GAP_MS))

  if (o.enabled === false) return { ok: false, reason: '插件关着' }
  if (o.muted) return { ok: false, reason: '当前私聊被静音' }
  if (daily === 0) return { ok: false, reason: '每日上限设成了 0' }
  if (countToday >= daily) return { ok: false, reason: `今天已经补了 ${countToday} 条，够了` }

  // 安静时段
  const quiet = quietWindowOf(o.awakeFrom, o.awakeTo)
  if (!quiet.full && inQuiet(now, quiet.startHour, quiet.endHour)) {
    return { ok: false, reason: `现在是安静时段 ${quiet.start}–${quiet.end}`, nextAt: nextHourAt(now, quiet.endHour) }
  }

  const lastChatAt = num(o.lastChatAt, 0)
  const lastProactiveAt = num(o.lastProactiveAt, 0)

  // 刚主动过：等够间隔
  if (lastProactiveAt && now - lastProactiveAt < minGapMs) {
    return { ok: false, reason: `刚主动过 ${fmtDur(now - lastProactiveAt)}前`, nextAt: lastProactiveAt + minGapMs }
  }

  // 正在聊：不插嘴
  if (lastChatAt && now - lastChatAt < idleMs) {
    return { ok: false, reason: `刚聊过 ${fmtDur(now - lastChatAt)}前，不用补`, nextAt: lastChatAt + idleMs }
  }

  // 到这儿说明：没在聊、没刚主动过、不在安静时段、额度还有
  const why = []
  if (!lastChatAt) why.push('今天还没聊过')
  else why.push(`已经 ${fmtDur(now - lastChatAt)}没说话了`)
  if (o.purposeSilent) why.push('目的引擎这轮跳过了')
  return { ok: true, reason: why.join('，') }
}

/**
 * 构造「补一句」的提示词。
 *
 * 关键差异：不要求「有一个明确目的」，只要求「有点话想说」。
 * 而且给了具体的话头来源，避免模型空想。
 */
export function speakPrompt({ ownerName = '主人', idleText = '', lastOwnerText = '', recentTopics = [], memories = [], now = Date.now() } = {}) {
  const hour = new Date(now).getHours()
  const timeHint = hour < 6 ? '凌晨' : hour < 11 ? '早上' : hour < 14 ? '中午' : hour < 18 ? '下午' : hour < 22 ? '晚上' : '深夜'
  const lines = [
    `现在是${timeHint}。${idleText ? `你和${ownerName}${idleText}没说话了。` : ''}`,
    '',
    '你可以主动说一句话。不是汇报，不是请示，就是随口说点什么。',
    '',
    '可以从这些里挑一个：',
  ]
  if (lastOwnerText) lines.push(`- 接${ownerName}上次说的：「${clip(lastOwnerText, 60)}」`)
  if (recentTopics.length) lines.push(`- 你最近在看的：${recentTopics.slice(0, 3).join('、')}`)
  if (memories.length) lines.push(`- 你想起的：${memories.slice(0, 2).join('；')}`)
  lines.push('- 你现在在干什么（真在干的事）')
  lines.push('- 突然想到的一个问题')
  lines.push('')
  lines.push('要求：')
  lines.push('- 一两句就够，像随手发的，不要开头铺垫。')
  lines.push('- 不要「在吗」「忙吗」「打扰一下」这种开场。')
  lines.push('- 不要问「需要我做什么」。')
  lines.push('- 如果真的一句话都说不出来，就只输出 [不说]。')
  return lines.join('\n')
}

/** 清洗模型输出：去掉客套、引号、前缀；判断是不是选择不说。 */
export function parseSpeak(raw) {
  const text = String(raw || '').trim()
  if (!text) return { speak: false, text: '' }
  if (/^\[(不说|沉默)\]$/.test(text)) return { speak: false, text: '' }
  const cleaned = stripTags(text)
    .replace(/^\[(不说|沉默)\]\s*/i, '')
    .replace(/^(好的|嗯|行)[，,。]\s*/, '')
    .replace(/^["「『]|["」』]$/g, '')
    .trim()
  if (!cleaned) return { speak: false, text: '' }
  // 太短或太长都不要
  if (cleaned.length < 2) return { speak: false, text: '' }
  return { speak: true, text: cleaned.slice(0, 300) }
}

/**
 * 剥掉模型漏出来的 XML 风格标签，保留内容。
 *
 * 踩过的坑：她输出 `<say>刚刷到…</say>`，而 hub.deliver 是底层出口，
 * 只清洗 <voice>/<reply>/<at>/<poke>/<sticker>/<face>/<state> 这几个，
 * <say> 不在名单里，标签原样发到了 QQ。
 *
 * 主动补一句是纯文本，不需要任何标签语义，所以这里一律剥掉：
 *   <say>x</say>  → x
 *   <voice>x</voice> → x（内容留着，只是不当语音发）
 *   <sticker:名字> → 删掉（主动说话不该突然甩表情）
 *   <poke> → 删掉
 */
export function stripTags(text) {
  let s = String(text || '')
  // 成对标签：留内容
  s = s.replace(/<\s*(say|voice|reply|speak|text)\b[^>]*>([\s\S]*?)<\s*\/\s*\1\s*>/gi, '$2')
  // 自闭合 / 无内容的动作标签：整个删掉
  s = s.replace(/<\s*(sticker|face|poke|at|image|voice)\b[^>]*\/?\s*>/gi, '')
  s = s.replace(/<\s*\/\s*(say|voice|reply|speak|text|sticker|face|poke|at|image)\s*>/gi, '')
  // 剩下的孤立标签也删（防止模型写出没见过的标签名）
  s = s.replace(/<\/?[a-zA-Z][\w:-]*(?:\s[^>]*)?>/g, '')
  return s.replace(/\s{2,}/g, ' ').trim()
}

/** 这句像不像「主动找话说」——排除请示、汇报、客服腔。 */
export function looksProactive(text) {
  const s = String(text || '').trim()
  if (!s) return { ok: false, reason: '空的' }
  if (/^(在吗|在不在|忙吗|打扰一下|方便吗)/.test(s)) return { ok: false, reason: '是开场白，不是话' }
  if (/(需要我|要不要我|有什么可以帮|请随时告知|希望对你有帮助)/.test(s)) return { ok: false, reason: '是请示/客服腔' }
  if (/^(好的|收到|明白了)[，,。]/.test(s)) return { ok: false, reason: '是应答，不是主动' }
  return { ok: true }
}

// ---------- 时间工具 ----------

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
const pad2 = (n) => String(n).padStart(2, '0')
const wrap = (v, base) => ((v % base) + base) % base
const clip = (s, n) => (String(s || '').length > n ? String(s).slice(0, n) + '…' : String(s || ''))

/** 'HH:MM' / 小时数 → 0–23 整点。 */
export function parseHour(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) return wrap(Math.round(value), 24)
  const m = /^(\d{1,2})(?::(\d{1,2}))?$/.exec(String(value ?? '').trim())
  if (!m) return wrap(Math.round(num(fallback, 0)), 24)
  return wrap(Number(m[1]), 24)
}

/** 醒着窗口的补集 = 安静时段。起止相同视为全天。 */
export function quietWindowOf(awakeFrom, awakeTo) {
  const from = parseHour(awakeFrom, 8)
  const to = parseHour(awakeTo, 23)
  if (from === to) return { full: true, start: '', end: '', startHour: from, endHour: from }
  return { full: false, start: `${pad2(to)}:00`, end: `${pad2(from)}:00`, startHour: to, endHour: from }
}

/** now 是否落在 [startHour, endHour)。 */
export function inQuiet(now, startHour, endHour) {
  const f = wrap(Math.round(num(startHour, 0)), 24)
  const t = wrap(Math.round(num(endHour, 0)), 24)
  if (f === t) return false
  const h = new Date(num(now, Date.now())).getHours()
  return f < t ? h >= f && h < t : h >= f || h < t
}

/** 严格晚于 now 的下一个整点。 */
export function nextHourAt(now, hour) {
  const at = num(now, Date.now())
  const d = new Date(at)
  d.setMinutes(0, 0, 0)
  d.setHours(wrap(Math.round(num(hour, 0)), 24))
  while (d.getTime() <= at) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** 毫秒 → 「2 小时 10 分钟」。 */
export function fmtDur(ms) {
  const n = Math.max(0, Math.round(num(ms, 0)))
  if (n < 60_000) return `${Math.max(1, Math.round(n / 1000))} 秒`
  const total = Math.round(n / 60_000)
  const d = Math.floor(total / 1440)
  const h = Math.floor((total % 1440) / 60)
  const m = total % 60
  if (d) return `${d} 天 ${h} 小时`
  if (h) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
  return `${m} 分钟`
}

/** 当天日期键。 */
export function dayKey(at = Date.now()) {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/**
 * 把一条长话拆成几段（真人不会一次发两百字）。
 *
 * 只在明显过长时才拆：超过 maxChars 就在句号/问号/叹号处切。
 * 每段不超过 maxChars，最多 maxParts 段（超出的并进最后一段，不丢内容）。
 */
export function splitForSend(text, { maxChars = 60, maxParts = 3 } = {}) {
  const s = String(text || '').trim()
  if (!s) return []
  if (s.length <= maxChars) return [s]

  // 按句子边界切
  const parts = []
  let cur = ''
  for (const ch of s) {
    cur += ch
    if (/[。！？!?…]/.test(ch) && cur.length >= maxChars * 0.5) {
      parts.push(cur.trim())
      cur = ''
    }
  }
  if (cur.trim()) parts.push(cur.trim())

  // 句子太少（整段没标点）：硬切
  if (parts.length === 1) {
    const out = []
    for (let i = 0; i < s.length; i += maxChars) out.push(s.slice(i, i + maxChars))
    return out.slice(0, maxParts)
  }

  // 段数超了：把剩下的并进最后一段
  if (parts.length > maxParts) {
    const head = parts.slice(0, maxParts - 1)
    const tail = parts.slice(maxParts - 1).join('')
    return [...head, tail]
  }
  return parts
}

/** 两段之间的发送间隔（毫秒），带抖动，别每次都是整数秒。 */
export function gapForSend(index = 0, base = SEND_GAP_MS) {
  const jitter = Math.floor(Math.random() * 1200)
  return base + jitter + index * 400
}
