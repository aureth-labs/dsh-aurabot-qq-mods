// 命令回执的中文排版。自动聊天不使用这些模板：那里由 Aurabot 主聊天模型根据内部资料自然回复。

import { formatClock } from './analysis.mjs'
import { DEFAULT_SETTINGS, SETTINGS } from './config.mjs'

function line(parts) {
  return parts.filter((part) => part !== undefined && part !== null && String(part).trim()).join('\n')
}

function bullets(items, marker = '•') {
  return items.map((item) => `${marker} ${item}`).join('\n')
}

export function formatSummary(result, { heading = '视频摘要' } = {}) {
  const v = result?.visual || {}
  const lines = [`【${heading}】`, v.summary || '这段视频我没有拿到可靠的整体描述。']
  if (Array.isArray(v.timeline) && v.timeline.length) {
    lines.push('', '【片段】')
    lines.push(v.timeline.slice(0, 4).map((x) => `${x.time ? `[${x.time}] ` : ''}${x.description}`).join('\n'))
  }
  if (Array.isArray(v.uncertain) && v.uncertain.length) {
    lines.push('', `【还不确定】${v.uncertain.slice(0, 2).join('；')}`)
  }
  return line(lines).slice(0, 1800)
}

export function formatDetailed(result) {
  const v = result?.visual || {}
  const lines = ['【详细分析】', v.summary || '没有可靠的整体描述。']
  if (Array.isArray(v.timeline) && v.timeline.length) {
    lines.push('', '【时间线】')
    lines.push(v.timeline.slice(0, 16).map((x) => `${x.time ? `[${x.time}] ` : ''}${x.description}`).join('\n'))
  }
  const block = (title, value) => {
    const list = Array.isArray(value) ? value.filter(Boolean) : value ? [value] : []
    if (list.length) lines.push('', `【${title}】\n${bullets(list.slice(0, 10))}`)
  }
  block('人物或角色', v.people)
  block('动物', v.animals)
  block('物品与细节', [...new Set([...(v.objects || []), ...(v.details || [])])])
  block('可见动作与表情', [...new Set([...(v.actions || []), ...(v.expressions || [])])])
  block('场景、环境与氛围', [v.environment, v.mood].filter(Boolean))
  block('镜头、转场与剪辑', [...(v.camera || []), ...(v.craft || [])])
  if (Array.isArray(v.onscreen_text) && v.onscreen_text.length) {
    block('画面文字/字幕', v.onscreen_text.map((x) => `${x.time ? `[${x.time}] ` : ''}${x.text}`))
  }
  block('有依据的推测（未确认）', v.inferred)
  block('不确定/看不清', v.uncertain)
  return line(lines).slice(0, 4300)
}

export function formatTranscript(result) {
  const v = result?.visual || {}
  const speech = result?.speech || {}
  const lines = ['【视频字幕与语音】']
  const onscreen = (v.onscreen_text || []).filter((x) => x?.text)
  if (onscreen.length) {
    lines.push('', '【画面里的文字/字幕】')
    for (const item of onscreen.slice(0, 20)) lines.push(`${item.time ? `[${item.time}] ` : ''}${item.text}`)
  } else {
    lines.push('', '画面里的文字/字幕：这次没有辨认出明确的文字。')
  }
  lines.push('', '【听到的话】')
  if (speech.status === 'ok') {
    if (speech.segments?.length) {
      for (const seg of speech.segments.slice(0, 80)) lines.push(`[${formatClock(seg.start)}–${formatClock(seg.end)}] ${seg.text}`)
    } else if (speech.text) lines.push(speech.text.slice(0, 6000))
    else lines.push('识别成功，但没有拿到明确的语音文字。')
  } else if (speech.status === 'disabled') {
    lines.push('语音识别功能现在关着，所以只能看画面里的文字；需要的话请主人到设置里开启。')
  } else if (speech.status === 'skipped') {
    lines.push('这段视频没有可用音轨，已自动跳过语音识别。')
  } else {
    lines.push('这次语音识别没有成功，画面分析仍然完成；可以稍后再重新分析试试。')
  }
  return line(lines).slice(0, 4300)
}

