// 视觉模型适配层：DSH 当前模型 / DeepSeek 官方 API / OpenAI 兼容 / Gemini / 本地 OpenAI 兼容。
// DSH 当前模型走 Aurabot 的公开 api.ask（复用 DSH 现有模型配置与认证，不读取 DSH 凭据文件）；
// 其它直连 provider 只使用管理员配置的端点和 Key。不依赖插件内部对象。

import { VISION_SYSTEM_PROMPT, formatClock } from './analysis.mjs'
import { VideoVisionError, newError, classifyHttpStatus } from './errors.mjs'
import { retryWithBackoff, defaultSleep } from './retry.mjs'
import { assertOutboundAllowed, clipText, parseEndpointUrl } from './security.mjs'

export const DEEPSEEK_DEFAULT_BASE = 'https://api.deepseek.com'
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash'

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

/** 与 DSH 的 DeepSeek Messages 适配器相同的版本路径规则：baseURL 需要 /v1，资源在其后面。 */
export function buildDeepSeekMessagesUrl(rawBaseUrl = '') {
  const base = String(rawBaseUrl || '').trim() || DEEPSEEK_DEFAULT_BASE
  const url = parseEndpointUrl(base, 'DeepSeek 视觉 API Base URL')
  let path = url.pathname.replace(/\/+$/, '')
  if (/\/v1\/messages$/i.test(path)) {
    // 已经是完整端点
  } else if (/\/v1$/i.test(path)) {
    path += '/messages'
  } else {
    path += '/v1/messages'
  }
  url.pathname = path
  return url.href
}

export function deepseekVisionKey(settings) {
  return String(settings?.sharedApiKey || settings?.visionApiKey || '').trim()
}

export function deepseekVisionModel(settings) {
  return String(settings?.visionModel || '').trim() || DEEPSEEK_DEFAULT_MODEL
}

export function preflightVision(settings) {
  const provider = settings.visionProvider
  if (provider === 'dsh') {
    // 使用 Aurabot 的 api.ask：模型、认证和视觉/识图模型选择都由宿主当前配置决定。
    return { provider, model: 'current-dsh-model', endpoint: null, kind: 'dsh' }
  }
  if (provider === 'deepseek') {
    const model = deepseekVisionModel(settings)
    if (model.length > 200 || /[\u0000\r\n]/.test(model)) throw newError('NOT_CONFIGURED', { message: 'DeepSeek 视觉模型名称无效' })
    const endpoint = buildDeepSeekMessagesUrl(settings.visionBaseUrl)
    assertOutboundAllowed(endpoint, settings, 'DeepSeek 视觉服务')
    if (!deepseekVisionKey(settings)) {
      throw newError('MISSING_API_KEY', { message: 'DeepSeek 共用 API Key（或视觉 API Key）未配置' })
    }
    return { provider, model, endpoint, kind: 'deepseek' }
  }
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
  if (pre.kind === 'dsh' || pre.kind === 'deepseek') {
    throw newError('NOT_CONFIGURED', { message: '该 provider 使用专用调用路径，不构建通用 HTTP 请求' })
  }
  const maxTokens = Math.max(128, Math.min(8192, Math.round(Number(settings.visionMaxTokens) || 4096)))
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

function maxOutputTokens(settings) {
  return Math.max(128, Math.min(8192, Math.round(Number(settings.visionMaxTokens) || 4096)))
}

/**
 * DSH 当前模型的 `api.ask` 不返回 finish reason；实测 deepseek-flash 在输出预算 1200 时会把 JSON 截断在
 * 480～1414 个字符（Aurabot 用量记录为 output=1200）。JSON 解析失败时下一次重试提高输出预算，最多 8192。
 * DSH 复用模式最低按 4096 发起（兼容旧配置里遗留的 1200 默认值）；用户设置更高时尊重设置。
 */
export function dshOutputBudget(settings, attempt = 0) {
  // 旧版本默认 1200 已在真实 deepseek-flash 上证实会把 JSON 截断；DSH 复用模式至少按 4096 发起。
  // 用户之后若主动设置更高的值，仍以该值为准（最高 8192）。
  const base = Math.max(4096, maxOutputTokens(settings))
  const index = Math.max(0, Math.floor(Number(attempt) || 0))
  if (index === 0) return Math.min(8192, base)
  return 8192
}

function parsedModelOutput(text, parseText) {
  if (typeof parseText !== 'function') return text
  try { return parseText(text) } catch (error) {
    if (error instanceof VideoVisionError) {
      if (error.code === 'VISION_BAD_RESPONSE') error.retryable = true
      throw error
    }
    throw newError('VISION_BAD_RESPONSE', { message: `视觉模型结果解析失败：${String(error?.message || error).slice(0, 160)}`, retryable: true })
  }
}

/** 给 `api.ask` 的返回加一个可取消的超时；底层请求可能仍在完成，但不会阻塞本次分析。 */
function awaitWithTimeout(promise, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      fn(value)
    }
    const timer = setTimeout(() => finish(reject, newError('VISION_TIMEOUT', { message: `DSH 模型请求超过 ${timeoutMs}ms`, retryable: true })), timeoutMs)
    const onAbort = () => finish(reject, newError('CANCELLED', { message: 'DSH 模型请求已取消' }))
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    Promise.resolve(promise).then((value) => finish(resolve, value), (error) => finish(reject, error))
  })
}

