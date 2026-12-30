// 把读出来的视频信息拼成她（或 QQ 命令回执）能直接看的文字。

import { clipText } from './parse.mjs'

const pad2 = (value) => String(value).padStart(2, '0')

export function formatCount(value) {
  const n = Number(value) || 0
  const short = (x) => String(Number(x.toFixed(1)))
  if (n >= 100_000_000) return short(n / 100_000_000) + '亿'
  if (n >= 10_000) return short(n / 10_000) + '万'
  return String(n)
}

export function formatDuration(seconds) {
  let s = Math.max(0, Math.round(Number(seconds) || 0))
  const hours = Math.floor(s / 3600)
  s -= hours * 3600
  const minutes = Math.floor(s / 60)
  s -= minutes * 60
  return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(s)}` : `${minutes}:${pad2(s)}`
}

/** B 站发布时间（秒）→ 东八区日期，避免服务器时区不同导致差一天。 */
export function formatDate(epochSeconds) {
  const n = Number(epochSeconds) || 0
  if (!n) return ''
  const date = new Date(n * 1000 + 8 * 3600_000)
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
}

/**
 * result 是 createBiliReader().read() 的返回值。
 * offset / limit 控制字幕正文显示哪一段（按字符），descChars 控制简介最多显示多少字（0 = 不显示简介）。
 * prefix 可用来加一段给模型的说明。
 */
export function formatVideoRead(result, { offset = 0, limit = 6000, descChars = 400, prefix = '' } = {}) {
  const video = result?.video || {}
  const page = result?.page || {}
  const subtitle = result?.subtitle || {}
  const lines = []
  if (prefix) lines.push(String(prefix).trim())

  lines.push(`标题：${video.title || '（无）'}`)
  const meta = []
  if (video.ownerName) meta.push(`UP主：${video.ownerName}`)
  if (video.duration) meta.push(`时长：${formatDuration(video.duration)}`)
  if (video.view) meta.push(`播放：${formatCount(video.view)}`)
  if (video.pubdate) meta.push(`投稿：${formatDate(video.pubdate)}`)
  if (meta.length) lines.push(meta.join(' ｜ '))
  const url = video.url || (video.bvid ? `https://www.bilibili.com/video/${video.bvid}` : '')
  if (url) lines.push(`视频：${url}`)
  if (Number(page.total) > 1) {
    lines.push(`分P：第 ${page.index} P / 共 ${page.total} P${page.part ? `（${page.part}）` : ''}`)
  } else if (page.part) {
    lines.push(`分P：${page.part}`)
  }

  const descLimit = Math.max(0, Math.trunc(Number(descChars)) || 0)
  if (descLimit > 0) {
    const descCharsArray = Array.from(String(video.desc || '').trim())
    if (!descCharsArray.length) {
      lines.push('简介：（空）')
    } else {
      const shown = descCharsArray.slice(0, descLimit).join('')
      lines.push('简介：', shown + (descCharsArray.length > descLimit ? `…（简介共 ${descCharsArray.length} 字，已截断）` : ''))
    }
  }

  const track = subtitle.track
  if (subtitle.available) {
    const label = track ? `${track.lan} / ${track.lanDoc}${track.ai ? '，自动生成' : ''}` : ''
    const clip = clipText(subtitle.text, { offset, limit })
    lines.push(`字幕（${label ? label + '；' : ''}${subtitle.segmentCount || 0} 段，共 ${subtitle.totalChars || clip.total} 字）：`)
    if (clip.start >= clip.total && clip.total > 0) {
      lines.push(`（offset 超出字幕长度：字幕共 ${clip.total} 字，从 0 开始数）`)
    } else {
      lines.push(clip.text || '（空）')
      if (clip.hasMore) {
        lines.push(`[字幕还有后续：已显示第 ${clip.start + 1}-${clip.end} 字 / 共 ${clip.total} 字；再读可传 offset=${clip.end}，或调大 limit]`)
      }
    }
  } else if (subtitle.reason === 'download-failed') {
    lines.push(`字幕：读取失败${subtitle.error ? `（${subtitle.error}）` : ''}。可以先看标题和简介。`)
  } else if (subtitle.reason === 'empty') {
    lines.push('字幕：字幕文件是空的。')
  } else {
    lines.push('字幕：没取到（视频可能没有字幕，或 B 站没给公开的字幕轨）；标题和简介仍可参考。')
  }

  return lines.join('\n')
}
