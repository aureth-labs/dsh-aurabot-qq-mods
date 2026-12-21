// 聊天命令与自然语言里的时间范围解析。支持 00:05-00:10、5-10秒、第5秒到第10秒、00:00:05~00:00:10。

function parseToken(raw) {
  const text = String(raw ?? '').trim().replace(/：/g, ':')
  if (!text) return null
  let match = text.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$/)
  if (match) {
    const hours = Number(match[1] || 0)
    const minutes = Number(match[2])
    const seconds = Number(match[3])
    if (![hours, minutes, seconds].every(Number.isFinite) || seconds >= 60) return null
    if (match[1] !== undefined && minutes >= 60) return null
    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000) / 1000
  }
  match = text.match(/^(\d+(?:\.\d+)?)\s*(?:s|sec|secs|秒)?$/i)
  if (match) {
    const seconds = Number(match[1])
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null
  }
  return null
}

export function parseTimeRange(text) {
  const raw = String(text ?? '').trim().replace(/[～〜]/g, '~').replace(/[—–]/g, '-')
  if (!raw) return null
  const match = raw.match(/^(.+?)\s*(?:-|~|到|至)\s*(.+?)$/)
  if (!match) return null
  const startSec = parseToken(match[1])
  const endSec = parseToken(match[2])
  if (startSec === null || endSec === null || !(endSec > startSec)) return null
  return { startSec, endSec }
}

/** 自然语言中的显式时间范围；不依赖命令前缀。 */
export function parseNaturalTimeRange(text) {
  const s = String(text ?? '').replace(/[：]/g, ':').replace(/[～〜]/g, '~').replace(/[—–]/g, '-')
  let match = s.match(/(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)\s*(?:-|~|到|至)\s*(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)/)
  if (match) {
    const startSec = parseToken(match[1])
    const endSec = parseToken(match[2])
    if (startSec !== null && endSec !== null && endSec > startSec) return { startSec, endSec }
  }
  match = s.match(/(?:第\s*)?(\d+(?:\.\d+)?)\s*(?:秒|s|sec)?\s*(?:到|至|-|~)\s*(?:第\s*)?(\d+(?:\.\d+)?)\s*(?:秒|s|sec)/i)
  if (match) {
    const startSec = Number(match[1])
    const endSec = Number(match[2])
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec) return { startSec, endSec }
  }
  return null
}

export function looksLikeSegmentRequest(text) {
  const s = String(text ?? '')
  return /(?:视频|画面|片段|这段|这一段|镜头|里面|其中|画面里)/.test(s)
    || /(?:分析|看看|看一下|看下|重新看|再看|讲讲|描述|发生了什么)/.test(s)
}

export function looksLikeReanalyzeRequest(text) {
  const s = String(text ?? '')
  if (!/(?:重新|重)(?:分析|看|理解|识别|检查)|再看(?:一遍|一次)|再分析(?:一遍|一次)|重看(?:一遍|一次)/.test(s)) return false
  return /(?:视频|刚才|刚刚|上面|那个|这个|它|画面)/.test(s) || s.trim().length <= 14
}