function classifyDshFailure(error) {
  if (error instanceof VideoVisionError) return error
  const message = clipText(String(error?.message || error || 'DSH 模型调用失败'), 260)
  const raw = `${String(error?.code || '')} ${message}`.toLowerCase()
  if (/(unsupported_content|not support|unsupported|does not support|requires a vision)/.test(raw) && /(image|vision|content|modality|图片)/.test(raw)) {
    return newError('VISION_UNSUPPORTED', { message, cause: error })
  }
  if (/(auth|unauthor|sign.?in|login|credential|permission|\b401\b|\b403\b)/.test(raw)) return newError('VISION_AUTH', { message, cause: error })
  if (/(quota|balance|insufficient|billing|credit|\b402\b)/.test(raw)) return newError('VISION_QUOTA', { message, cause: error })
  if (/(rate.?limit|too many|throttl|\b429\b)/.test(raw)) return newError('VISION_RATE_LIMIT', { message, retryable: true, cause: error })
  if (/(timeout|timed out|etimedout)/.test(raw)) return newError('VISION_TIMEOUT', { message, retryable: true, cause: error })
  if (/(abort|cancel)/.test(raw)) return newError('CANCELLED', { message, cause: error })
  if (/(empty|malformed|invalid.?response|stream.?closed|no text|empty response)/.test(raw)) return newError('VISION_BAD_RESPONSE', { message, retryable: true, cause: error })
  return newError('VISION_SERVICE_UNAVAILABLE', { message, retryable: true, cause: error })
}

function retryOptions(settings, { signal, sleep, onRetry }) {
  return { maxRetries: settings.maxRetries, signal, sleep, baseDelayMs: 500, onRetry }
}

/**
 * 复用 DSH 当前模型的公开 Aurabot 路径：`api.ask`（Aurabot 1.3.4 实现接受 `images`，走 DSH attachments + llm.stream）。
 * 不读取 DSH 凭据文件，也不把 API Key 传进模块。
 */
async function callDshVision({ settings, prompt, frames, nativeVideo, parseText, signal, askImpl, sleep, onRetry, timeoutMs: timeoutOverride = null }) {
  if (nativeVideo) throw newError('NOT_CONFIGURED', { message: '复用 DSH 当前模型只发送抽帧图片，不支持原生视频' })
  if (typeof askImpl !== 'function') throw newError('VISION_SERVICE_UNAVAILABLE', { message: 'Aurabot 宿主没有提供 api.ask，无法复用当前模型' })
  assertFrames(frames)
  const images = frames.map((frame) => ({ data: frame.dataBase64, mediaType: frame.mimeType }))
  const timestampNote = frames.map((frame, index) => `第${index + 1}张=${formatClock(frame.timestampSec)}`).join('；')
  const askText = `${prompt}\n\n【本次输入图片顺序与原视频时间】${timestampNote}`
  const timeoutMs = Number.isFinite(Number(timeoutOverride)) && Number(timeoutOverride) > 0
    ? Number(timeoutOverride)
    : Math.max(1000, Number(settings.apiTimeoutSec) * 1000)
  let attempts = 0
  try {
    return await retryWithBackoff(async (attempt) => {
      attempts++
      if (signal?.aborted) throw newError('CANCELLED', { message: 'DSH 模型请求已取消' })
      let text
      try {
        text = await awaitWithTimeout(askImpl({
          system: VISION_SYSTEM_PROMPT,
          text: askText,
          images,
          maxTokens: dshOutputBudget(settings, attempt),
          temperature: 0.2,
        }), timeoutMs, signal)
      } catch (error) { throw classifyDshFailure(error) }
      text = String(text ?? '').trim()
      if (!text) throw newError('VISION_BAD_RESPONSE', { message: 'DSH 当前模型返回了空文字', retryable: true })
      const parsed = parsedModelOutput(text, parseText)
      return { text, parsed, usage: { inputTokens: 0, outputTokens: 0 }, attempts, provider: 'dsh', model: 'current-dsh-model' }
    }, retryOptions(settings, { signal, sleep, onRetry }))
  } catch (error) {
    if (error instanceof VideoVisionError) { error.attempts = attempts; throw error }
    throw newError('VISION_SERVICE_UNAVAILABLE', { message: clipText(error?.message || 'DSH 模型调用失败', 240), cause: error })
  }
}

