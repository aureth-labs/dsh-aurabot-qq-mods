// 唯一联网的地方：主人给的一个纯文本地址，抓下来存进书架。
// 默认关着；开了也只下「主人自己在命令里写的那个 URL」，不读消息、不上传任何内容。

import { decodeText } from './text.mjs'

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^(22[4-9]|23\d|24\d|25[0-5])\./,
]

const isPrivateHost = (host) => {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '')
  if (!h) return true
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true
  if (h === '::1' || h === '::' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)) return true
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return PRIVATE_V4.some((re) => re.test(h))
  return false
}

/**
 * 校验地址：只允许 http/https，且不许指向本机或内网——主人贴错地址时别把内网打进日志。
 * 返回 { ok, url } 或 { ok: false, error }。
 */
export function checkUrl(raw) {
  let url
  try {
    url = new URL(String(raw ?? '').trim())
  } catch {
    return { ok: false, error: '这不是一个网址' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: '只支持 http / https' }
  if (isPrivateHost(url.hostname)) return { ok: false, error: '不能指向本机或内网地址' }
  return { ok: true, url }
}

const TEXT_LIKE = /^(text\/|application\/(json|xml|octet-stream))/i

/**
 * 抓一个纯文本：带超时、限大小、限类型，最多跟几次跳转（每次跳转后重新校验目标）。
 * 返回 { ok: true, text, url, bytes } 或 { ok: false, error }。
 */
export async function fetchText(rawUrl, { timeoutMs = 15000, maxBytes = 8 * 1024 * 1024, fetchImpl = null } = {}) {
  const checked = checkUrl(rawUrl)
  if (!checked.ok) return checked
  // fetchImpl 只给测试注入用；生产就是全局 fetch（网络能力的唯一出口）。
  const doFetch = fetchImpl || ((input, init) => fetch(input, init))
  if (typeof doFetch !== 'function') return { ok: false, error: '运行环境没有 fetch' }

  let res
  try {
    res = await doFetch(checked.url.href, {
      redirect: 'follow',
      signal: AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || 15000)),
      headers: { accept: 'text/plain,text/markdown,text/html;q=0.5,*/*;q=0.1' },
    })
  } catch (error) {
    return { ok: false, error: `下载失败：${String((error && error.message) || error)}` }
  }

  // 跳转之后可能落到内网，最后再校验一次真实地址。
  if (res.url && res.url !== checked.url.href) {
    const again = checkUrl(res.url)
    if (!again.ok) return { ok: false, error: `跳到了不允许的地址：${again.error}` }
  }
  if (!res.ok) return { ok: false, error: `服务器返回 ${res.status}` }

  const type = String(res.headers?.get?.('content-type') || '')
  if (type && !TEXT_LIKE.test(type)) return { ok: false, error: `不是文本（${type}）；epub / pdf 请先转成 txt` }

  const declared = Number(res.headers?.get?.('content-length') || 0)
  if (declared && declared > maxBytes) return { ok: false, error: `文件 ${Math.round(declared / 1024)} KB，超过上限 ${Math.round(maxBytes / 1024)} KB` }

  const chunks = []
  let total = 0
  try {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          try { await reader.cancel() } catch { /* 取消失败也无所谓，后面直接报错 */ }
          return { ok: false, error: `超过上限 ${Math.round(maxBytes / 1024)} KB，已停止` }
        }
        chunks.push(Buffer.from(value))
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer())
      total = buf.length
      if (total > maxBytes) return { ok: false, error: `超过上限 ${Math.round(maxBytes / 1024)} KB` }
      chunks.push(buf)
    }
  } catch (error) {
    return { ok: false, error: `读取正文失败：${String((error && error.message) || error)}` }
  }

  const text = decodeText(Buffer.concat(chunks))
  if (!text.trim()) return { ok: false, error: '下载到的内容是空的' }
  return { ok: true, text, url: res.url || checked.url.href, bytes: total }
}
