// 纯函数：把日志事件、发送动作、网关状态拼成一句人话结论。
// 不读文件、不联网，方便单测。

export const CATEGORY_LABEL = {
  gateway: '网关',
  generated: '已生成',
  saved: '已存盘',
  'gen-failed': '生成失败',
  'send-failed': '发送失败',
  'send-uncertain': '发送结果不确定',
  'send-queued': '已排队补发',
  'policy-blocked': '被拦下',
}

const FAIL_KINDS = new Set(['send-failed', 'send-uncertain', 'policy-blocked', 'gen-failed', 'send-queued'])

export const GATEWAY_LABEL = {
  connected: '已连接',
  connecting: '连接中',
  stopped: '已停止（未启动）',
  disconnected: '已断开',
  unknown: '未知',
}

function pad(n) {
  return String(n).padStart(2, '0')
}

export function clock(t) {
  const d = new Date(Number(t) || 0)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function dateTime(t) {
  const d = new Date(Number(t) || 0)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function clip(text, max = 180) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/** 只描述图片来源和大概大小，绝不把 base64 原文、完整本机路径存下来。 */
export function describeImageFile(file) {
  const s = String(file == null ? '' : file)
  if (s.startsWith('base64://')) {
    const kb = Math.max(1, Math.round(((s.length - 9) * 3) / 4 / 1024))
    return `base64(${kb}KB)`
  }
  if (s.startsWith('file://')) {
    let p = s.slice(7)
    try {
      p = decodeURIComponent(p)
    } catch {
      /* 保留原样 */
    }
    const base = p.replace(/\\/g, '/').split('/').pop()
    return `file:${base || '?'}`
  }
  if (/^https?:\/\//i.test(s)) {
    try {
      return `url:${new URL(s).hostname}`
    } catch {
      return 'url'
    }
  }
  const base = s.replace(/\\/g, '/').split('/').pop()
  return `path:${base || '?'}`
}

/** 从最终发给 QQ 的 OneBot 消息段里挑出图片，给每张图一个短描述。 */
export function summarizeOutbound(message) {
  const segs = Array.isArray(message) ? message : message && typeof message === 'object' ? [message] : []
  const images = []
  for (const seg of segs) {
    if (!seg || typeof seg !== 'object' || seg.type !== 'image') continue
    const data = seg.data && typeof seg.data === 'object' ? seg.data : {}
    images.push(describeImageFile(data.file ?? data.url ?? seg.file ?? ''))
  }
  return images
}

/**
 * 监听 `send` 事件时调用：有图片段就记一条发送动作。
 * 表情包/贴纸的图片段不算生图发送，跳过。
 */
export function attemptFromSend(message, meta = {}, now = Date.now()) {
  const images = summarizeOutbound(message)
  if (!images.length) return null
  const note = clip(meta.note || '', 120)
  if (/^\[(?:表情|贴图|sticker)/i.test(note)) return null
  const chatId = String(meta.chatId || '')
  return {
    t: Number(now) || Date.now(),
    chatId,
    note,
    images,
    count: images.length,
    source: /^\[生图\]/i.test(note) ? 'imagegen' : 'image',
  }
}

function failureVerdict(event) {
  const text = String(event.text || '')
  const base = { eventT: event.t, detail: text }
  if (event.category === 'send-uncertain') {
    return {
      ...base,
      code: 'send-uncertain',
      title: '发送结果不确定（图可能已经发出去了）',
      advice: '先看聊天记录里是否已经收到，别立刻重发，免得发两遍；确认没有再说重发。',
    }
  }
  if (event.category === 'send-failed') {
    const unqueueable = event.reason === 'unqueueable' || /无法入队|不放进补发队列/.test(text)
    const missingParam = /文件消息缺少参数|缺少参数/.test(text)
    return {
      ...base,
      code: 'send-failed',
      title: '发送阶段失败（图没到 QQ）',
      advice: unqueueable || missingParam
        ? '这类失败不会自动进补发队列。先确认 QQ 网关/SnowLuma 正常，再让她重新发或重画一次。'
        : '图在发送时失败了。检查 QQ 网关连接，恢复后让她重新发一次。',
    }
  }
  if (event.category === 'send-queued') {
    return {
      ...base,
      code: 'send-queued',
      title: '网关当时没就绪，消息进了补发队列',
      advice: '等网关恢复后核对；图片这类媒体消息可能不在补发队列里，没收到就重发。',
    }
  }
  if (event.category === 'policy-blocked') {
    return {
      ...base,
      code: 'policy-blocked',
      title: '发送被出站策略或别的模块拦下了',
      advice: '去面板检查出站/主动发言策略和已安装模块的 send 拦截规则。',
    }
  }
  return {
    ...base,
    code: 'gen-failed',
    title: '生成阶段就失败了（还没走到发送）',
    advice: '看下面的报错和当时生图服务/接口是否可用，修好后再画。',
  }
}

/**
 * @param {{events?: any[], attempts?: any[], gateway?: string, now?: number, minutes?: number}} input
 */
export function diagnose(input = {}) {
  const now = Number(input.now) || Date.now()
  const minutes = Math.max(1, Math.min(1440, Number(input.minutes) || 30))
  const since = now - minutes * 60_000
  const events = (Array.isArray(input.events) ? input.events : [])
    .filter((e) => e && Number.isFinite(Number(e.t)) && Number(e.t) >= since && Number(e.t) <= now + 60_000)
    .slice()
    .sort((a, b) => a.t - b.t)
  const attempts = (Array.isArray(input.attempts) ? input.attempts : [])
    .filter((a) => a && Number.isFinite(Number(a.t)) && Number(a.t) >= since && Number(a.t) <= now + 60_000)
    .slice()
    .sort((a, b) => a.t - b.t)

  const gatewayEvents = events.filter((e) => e.category === 'gateway')
  const logGateway = gatewayEvents.length ? gatewayEvents[gatewayEvents.length - 1].gateway : ''
  const gateway = input.gateway && input.gateway !== 'unknown' ? input.gateway : logGateway || 'unknown'

  const pipeline = events.filter((e) => e.category !== 'gateway')
  const saved = pipeline.filter((e) => e.category === 'saved')
  const generated = pipeline.filter((e) => e.category === 'generated')
  const last = pipeline.length ? pipeline[pipeline.length - 1] : null

  let verdict
  if (last && FAIL_KINDS.has(last.category)) {
    verdict = failureVerdict(last)
  } else if (saved.length || generated.length) {
    const base = saved.length ? saved[saved.length - 1] : generated[generated.length - 1]
    if (['stopped', 'disconnected', 'connecting'].includes(gateway)) {
      verdict = {
        code: 'gateway-down',
        title: '图已经生成，但 QQ 网关现在没连上',
        detail: base.text,
        advice: '先把 QQ 网关连上，再让她把这张图重新发一次。',
        eventT: base.t,
      }
    } else {
      const tried = attempts.some((a) => Number(a.t) >= base.t - 1500)
      verdict = tried
        ? {
            code: 'submitted',
            title: '图已生成并存盘，也看到了发送动作',
            detail: base.text,
            advice: '日志里没看到失败；如果 QQ 还是没收到，多半在网关/QQ 端，查网关或让她再发一次。',
            eventT: base.t,
          }
        : {
            code: 'saved-no-attempt',
            title: '图已生成并存盘，但没看到发送动作',
            detail: base.text,
            advice: '可能是模块上线前、试运行/调试，或发送入口没走到；确认后让她重发这张图。',
            eventT: base.t,
          }
    }
  } else {
    verdict = {
      code: 'none',
      title: `最近 ${minutes} 分钟没找到生图或发送相关记录`,
      detail: '',
      advice: '可以放宽回看时间；若刚才确实画了图，确认一下是不是这台机器、这份日志。',
      eventT: now,
    }
  }

  return {
    at: now,
    since,
    minutes,
    gateway,
    gatewayLabel: GATEWAY_LABEL[gateway] || gateway,
    verdict,
    events: events.map((e) => ({
      t: e.t,
      time: e.time || clock(e.t),
      level: e.level || '',
      area: e.area || '',
      category: e.category,
      label: CATEGORY_LABEL[e.category] || e.category,
      text: clip(e.text, 260),
      ...(e.gateway ? { gateway: e.gateway } : {}),
    })),
    attempts: attempts.slice(-20).map((a) => ({
      t: a.t,
      time: clock(a.t),
      chatId: a.chatId || '',
      note: clip(a.note || '', 120),
      images: Array.isArray(a.images) ? a.images.slice(0, 8) : [],
      count: Number(a.count) || 0,
      source: a.source || 'image',
    })),
    stats: {
      generated: generated.length,
      saved: saved.length,
      attempts: attempts.length,
      failures: pipeline.filter((e) => FAIL_KINDS.has(e.category)).length,
    },
  }
}

/** 给 QQ 命令 / 工具看的文字版。 */
export function renderText(report) {
  const r = report || {}
  const lines = []
  lines.push(`【生图发送医生】${dateTime(r.at)} · 回看 ${r.minutes || 30} 分钟`)
  lines.push(`网关：${r.gateway}${r.gatewayLabel && r.gatewayLabel !== r.gateway ? `（${r.gatewayLabel}）` : ''}`)
  const v = r.verdict || {}
  lines.push(`结论：${v.title || '没有结论'}`)
  if (v.detail) lines.push(`依据：${clip(v.detail, 180)}`)
  if (v.advice) lines.push(`建议：${v.advice}`)
  const events = Array.isArray(r.events) ? r.events : []
  if (events.length) {
    lines.push(`相关日志（${events.length} 条）：`)
    for (const e of events.slice(-8)) lines.push(`  ${e.time || clock(e.t)} [${e.label}] ${clip(e.text, 120)}`)
  }
  const attempts = Array.isArray(r.attempts) ? r.attempts : []
  if (attempts.length) {
    lines.push(`发送动作（${attempts.length} 次）：`)
    for (const a of attempts.slice(-5)) {
      lines.push(`  ${a.time} ${a.chatId || '?'} ${a.count || a.images?.length || 0} 张 ${(a.images || []).join('、')}${a.note ? `「${clip(a.note, 40)}」` : ''}`)
    }
  }
  return lines.join('\n')
}
