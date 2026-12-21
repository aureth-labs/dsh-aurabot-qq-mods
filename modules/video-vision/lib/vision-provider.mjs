// 视觉模型适配层：OpenAI 兼容 / Gemini / 本地 OpenAI 兼容服务。只使用管理员配置的端点。
// 不依赖主聊天模型，也不依赖插件内部对象。

import { VISION_SYSTEM_PROMPT, formatClock } from './analysis.mjs'
import { VideoVisionError, newError, classifyHttpStatus } from './errors.mjs'
import { retryWithBackoff, defaultSleep } from './retry.mjs'
import { assertOutboundAllowed, clipText, parseEndpointUrl } from './security.mjs'

export function buildChatCompletionsUrl(rawBaseUrl) {
  const url = parseEndpointUrl(rawBaseUrl, '视觉模型 API Base URL')
  let path = url.pathname.replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(path)) {
    // 已给出完整端点
  } else if (!path) {
    path = '/v1/chat/completions'
  } else {
    path += '/chat/completions'
  }
  url.pathname = path
  return url.href
}

export function buildGeminiGenerateUrl(rawBaseUrl, rawModel) {
  const url = parseEndpointUrl(rawBaseUrl, '视觉模型 API Base URL')
  const model = String(rawModel || '').trim().replace(/^models\//i, '')
  if (!model || model.length > 200 || /[\u0000-\u001f/?#]/.test(model)) {
    throw newError('NOT_CONFIGURED', { message: 'Gemini 模型名称无效' })
  }
  let path = url.pathname.replace(/\/+$/, '')
  path += `/models/${encodeURIComponent(model)}:generateContent`
  url.pathname = path
  return url.href
}

export function preflightVision(settings) {
  const provider = settings.visionProvider
  if (!['openai', 'gemini', 'local'].includes(provider)) throw newError('NOT_CONFIGURED', { message: '视觉模型类型无效' })
  const model = String(settings.visionModel || '').trim()
  if (!model) throw newError('NOT_CONFIGURED', { message: '视觉模型名称为空' })
  if (model.length > 200 || /[\u0000\r\n]/.test(model)) throw newError('NOT_CONFIGURED', { message: '视觉模型名称无效' })
  const endpoint = provider === 'gemini'
    ? buildGeminiGenerateUrl(settings.visionBaseUrl, model)
    : buildChatCompletionsUrl(settings.visionBaseUrl)
  assertOutboundAllowed(endpoint, settings, '视觉模型服务')
  if (provider !== 'local' && !String(settings.visionApiKey || '').trim()) {
    throw newError('MISSING_API_KEY', { message: '视觉模型 API Key 未配置' })
  }
  return { provider, model, endpoint, kind: provider === 'gemini' ? 'gemini' : 'openai' }
}

function assertFrames(frames) {
  if (!Array.isArray(frames) || !frames.length) throw newError('VISION_REQUEST_REJECTED', { message: '没有可发送给视觉模型的图片' })
  if (frames.length > 128) throw newError('VISION_REQUEST_REJECTED', { message: '图片数量超过安全上限' })
  for (const frame of frames) {
    if (!frame || typeof frame.dataBase64 !== 'string' || !frame.dataBase64) throw newError('VISION_REQUEST_REJECTED', { message: '图片数据为空' })
    if (typeof frame.mimeType !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(frame.mimeType)) throw newError('VISION_REQUEST_REJECTED', { message: '图片类型无效' })
  }
}

/** 纯函数：给定已规范化设置、提示词与图片/原生视频，构建请求但不发送。 */
export function buildVisionRequest({ settings, prompt, frames = [], nativeVideo = null }) {
  const pre = preflightVision(settings)
  const maxTokens = Math.max(128, Math.min(8192, Math.round(Number(settings.visionMaxTokens) || 1200)))
  const authHeaders = {}
  if (settings.visionApiKey) {
    if (pre.kind === 'gemini') authHeaders['x-goog-api-key'] = String(settings.visionApiKey)
    else authHeaders.Authorization = `Bearer ${settings.visionApiKey}`
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeaders }
  if (nativeVideo && pre.kind !== 'gemini') throw newError('NOT_CONFIGURED', { message: '原生视频模式目前只支持 Gemini' })
  if (nativeVideo) {
    const mime = String(nativeVideo.mimeType || '')
    const data = String(nativeVideo.dataBase64 || '')
    if (!/^video\/[a-z0-9.+-]+$/i.test(mime) || !data) throw newError('VISION_REQUEST_REJECTED', { message: '原生视频数据无效' })
    return {
      ...pre,
      url: pre.endpoint,
      headers,
      body: {
        systemInstruction: { parts: [{ text: VISION_SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: mime, data } }] }],
        generationConfig: { maxOutputTokens: maxTokens, temperature: 0.2, responseMimeType: 'application/json' },
      },
    }
  }
  assertFrames(frames)
  if (pre.kind === 'gemini') {
    const parts = [{ text: prompt }]
    frames.forEach((frame, index) => {
      parts.push({ text: `[画面 ${index + 1}/${frames.length} | 原视频时间 ${formatClock(frame.timestampSec)}]` })
      parts.push({ inline_data: { mime_type: frame.mimeType, data: frame.dataBase64 } })
    })
    return {
      ...pre,
      url: pre.endpoint,
      headers,
      body: {
        systemInstruction: { parts: [{ text: VISION_SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts }],
        generationConfig: { maxOutputTokens: maxTokens, temperature: 0.2, responseMimeType: 'application/json' },
      },
    }
  }
  const content = [{ type: 'text', text: prompt }]
  frames.forEach((frame, index) => {
    content.push({ type: 'text', text: `[画面 ${index + 1}/${frames.length} | 原视频时间 ${formatClock(frame.timestampSec)}]` })
    content.push({ type: 'image_url', image_url: { url: `data:${frame.mimeType};base64,${frame.dataBase64}` } })
  })
  return {
    ...pre,
    url: pre.endpoint,
    headers,
    body: {
      model: pre.model,
      messages: [
        { role: 'system', content: VISION_SYSTEM_PROMPT },
        { role: 'user', content },
      ],
      max_tokens: maxTokens,
      stream: false,
    },
  }
}

export function extractProviderText(provider, json) {
  if (!json || typeof json !== 'object') throw newError('VISION_BAD_RESPONSE', { message: '视觉模型响应不是 JSON 对象', retryable: true })
  if (provider === 'gemini') {
    const candidate = json?.candidates?.[0]
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []
    const text = parts.map((part) => typeof part?.text === 'string' ? part.text : '').join('').trim()
    if (text) return text
    const reason = String(json?.promptFeedback?.blockReason || candidate?.finishReason || '')
    if (/(?:SAFETY|PROHIBITED|BLOCK|RECITATION|IMAGE_SAFETY)/i.test(reason)) {
      throw newError('VISION_BLOCKED', { message: `Gemini 拒绝生成（${reason}）` })
    }
    throw newError('VISION_BAD_RESPONSE', { message: `Gemini 没有返回文字${reason ? `（${reason}）` : ''}`, retryable: true })
  }
  const choice = json?.choices?.[0]
  const message = choice?.message || {}
  let content = message.content
  if (Array.isArray(content)) content = content.map((part) => typeof part === 'string' ? part : part?.text || part?.content || '').join('')
  if (typeof content !== 'string') content = ''
  if (!content && typeof choice?.text === 'string') content = choice.text
  const text = content.trim()
  if (text) return text
  if (String(choice?.finish_reason || '').toLowerCase() === 'content_filter') {
    throw newError('VISION_BLOCKED', { message: '视觉模型因内容过滤未返回文字' })
  }
  throw newError('VISION_BAD_RESPONSE', { message: 'OpenAI 兼容响应没有 choices[0].message.content', retryable: true })
}

export function extractUsage(provider, json) {
  if (provider === 'gemini') {
    const u = json?.usageMetadata || {}
    return {
      inputTokens: Math.max(0, Number(u.promptTokenCount) || 0),
      outputTokens: Math.max(0, Number(u.candidatesTokenCount) || 0),
    }
  }
  const u = json?.usage || {}
  return {
    inputTokens: Math.max(0, Number(u.prompt_tokens ?? u.input_tokens) || 0),
    outputTokens: Math.max(0, Number(u.completion_tokens ?? u.output_tokens) || 0),
  }
}

function retryAfterFromHeaders(headers) {
  const raw = headers?.get?.('retry-after') || headers?.['retry-after']
  if (!raw) return 0
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(10_000, Math.round(seconds * 1000))
  const date = Date.parse(String(raw))
  return Number.isFinite(date) ? Math.min(10_000, Math.max(0, date - Date.now())) : 0
}

function normalizeVisionFailure(error) {
  if (error instanceof VideoVisionError) return error
  if (error?.name === 'AbortError') return newError('CANCELLED', { message: '视觉模型请求已取消', cause: error })
  return newError('VISION_SERVICE_UNAVAILABLE', { message: `视觉模型网络错误：${error?.code || error?.name || 'Error'}`, retryable: true, cause: error })
}

/**
 * 调用视觉模型。可选 parseText 会在重试循环内解析内容，因此“返回格式异常”也会按设置重试。
 * 返回 { text, parsed, usage, attempts, provider }；不会把 API Key 写入返回值或错误消息。
 */
export async function callVision({
  settings,
  prompt,
  frames = [],
  nativeVideo = null,
  parseText = null,
  signal = null,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  onRetry = null,
  timeoutMs: timeoutOverride = null,
} = {}) {
  const request = buildVisionRequest({ settings, prompt, frames, nativeVideo })
  if (typeof fetchImpl !== 'function') throw newError('VISION_SERVICE_UNAVAILABLE', { message: '运行环境没有 fetch' })
  const timeoutMs = Number.isFinite(Number(timeoutOverride)) && Number(timeoutOverride) > 0
    ? Number(timeoutOverride)
    : Math.max(1000, Number(settings.apiTimeoutSec) * 1000)
  let attempts = 0
  try {
    return await retryWithBackoff(async (retryIndex) => {
      attempts = Math.max(attempts, retryIndex + 1)
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
      const onAbort = () => controller.abort()
      if (signal) {
        if (signal.aborted) controller.abort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        if (signal?.aborted) throw newError('CANCELLED', { message: '视觉模型请求已取消' })
        let response
        let rawText
        try {
          response = await fetchImpl(request.url, {
            method: 'POST',
            headers: request.headers,
            body: JSON.stringify(request.body),
            signal: controller.signal,
          })
          rawText = await response.text()
        } catch (error) {
          if (signal?.aborted) throw newError('CANCELLED', { message: '视觉模型请求已取消', cause: error })
          if (timedOut) throw newError('VISION_TIMEOUT', { message: `视觉模型请求超过 ${timeoutMs}ms`, retryable: true, cause: error })
          throw normalizeVisionFailure(error)
        }
        if (!response.ok) {
          const error = classifyHttpStatus(response.status, rawText, { provider: 'vision' })
          error.retryAfterMs = retryAfterFromHeaders(response.headers)
          throw error
        }
        let json
        try { json = JSON.parse(rawText) } catch { throw newError('VISION_BAD_RESPONSE', { message: '视觉模型返回的不是合法 JSON', retryable: true }) }
        const text = extractProviderText(request.kind, json)
        const usage = extractUsage(request.kind, json)
        let parsed = text
        if (typeof parseText === 'function') {
          try {
            parsed = parseText(text)
          } catch (error) {
            if (error instanceof VideoVisionError) {
              if (error.code === 'VISION_BAD_RESPONSE') error.retryable = true
              throw error
            }
            throw newError('VISION_BAD_RESPONSE', { message: `视觉模型结果解析失败：${String(error?.message || error).slice(0, 160)}`, retryable: true })
          }
        }
        return { text, parsed, usage, attempts: attempts, provider: request.provider, model: request.model }
      } finally {
        clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
      }
    }, {
      maxRetries: settings.maxRetries,
      signal,
      sleep,
      baseDelayMs: 500,
      onRetry,
    })
  } catch (error) {
    if (error instanceof VideoVisionError) {
      error.attempts = attempts
      throw error
    }
    throw newError('VISION_SERVICE_UNAVAILABLE', { message: clipText(error?.message || '视觉模型调用失败', 240), retryable: false, cause: error })
  }
}