export function formatEvaluation(result) {
  const v = result?.visual || {}
  const lines = ['【视频评价】']
  const craft = (v.craft || []).filter(Boolean)
  if (craft.length) lines.push(bullets(craft.slice(0, 12)))
  else lines.push('这次没有拿到足够具体的剪辑/构图评价，我不想凭空夸。')
  if (Array.isArray(v.camera) && v.camera.length) lines.push('', '【镜头观察】', bullets(v.camera.slice(0, 8)))
  if (v.mood) lines.push('', `【整体氛围】${v.mood}`)
  if (Array.isArray(v.uncertain) && v.uncertain.length) lines.push('', `【仍不确定】${v.uncertain.slice(0, 2).join('；')}`)
  return line(lines).slice(0, 3000)
}

export function formatFocus(result, range) {
  const v = result?.visual || {}
  const lines = [`【片段 ${formatClock(range.startSec)}–${formatClock(range.endSec)}】`, v.summary || '这一段没有拿到可靠描述。']
  if (Array.isArray(v.timeline) && v.timeline.length) lines.push('', v.timeline.slice(0, 8).map((x) => `${x.time ? `[${x.time}] ` : ''}${x.description}`).join('\n'))
  if (Array.isArray(v.uncertain) && v.uncertain.length) lines.push('', `【不确定】${v.uncertain.slice(0, 2).join('；')}`)
  return line(lines).slice(0, 1800)
}

export function formatUsage(snapshot, { all = false, date = '' } = {}) {
  const s = snapshot || {}
  const lines = [
    `【视频用量${all ? '（全部用户）' : ''}】${date || s.date || ''}`,
    `真正分析：${s.analyses || 0} 次（消耗每日额度）`,
    `命中缓存：${s.cacheHits || 0} 次`,
    `失败：${s.failures || 0} 次`,
    `发送给视觉模型的画面：${s.frames || 0} 张`,
    `视觉模型 Token：输入 ${s.inputTokens || 0}，输出 ${s.outputTokens || 0}`,
    `视觉 API 请求尝试：${s.apiAttempts || 0} 次`,
  ]
  if (all && s.users !== undefined) lines.push(`今日有记录的用户：${s.users}`)
  lines.push('', '说明：按东八区自然日统计；缓存命中不扣每日分析次数；失败也计入了尝试次数，但不含未配置/被拒绝前的本地错误。费用请以模型服务商账单为准。')
  return lines.join('\n')
}

export function formatHelp() {
  return [
    '【视频感知帮助】',
    '不用记命令也可以：直接发视频、在私聊里接着问，或引用视频提问。我会结合真实解析到的内容和你平时聊天的语气回应。',
    '',
    '常用命令：',
    '/视频帮助 — 看这份说明',
    '/视频状态 — 看当前开关、模型和最近视频',
    '/分析视频 — 概括最近/引用的视频',
    '/详细分析 — 看画面、时间线、镜头和不确定信息',
    '/视频摘要 — 只要简短概括',
    '/视频字幕 — 看画面文字与语音转写',
    '/视频评价 — 看剪辑、构图和视觉效果',
    '/重新分析 — 重新获取原视频并强制再分析最近一段',
    '/分析片段 00:05-00:10 — 只重新分析指定片段',
    '/清除视频缓存 — 清除你自己在当前聊天的缓存、上下文和保留原片',
    '/视频用量 — 看自己今天的分析和 Token 用量',
    '',
    '主人命令：/开启视频识别、/关闭视频识别、/测试视觉模型、/测试FFmpeg、/视频配置状态、/清除视频缓存 全部、/视频用量 全部。',
    '',
    '提示：命令在 QQ 里由 Aurabot 的官方命令权限控制；普通用户命令需主人通过 Aurabot 的权限设置显式授权（官方目前只允许私聊白名单授权模块命令）。不授权也能自然语言聊天。',
  ].join('\n')
}

