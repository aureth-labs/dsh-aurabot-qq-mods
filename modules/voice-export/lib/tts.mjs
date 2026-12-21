// 合成一段文字，拿回音频字节。
// 只做一件事：把「念这一句」发出去，把音频拿回来。
// 走的是用户自己填的 TTS 服务（默认 Breeze Blue，因为它直接回 MP3）。

export const BREEZE_BASE = 'https://api.breeze.blue'
export const BREEZE_FORMAT = 'mp3_24000_128'

/** 设置够不够开一次合成 */
export function ttsReady(settings = {}) {
  const key = String(settings.apiKey ?? '').trim()
  const voice = String(settings.voiceId ?? '').trim()
  const url = String(settings.apiUrl ?? '').trim()
  if (!url && !(key && voice)) return false
  return Boolean(key || url)
}

/** 报错时给人看的一句话，别把 key 带出去 */
export function describeMissing(settings = {}) {
  const url = String(settings.apiUrl ?? '').trim()
  if (!url) {
    const key = String(settings.apiKey ?? '').trim()
    const voice = String(settings.voiceId ?? '').trim()
    if (!key && !voice) return '还没配 TTS：填 API Key 和音色 ID，或者填一个自定义接口地址'
    if (!key) return '还没填 API Key'
    return '还没填音色 ID'
  }
  return '还没配 TTS'
}

/**
 * 念一句。
 * @returns {Promise<{ buffer: Buffer, format: 'mp3'|'wav' }>}
 */
export async function synthesize(text, settings = {}, { timeoutMs = 90000 } = {}) {
  const line = String(text ?? '').trim()
  if (!line) throw new Error('空的，没什么可念的')
  if (!ttsReady(settings)) throw new Error(describeMissing(settings))

  const custom = String(settings.apiUrl ?? '').trim()
  if (custom) return await synthCustom(line, custom, settings, timeoutMs)
  return await synthBreeze(line, settings, timeoutMs)
}

/** Breeze Blue：POST /v1/text-to-speech/<音色>?output_format=mp3_24000_128 */
async function synthBreeze(text, settings, timeoutMs) {
  const key = String(settings.apiKey ?? '').trim()
  const voice = encodeURIComponent(String(settings.voiceId ?? '').trim())
  const base = (String(settings.apiBase ?? '').trim() || BREEZE_BASE).replace(/\/+$/, '')
  const format = String(settings.outputFormat ?? '').trim() || BREEZE_FORMAT
  const url = `${base}/v1/text-to-speech/${voice}?output_format=${encodeURIComponent(format)}`

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      text,
      model_id: String(settings.model ?? '').trim() || 'breeze-tts-2',
      language_code: String(settings.language ?? '').trim() || 'zh',
      instructions: String(settings.instructions ?? ''),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`TTS 回了 HTTP ${res.status}：${body.slice(0, 160)}`)
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  if (buffer.length < 400) throw new Error('TTS 回的音频太短，可能是失败了')
  return { buffer, format: format.startsWith('wav') ? 'wav' : 'mp3' }
}

/**
 * 自定义接口：把 text 发过去，回音频字节。
 * 支持两种写法：
 * - {text} → 直接把文字放 JSON 里发过去
 * - 网址里有 {text} 占位 → 换成 URL 编码后的文字，GET 过去
 */
async function synthCustom(text, apiUrl, settings, timeoutMs) {
  const key = String(settings.apiKey ?? '').trim()
  const headers = {}
  if (key) {
    const header = String(settings.apiKeyHeader ?? '').trim() || 'authorization'
    headers[header.toLowerCase()] = header.toLowerCase() === 'authorization' ? /^bearer /i.test(key) ? key : `Bearer ${key}` : key
  }

  let res
  if (apiUrl.includes('{text}')) {
    res = await fetch(apiUrl.replace('{text}', encodeURIComponent(text)), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } else {
    headers['content-type'] = 'application/json'
    res = await fetch(apiUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text,
        voice_id: String(settings.voiceId ?? '').trim() || undefined,
        model: String(settings.model ?? '').trim() || undefined,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`接口回了 HTTP ${res.status}：${body.slice(0, 160)}`)
  }
  const type = String(res.headers.get('content-type') ?? '').toLowerCase()
  const buffer = Buffer.from(await res.arrayBuffer())
  if (buffer.length < 400) throw new Error('接口回的音频太短，可能是失败了')
  const format = type.includes('wav') || buffer.subarray(0, 4).toString('latin1') === 'RIFF' ? 'wav' : 'mp3'
  return { buffer, format }
}

/** 带一点耐心的合成：网络抖一下就重试，别整条废掉 */
export async function synthesizeWithRetry(text, settings, options = {}) {
  const tries = Math.max(1, Number(options.tries) || 3)
  let lastError = null
  for (let i = 1; i <= tries; i++) {
    try {
      return await synthesize(text, settings, options)
    } catch (error) {
      lastError = error
      if (options.onRetry) options.onRetry(i, error)
      if (i < tries) await sleep(800 * i)
    }
  }
  throw lastError || new Error('合成失败')
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)))
}
