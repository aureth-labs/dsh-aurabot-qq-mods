// 只认一种口子：OpenAI 那种 /v1/chat/completions，图放 image_url 里。
// 别的服务多半也兼容这个形状，不兼容就明说，不猜。
import { dataUrl, isRemote } from './image.mjs'

export const DEFAULT_QUESTION = '这张图里有什么？照实说，看不清就说看不清。'

export function endpointOf(base) {
  const raw = String(base ?? '').trim().replace(/\/+$/, '')
  if (!raw) return ''
  if (/\/chat\/completions$/.test(raw)) return raw
  if (/\/v1$/.test(raw)) return raw + '/chat/completions'
  return raw + '/v1/chat/completions'
}

export function buildBody({ model, mime, base64, url, question, maxTokens = 600 }) {
  const imageUrl = url ? String(url).trim() : dataUrl(mime, base64)
  return {
    model,
    max_tokens: maxTokens,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: String(question ?? '').trim() || DEFAULT_QUESTION },
          { type: 'image_url', image_url: { url: imageUrl } },
        ],
      },
    ],
  }
}

export function buildHeaders(apiKey) {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${String(apiKey ?? '').trim()}`,
  }
}

/** 从各家五花八门的回包里挖出那段话 */
export function parseReply(json) {
  const choice = json?.choices?.[0]
  const content = choice?.message?.content ?? choice?.text ?? json?.output_text ?? ''
  if (Array.isArray(content)) {
    const text = content
      .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
      .join('')
      .trim()
    return text
  }
  return String(content ?? '').trim()
}

export async function askVision(config, payload, { fetchImpl = fetch, timeoutMs = 45000 } = {}) {
  const endpoint = endpointOf(config.baseUrl)
  if (!endpoint) return { ok: false, why: '还没配服务地址' }
  if (!String(config.apiKey ?? '').trim()) return { ok: false, why: '还没配 key' }
  if (!String(config.model ?? '').trim()) return { ok: false, why: '还没配模型名' }

  const body = buildBody({
    model: String(config.model).trim(),
    mime: payload.mime,
    base64: payload.base64,
    url: payload.url,
    question: payload.question,
    maxTokens: Number(config.maxTokens) || 600,
  })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs))
  const send = typeof fetchImpl === 'function' ? fetchImpl : (u, o) => fetch(u, o)
  let res
  try {
    res = await send(endpoint, {
      method: 'POST',
      headers: buildHeaders(config.apiKey),
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (error) {
    const why = error?.name === 'AbortError' ? '等太久了，那边没回' : `连不上：${error.message}`
    return { ok: false, why }
  } finally {
    clearTimeout(timer)
  }

  const raw = await res.text()
  if (!res.ok) {
    const brief = raw.replace(/\s+/g, ' ').slice(0, 200)
    return { ok: false, why: `那边回 ${res.status}：${brief}` }
  }
  let json
  try {
    json = JSON.parse(raw)
  } catch {
    return { ok: false, why: '回来的不是能读的东西' }
  }
  const text = parseReply(json)
  if (!text) return { ok: false, why: '那边没给出话' }
  return { ok: true, text, usage: json?.usage ?? null }
}

export function describeTarget(source) {
  return isRemote(source) ? '网上的图' : '本机的图'
}