export function formatConfig(settings, { ffmpeg = null, queue = null } = {}) {
  const defs = new Map(SETTINGS.map((item) => [item.key, item]))
  const lines = ['【视频感知配置状态】']
  for (const item of SETTINGS) {
    const key = item.key
    let value = settings[key]
    if (item.type === 'password') value = value ? '已配置（不显示）' : '未配置'
    else if (item.type === 'switch') value = value ? '开启' : '关闭'
    else if (item.key === 'visionBaseUrl' || item.key === 'asrBaseUrl') value = value || '未配置'
    else if (item.type === 'select') value = item.options?.find?.((o) => o.value === value)?.label || value
    else value = String(value)
    lines.push(`${defs.get(key)?.label || key}：${value}`)
  }
  lines.push(`FFmpeg：${ffmpeg?.ffmpeg || '尚未检测'}`)
  lines.push(`FFprobe：${ffmpeg?.ffprobe || '尚未检测'}`)
  if (queue) lines.push(`任务队列：运行 ${queue.active}，排队 ${queue.queued}，并发上限 ${queue.maxConcurrent}`)
  lines.push('', 'API Key 只显示是否配置，不上屏；完整设置请到 Aurabot 面板「视频感知」页修改。')
  return lines.join('\n').slice(0, 6000)
}

export function formatStatus({ settings, latest, queue, usage, tools, cache }) {
  const visionLabel = visionProviderLabel(settings)
  const external = settings.visionProvider === 'dsh' || settings.visionProvider === 'local'
    ? '不适用（复用 DSH 现有认证 / 本地）'
    : `${settings.externalDataEnabled ? '允许' : '关闭'} / 授权${settings.externalConsent ? '已确认' : '未确认'}`
  const lines = [
    '【视频感知状态】',
    `总开关：${settings.enabled ? '开启' : '关闭'}`,
    `私聊：${settings.privateEnabled ? '识别' : '关闭'}；群聊：${settings.groupEnabled ? (settings.groupMentionOnly ? '开启（仅被 @ 触发）' : '开启') : '关闭'}`,
    `视觉模型：${visionLabel}；外部直连：${external}`,
    `精度：${settings.quality}；缓存：${settings.cacheTtlMin} 分钟；语音识别：${settings.asrEnabled ? `开启（${asrProviderLabel(settings)}）` : '关闭'}`,
    `并发：运行 ${queue.active}，排队 ${queue.queued}（上限 ${queue.maxConcurrent}）`,
    `今日自己：实际分析 ${usage.analyses} 次，缓存命中 ${usage.cacheHits} 次，失败 ${usage.failures} 次`,
    `缓存条目：${cache?.entries ?? '未知'}`,
  ]
  if (tools) lines.push(`FFmpeg：${tools.ffmpeg || '未检测'}；FFprobe：${tools.ffprobe || '未检测'}`)
  if (latest) {
    const when = latest.at ? new Date(latest.at).toLocaleString('zh-CN', { hour12: false }) : ''
    lines.push(`最近一段视频：${when}（${latest.result?.video?.label || '视频'}，${Math.round(latest.result?.window?.durationSec || 0)} 秒）`)
  } else {
    lines.push('最近一段视频：这个聊天里还没有你的视频上下文')
  }
  return lines.join('\n')
}

export function visionProviderLabel(settings) {
  const provider = settings.visionProvider
  if (provider === 'dsh') return '复用当前 DSH 模型（使用宿主已有认证，本模块无需 API Key）'
  if (provider === 'deepseek') return `DeepSeek 官方 API / ${settings.visionModel || 'deepseek-flash'}（${settings.visionBaseUrl || 'https://api.deepseek.com'}）`
  if (provider === 'gemini') return `Gemini / ${settings.visionModel || '未配置'}`
  if (provider === 'local') return `本地 OpenAI 兼容 / ${settings.visionModel || '未配置'}`
  return `OpenAI 兼容 / ${settings.visionModel || '未配置'}`
}

export function asrProviderLabel(settings) {
  if (settings.asrProvider === 'deepseek') return 'DeepSeek 官方 ASR /v1/tools/asr'
  if (settings.asrProvider === 'local') return `本地语音兼容 / ${settings.asrModel || '未配置'}`
  return `Whisper / OpenAI 兼容 / ${settings.asrModel || '未配置'}`
}

export const SETTINGS_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS))