/** DeepSeek Messages 请求（直连官方 API 的共用 Key 备用通道；与 DSH 的 dsh-llm-deepseek 协议一致）。 */
export function buildDeepSeekVisionRequest({ settings, prompt, frames = [] }) {
  const pre = preflightVision(settings)
  if (pre.kind !== 'deepseek') throw newError('NOT_CONFIGURED', { message: '当前 provider 不是 DeepSeek 官方 API' })
  assertFrames(frames)
  const key = deepseekVisionKey(settings)
  const content = [{ type: 'text', text: prompt }]
  frames.forEach((frame, index) => {
    content.push({ type: 'text', text: `[画面 ${index + 1}/${frames.length} | 原视频时间 ${formatClock(frame.timestampSec)}]` })
    content.push({ type: 'image', source: { type: 'base64', media_type: frame.mimeType, data: frame.dataBase64 } })
  })
  return {
    ...pre,
    url: pre.endpoint,
    headers: {
      Authorization: `Bearer ${key}`,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: {
      model: pre.model,
      stream: true,
      max_tokens: maxOutputTokens(settings),
      system: VISION_SYSTEM_PROMPT,
      messages: [{ role: 'user', content }],
      thinking: { type: 'disabled' },
    },
  }
}

function readDeepSeekUsage(target, source) {
  if (!source || typeof source !== 'object') return
  const input = Number(source.input_tokens)
  const output = Number(source.output_tokens)
  if (Number.isFinite(input) && input >= 0) target.inputTokens = input
  if (Number.isFinite(output) && output >= 0) target.outputTokens = output
}

function deepSeekStreamError(errorValue) {
  const source = errorValue && typeof errorValue === 'object' ? errorValue : {}
  const type = String(source.type || '')
  const message = clipText(String(source.message || type || '流式响应错误'), 240)
  if (/auth|permission/i.test(type)) return newError('VISION_AUTH', { message })
  if (/rate.?limit/i.test(type)) return newError('VISION_RATE_LIMIT', { message, retryable: true })
  if (/invalid|unsupported/i.test(type)) return newError('VISION_REQUEST_REJECTED', { message })
  if (/quota|billing/i.test(type)) return newError('VISION_QUOTA', { message })
  return newError('VISION_SERVICE_UNAVAILABLE', { message, retryable: true })
}

/** 解析 DeepSeek Messages 的非流式 JSON 或 SSE（message_start/content_block_delta/message_stop）。 */
export function parseDeepSeekMessagesResponse(raw, contentType = '') {
  const textBody = String(raw ?? '')
  const trimmed = textBody.trim()
  const usage = { inputTokens: 0, outputTokens: 0 }
  if (!trimmed) throw newError('VISION_BAD_RESPONSE', { message: 'DeepSeek 返回了空响应', retryable: true })
  const looksSse = /(?:^|\n)(?:event:|data:)/.test(textBody) || /text\/event-stream/i.test(contentType)
  if (!looksSse) {
    let json
    try { json = JSON.parse(trimmed) } catch { throw newError('VISION_BAD_RESPONSE', { message: 'DeepSeek 返回的不是合法 JSON', retryable: true }) }
    if (json?.type === 'error') throw deepSeekStreamError(json.error)
    const content = Array.isArray(json?.content) ? json.content : []
    let text = content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('')
    if (!text && typeof json?.text === 'string') text = json.text
    readDeepSeekUsage(usage, json?.usage)
    text = text.trim()
    if (!text) throw newError('VISION_BAD_RESPONSE', { message: 'DeepSeek Messages 响应没有文字内容', retryable: true })
    return { text, usage }
  }
  let text = ''
  let sawStop = false
  for (const block of textBody.replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    const dataLines = []
    let eventName = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
    }
    if (!dataLines.length) continue
    const payload = dataLines.join('\n').trim()
    if (!payload || payload === '[DONE]') continue
    let event
    try { event = JSON.parse(payload) } catch { throw newError('VISION_BAD_RESPONSE', { message: 'DeepSeek SSE 的 data 不是合法 JSON', retryable: true }) }
    const type = String(event?.type || eventName || '')
    if (type === 'error') throw deepSeekStreamError(event.error || event)
    if (type === 'message_start') readDeepSeekUsage(usage, event.message?.usage)
    else if (type === 'content_block_start') {
      const contentBlock = event.content_block || {}
      if (contentBlock.type === 'text' && typeof contentBlock.text === 'string') text += contentBlock.text
    } else if (type === 'content_block_delta') {
      const delta = event.delta || {}
      if (delta.type === 'text_delta' && typeof delta.text === 'string') text += delta.text
    } else if (type === 'message_delta') {
      readDeepSeekUsage(usage, event.usage)
    } else if (type === 'message_stop') sawStop = true
  }
  if (!sawStop) throw newError('VISION_BAD_RESPONSE', { message: 'DeepSeek SSE 在 message_stop 之前结束', retryable: true })
  text = text.trim()
  if (!text) throw newError('VISION_BAD_RESPONSE', { message: 'DeepSeek SSE 中没有文字内容', retryable: true })
  return { text, usage }
}

