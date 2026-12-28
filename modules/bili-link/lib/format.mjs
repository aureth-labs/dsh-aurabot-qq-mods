function toChars(text) {
  return Array.from(String(text ?? ''))
}

export function truncateChars(text, maxChars = 4000) {
  const all = toChars(text)
  const limit = Math.max(1, Math.trunc(Number(maxChars) || 4000))
  if (all.length <= limit) return { text: all.join(''), totalChars: all.length, truncated: false }
  return { text: `${all.slice(0, limit).join('')}…`, totalChars: all.length, truncated: true }
}

export function formatDuration(totalSeconds) {
  let seconds = Math.max(0, Math.trunc(Number(totalSeconds) || 0))
  const hours = Math.floor(seconds / 3600)
  seconds -= hours * 3600
  const minutes = Math.floor(seconds / 60)
  seconds -= minutes * 60
  const ss = String(seconds).padStart(2, '0')
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`
  return `${minutes}:${ss}`
}

function asNumber(value) {
  return Number(value) || 0
}

export function formatVideo(result, { maxChars = 4000 } = {}) {
  const lines = []
  lines.push(`标题：${result.title || '未命名视频'}`)
  lines.push(`UP主：${result.uploader || '未知'}`)
  if (result.pageCount > 1 || result.partTitle) {
    lines.push(`分P：第 ${result.page || 1} / ${result.pageCount || 1} P${result.partTitle ? ` · ${result.partTitle}` : ''}`)
  }
  lines.push(`时长：${formatDuration(result.duration)}`)
  const stats = result.stats || {}
  lines.push(`数据：播放 ${asNumber(stats.view)} · 点赞 ${asNumber(stats.like)} · 评论 ${asNumber(stats.reply)}`)
  lines.push(`链接：${result.url}`)
  lines.push('简介：')
  lines.push(result.description ? String(result.description).trim() : '（空）')

  const subtitle = result.subtitle || { status: 'none' }
  if (subtitle.status === 'ok') {
    if (subtitle.text) {
      const limit = Math.max(1, Math.trunc(Number(maxChars) || 4000))
      const part = truncateChars(subtitle.text, limit)
      lines.push(`字幕（${subtitle.langDoc || '字幕'}）：`)
      lines.push(part.text)
      if (part.truncated) lines.push(`（字幕已截断：总字数 ${part.totalChars}，以上为前 ${limit} 字）`)
    } else {
      lines.push('字幕：接口返回了空内容。')
    }
  } else if (subtitle.status === 'need_login') {
    lines.push(
      result.cookieProvided
        ? '字幕：仍未读取到字幕；请检查设置中的 B站 Cookie 是否有效，或该视频是否提供字幕。'
        : '字幕：需要先登录 B站才能读取；请在模块设置里填写 B站 Cookie（SESSDATA=... 或完整 Cookie）后重试。',
    )
  } else if (subtitle.status === 'none') {
    lines.push('字幕：B站未提供可读取的字幕。')
  } else if (subtitle.status === 'error') {
    lines.push(`字幕读取失败：${subtitle.error || '未知错误'}`)
  }
  return lines.join('\n').trim()
}
