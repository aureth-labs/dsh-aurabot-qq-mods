// Whisper / 本地 OpenAI 兼容语音识别。只在 asrEnabled 时由视频处理流程调用。
// 失败只作为附加信息缺省，不阻塞画面分析。

import { readFile } from 'node:fs/promises'
import { VideoVisionError, newError, classifyHttpStatus, asVisionError } from './errors.mjs'
import { retryWithBackoff, defaultSleep } from './retry.mjs'
import { assertOutboundAllowed, clipText, parseEndpointUrl } from './security.mjs'

export function buildTranscriptionUrl(rawBaseUrl) {
  const url = parseEndpointUrl(rawBaseUrl, '语音识别 API Base URL')
  let path = url.pathname.replace(/\/+$/, '')
  if (/\/audio\/transcriptions$/i.test(path)) {
    // 已经写到完整端点，保持原样。
  } else if (!path) {
    path = '/v1/audio/transcriptions'
  } else {
    path += '/audio/transcriptions'
  }
  url.pathname = path
  return url.href
}

export function preflightSpeech(settings) {
  if (!settings.asrEnabled) return { enabled: false }
  const provider = settings.asrProvider
  if (!['openai', 'local'].includes(provider)) throw newError('NOT_CONFIGURED', { message: '语音识别服务类型无效' })
  const endpoint = buildTranscriptionUrl(settings.asrBaseUrl)
  assertOutboundAllowed(endpoint, settings, '语音识别服务')
  if (!String(settings.asrModel || '').trim()) throw newError('NOT_CONFIGURED', { message: '语音识别模型名称为空' })
  if (provider === 'openai' && !String(settings.asrApiKey || '').trim()) {
    throw newError('MISSING_API_KEY', { message: '语音识别 API Key 未配置', userMessage: '看视频的本领还没配置完整，等主人补好后再来吧。' })
  }
  return { enabled: true, endpoint, provider, model: settings.asrModel }
}

function retryAfterFromHeaders(headers) {
  const raw = headers?.get?.('retry-after') || headers?.['retry-after']
  if (!raw) return 0
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(10_000, Math.round(seconds * 1000))
  const date = Date.parse(String(raw))
  return Number.isFinite(date) ? Math.min(10_000, Math.max(0, date - Date.now())) : 0
}

export function normalizeSpeechSegments(rawSegments, offsetSec = 0) {
  const out = []
  if (!Array.isArray(rawSegments)) return out
  for (const item of rawSegments.slice(0, 2000)) {
    if (!item || typeof item !== 'object') continue
    let start = Number(item.start ?? item.start_time)
    let end = Number(item.end ?? item.end_time)
    const text = clipText(item.text ?? item.transcript ?? '', 1500)
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end < start) continue
    start = Math.max(0, start)
    end = Math.max(start, end)
    const base = Math.max(0, Number(offsetSec) || 0)
    out.push({
      start: Math.round((start + base) * 1000) / 1000,
      end: Math.round((end + base) * 1000) / 1000,
      text,
    })
  }
  return out.sort((a, b) => a.start - b.start)
}

export function parseSpeechResponse(json, { offsetSec = 0, languageHint = '' } = {}) {
  if (!json || typeof json !== 'object') throw newError('ASR_BAD_RESPONSE', { message: '语音识别返回的不是 JSON 对象', retryable: true })
  const segments = normalizeSpeechSegments(json.segments, offsetSec)
  let text = clipText(json.text ?? json.transcript ?? '', 30_000)
  if (!text && segments.length) text = clipText(segments.map((item) => item.text).join(' '), 30_000)
  if (!text && !segments.length) throw newError('ASR_BAD_RESPONSE', { message: '语音识别返回里没有文字', retryable: true })
  const language = clipText(json.language || (languageHint && languageHint !== 'auto' ? languageHint : ''), 32)
  return { text, segments, language }
}

export async function transcribeAudio({
  audioPath,
  settings,
  offsetSec = 0,
  signal = null,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  onRetry = null,
} = {}) {
  const preflight = preflightSpeech(settings)
  if (!preflight.enabled) return { status: 'disabled', text: '', segments: [] }
  if (typeof fetchImpl !== 'function') throw newError('ASR_SERVICE_UNAVAILABLE', { message: '运行环境没有 fetch', retryable: false })
  const audio = await readFile(audioPath)
  const form = new FormData()
  form.append('file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav')
  form.append('model', String(settings.asrModel).trim())
  form.append('response_format', 'verbose_json')
  form.append('timestamp_granularities[]', 'segment')
  if (settings.asrLanguage && settings.asrLanguage !== 'auto') form.append('language', settings.asrLanguage)
  const headers = { Accept: 'application/json' }
  if (settings.asrApiKey) headers.Authorization = `Bearer ${settings.asrApiKey}`
  const timeoutMs = Math.max(1000, Number(settings.apiTimeoutSec) * 1000)

  return retryWithBackoff(async () => {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    const onAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      if (signal?.aborted) throw newError('CANCELLED', { message: '语音识别已取消' })
      let response
      try {
        response = await fetchImpl(preflight.endpoint, { method: 'POST', headers, body: form, signal: controller.signal })
      } catch (error) {
        if (signal?.aborted) throw newError('CANCELLED', { message: '语音识别已取消', cause: error })
        if (timedOut) throw newError('ASR_TIMEOUT', { message: `语音识别请求超过 ${timeoutMs}ms`, retryable: true, cause: error })
        throw newError('ASR_SERVICE_UNAVAILABLE', { message: `语音识别网络错误：${error?.name || 'Error'}`, retryable: true, cause: error })
      }
      const rawText = await response.text()
      if (!response.ok) {
        const error = classifyHttpStatus(response.status, rawText, { provider: 'api' })
        error.retryAfterMs = retryAfterFromHeaders(response.headers)
        // 语音接口的通用错误码改挂 ASR_ 前缀，避免日志里误以为是视觉模型。
        if (['ASR_AUTH', 'ASR_MODEL_NOT_FOUND', 'ASR_QUOTA', 'ASR_RATE_LIMIT', 'ASR_TIMEOUT', 'ASR_SERVICE_UNAVAILABLE', 'ASR_BAD_RESPONSE'].includes(error.code)) throw error
        throw newError('ASR_BAD_RESPONSE', { message: error.message, adminDetail: error.adminDetail, retryable: error.retryable, retryAfterMs: error.retryAfterMs })
      }
      let json
      try { json = JSON.parse(rawText) } catch { throw newError('ASR_BAD_RESPONSE', { message: '语音识别返回的不是合法 JSON', retryable: true }) }
      const parsed = parseSpeechResponse(json, { offsetSec, languageHint: settings.asrLanguage })
      return { status: 'ok', provider: settings.asrProvider, model: settings.asrModel, ...parsed }
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
  }, {
    maxRetries: settings.maxRetries,
    signal,
    sleep,
    baseDelayMs: 400,
    onRetry,
  })
}

