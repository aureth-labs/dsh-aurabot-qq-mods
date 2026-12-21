// DeepSeek 官方 ASR（/v1/tools/asr，共用 Key）与 Whisper / 本地 OpenAI 兼容语音识别。
// 只在 asrEnabled 时由视频处理流程调用；失败只作为附加信息缺省，不阻塞画面分析。

import { readFile } from 'node:fs/promises'
import { VideoVisionError, newError, classifyHttpStatus, asVisionError } from './errors.mjs'
import { retryWithBackoff, defaultSleep } from './retry.mjs'
import { assertOutboundAllowed, clipText, parseEndpointUrl } from './security.mjs'

export const DEEPSEEK_ASR_DEFAULT_BASE = 'https://api.deepseek.com'
export const DEEPSEEK_ASR_MAX_SECONDS = 120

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

/** DeepSeek 官方语音识别地址：Base URL 可留空（默认 https://api.deepseek.com），自动补 /v1/tools/asr。 */
export function buildDeepSeekAsrUrl(rawBaseUrl = '') {
  const url = parseEndpointUrl(String(rawBaseUrl || '').trim() || DEEPSEEK_ASR_DEFAULT_BASE, 'DeepSeek 语音识别 API Base URL')
  let path = url.pathname.replace(/\/+$/, '')
  if (/\/v1\/tools\/asr$/i.test(path)) {
    // 已经写到完整端点
  } else if (/\/v1$/i.test(path)) {
    path += '/tools/asr'
  } else {
    path += '/v1/tools/asr'
  }
  url.pathname = path
  return url.href
}

export function speechApiKey(settings) {
  if (settings?.asrProvider === 'deepseek') return String(settings?.sharedApiKey || settings?.asrApiKey || '').trim()
  return String(settings?.asrApiKey || '').trim()
}

export function preflightSpeech(settings) {
  if (!settings.asrEnabled) return { enabled: false }
  const provider = settings.asrProvider
  if (!['deepseek', 'openai', 'local'].includes(provider)) throw newError('NOT_CONFIGURED', { message: '语音识别服务类型无效' })
  if (provider === 'deepseek') {
    const endpoint = buildDeepSeekAsrUrl(settings.asrBaseUrl)
    assertOutboundAllowed(endpoint, settings, 'DeepSeek 语音识别服务')
    if (!speechApiKey(settings)) {
      throw newError('MISSING_API_KEY', { message: 'DeepSeek 语音识别共用 API Key（或语音 API Key）未配置', userMessage: '看视频的本领还没配置完整，等主人补好后再来吧。' })
    }
    return { enabled: true, endpoint, provider, model: 'deepseek-asr' }
  }
  const endpoint = buildTranscriptionUrl(settings.asrBaseUrl)
  assertOutboundAllowed(endpoint, settings, '语音识别服务')
  if (!String(settings.asrModel || '').trim()) throw newError('NOT_CONFIGURED', { message: '语音识别模型名称为空' })
  if (provider === 'openai' && !String(settings.asrApiKey || '').trim()) {
    throw newError('MISSING_API_KEY', { message: '语音识别 API Key 未配置', userMessage: '看视频的本领还没配置完整，等主人补好后再来吧。' })
  }
  return { enabled: true, endpoint, provider, model: settings.asrModel }
}

/**
 * 解析 FFmpeg 生成的 RIFF/WAVE，仅供 DeepSeek ASR 分块用。
 * 在缓冲区里找到 fmt / data 块，不信任任何外部数据长度。
 */
export function parseWavBuffer(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || [])
  if (buf.length < 44 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
    throw newError('FFMPEG_FAILED', { message: '提取出的音频不是有效的 RIFF/WAVE' })
  }
  let offset = 12
  let fmt = null
  let dataStart = -1
  let dataSize = 0
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString('ascii')
    const size = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    if (size < 0 || start + size > buf.length) {
      if (id === 'data') { dataStart = start; dataSize = buf.length - start; break }
      throw newError('FFMPEG_FAILED', { message: 'WAV 分块长度超出文件范围' })
    }
    if (id === 'fmt ' && size >= 16) {
      fmt = {
        audioFormat: buf.readUInt16LE(start), channels: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4), byteRate: buf.readUInt32LE(start + 8),
        blockAlign: buf.readUInt16LE(start + 12), bitsPerSample: buf.readUInt16LE(start + 14),
      }
    } else if (id === 'data') { dataStart = start; dataSize = size; break }
    offset = start + size + (size % 2)
  }
  if (!fmt || dataStart < 0 || dataSize <= 0) throw newError('FFMPEG_FAILED', { message: 'WAV 缺少 fmt 或 data 块' })
  return { ...fmt, dataStart, dataSize }
}