async function callDeepSeekVision({ settings, prompt, frames, parseText, signal, fetchImpl, sleep, onRetry, timeoutMs: timeoutOverride = null }) {
  const request = buildDeepSeekVisionRequest({ settings, prompt, frames })
  if (typeof fetchImpl !== 'function') throw newError('VISION_SERVICE_UNAVAILABLE', { message: '运行环境没有 fetch' })
  const timeoutMs = Number.isFinite(Number(timeoutOverride)) && Number(timeoutOverride) > 0
    ? Number(timeoutOverride)
    : Math.max(1000, Number(settings.apiTimeoutSec) * 1000)
  let attempts = 0
  try {
    return await retryWithBackoff(async () => {
      attempts++
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
      const onAbort = () => controller.abort()
      if (signal) {
        if (signal.aborted) controller.abort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        if (signal?.aborted) throw newError('CANCELLED', { message: 'DeepSeek 请求已取消' })
        let response
        let rawText
        try {
          response = await fetchImpl(request.url, {
            method: 'POST', headers: request.headers, body: JSON.stringify(request.body), signal: controller.signal,
          })
          rawText = await response.text()
        } catch (error) {
          if (signal?.aborted) throw newError('CANCELLED', { message: 'DeepSeek 请求已取消', cause: error })
          if (timedOut) throw newError('VISION_TIMEOUT', { message: `DeepSeek 请求超过 ${timeoutMs}ms`, retryable: true, cause: error })
          throw normalizeVisionFailure(error)
        }
        if (!response.ok) {
          const error = classifyHttpStatus(response.status, rawText, { provider: 'vision' })
          error.retryAfterMs = retryAfterFromHeaders(response.headers)
          throw error
        }
        const parsedResponse = parseDeepSeekMessagesResponse(rawText, response.headers?.get?.('content-type') || '')
        const parsed = parsedModelOutput(parsedResponse.text, parseText)
        return {
          text: parsedResponse.text, parsed, usage: parsedResponse.usage,
          attempts, provider: 'deepseek', model: request.model,
        }
      } finally {
        clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
      }
    }, retryOptions(settings, { signal, sleep, onRetry }))
  } catch (error) {
    if (error instanceof VideoVisionError) { error.attempts = attempts; throw error }
    throw newError('VISION_SERVICE_UNAVAILABLE', { message: clipText(error?.message || 'DeepSeek 视觉调用失败', 240), cause: error })
  }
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
  askImpl = null,
} = {}) {
  const pre = preflightVision(settings)
  if (pre.kind === 'dsh') {
    return callDshVision({ settings, prompt, frames, nativeVideo, parseText, signal, askImpl, sleep, onRetry, timeoutMs: timeoutOverride })
  }
  if (pre.kind === 'deepseek') {
    if (nativeVideo) throw newError('NOT_CONFIGURED', { message: '原生视频模式目前只支持 Gemini' })
    return callDeepSeekVision({ settings, prompt, frames, parseText, signal, fetchImpl, sleep, onRetry, timeoutMs: timeoutOverride })
  }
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