function pcmWavBuffer(fmt, data) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(fmt.channels, 22)
  header.writeUInt32LE(fmt.sampleRate, 24)
  header.writeUInt32LE(fmt.byteRate, 28)
  header.writeUInt16LE(fmt.blockAlign, 32)
  header.writeUInt16LE(fmt.bitsPerSample, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

/**
 * DeepSeek ASR 单次限制：<=120 秒、<=8 MiB WAV。这里按 <=110 秒、<=7 MiB 的 PCM 数据安全分块；
 * 只有 DeepSeek 的服务没有逐词时间戳，因此每个分块用其起止时间作为近似时间段。
 */
export function splitPcmWavChunks(buffer, { maxDurationSec = 110, maxChunkBytes = 7 * 1024 * 1024 } = {}) {
  const wav = parseWavBuffer(buffer)
  if (wav.audioFormat !== 1 || wav.bitsPerSample !== 16 || wav.channels !== 1 || wav.sampleRate !== 16000) {
    throw newError('FFMPEG_FAILED', { message: 'DeepSeek ASR 需要 16kHz 单声道 PCM16 WAV' })
  }
  const frameBytes = wav.blockAlign
  if (!frameBytes) throw newError('FFMPEG_FAILED', { message: 'WAV blockAlign 无效' })
  const usable = wav.dataSize - (wav.dataSize % frameBytes)
  const maxBytesByDuration = Math.floor(Number(maxDurationSec) * wav.sampleRate) * frameBytes
  const maxBytesBySize = Math.floor(Number(maxChunkBytes) / frameBytes) * frameBytes
  const step = Math.max(frameBytes, Math.min(maxBytesByDuration, maxBytesBySize))
  const chunks = []
  const dataEnd = wav.dataStart + usable
  for (let start = wav.dataStart, index = 0; start < dataEnd; start += step, index++) {
    const end = Math.min(dataEnd, start + step)
    const data = buffer.subarray(start, end)
    const durationSec = data.length / (wav.sampleRate * frameBytes)
    chunks.push({
      index,
      buffer: pcmWavBuffer(wav, data),
      startSec: Math.round((index * step / (wav.sampleRate * frameBytes)) * 1000) / 1000,
      durationSec: Math.round(durationSec * 1000) / 1000,
    })
  }
  if (!chunks.length) throw newError('FFMPEG_FAILED', { message: 'WAV 不包含 PCM 音频数据' })
  return chunks
}

async function transcribeDeepSeekBuffer({ audio, settings, preflight, offsetSec, signal, fetchImpl, sleep, onRetry }) {
  const chunks = splitPcmWavChunks(audio)
  const timeoutMs = Math.max(1000, Number(settings.apiTimeoutSec) * 1000)
  const key = speechApiKey(settings)
  const segments = []
  const texts = []
  for (const chunk of chunks) {
    const form = new FormData()
    form.append('file', new Blob([chunk.buffer], { type: 'audio/wav' }), 'recording.wav')
    const result = await retryWithBackoff(async () => {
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
          response = await fetchImpl(preflight.endpoint, {
            method: 'POST', headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
            body: form, signal: controller.signal,
          })
        } catch (error) {
          if (signal?.aborted) throw newError('CANCELLED', { message: '语音识别已取消', cause: error })
          if (timedOut) throw newError('ASR_TIMEOUT', { message: `DeepSeek ASR 请求超过 ${timeoutMs}ms`, retryable: true, cause: error })
          throw newError('ASR_SERVICE_UNAVAILABLE', { message: `DeepSeek ASR 网络错误：${error?.name || 'Error'}`, retryable: true, cause: error })
        }
        const rawText = await response.text()
        if (!response.ok) {
          const error = classifyHttpStatus(response.status, rawText, { provider: 'api' })
          error.retryAfterMs = retryAfterFromHeaders(response.headers)
          throw error
        }
        let json
        try { json = JSON.parse(rawText) } catch { throw newError('ASR_BAD_RESPONSE', { message: 'DeepSeek ASR 返回的不是合法 JSON', retryable: true }) }
        if (!json || typeof json !== 'object' || typeof json.text !== 'string') {
          throw newError('ASR_BAD_RESPONSE', { message: 'DeepSeek ASR 返回里没有 text 字段', retryable: true })
        }
        return clipText(json.text, 30_000)
      } finally {
        clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
      }
    }, { maxRetries: settings.maxRetries, signal, sleep, baseDelayMs: 400, onRetry })
    const text = String(result || '').trim()
    if (!text) continue
    texts.push(text)
    const start = Math.round((Math.max(0, Number(offsetSec) || 0) + chunk.startSec) * 1000) / 1000
    segments.push({ start, end: Math.round((start + chunk.durationSec) * 1000) / 1000, text })
  }
  return {
    status: 'ok', provider: 'deepseek', model: 'deepseek-asr',
    text: clipText(texts.join('\n'), 30_000),
    segments,
    language: settings.asrLanguage && settings.asrLanguage !== 'auto' ? settings.asrLanguage : '',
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
  if (settings.asrProvider === 'deepseek') {
    return transcribeDeepSeekBuffer({ audio, settings, preflight, offsetSec, signal, fetchImpl, sleep, onRetry })
  }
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
