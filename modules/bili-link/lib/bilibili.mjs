import { createHash } from 'node:crypto'

const API_ORIGIN = 'https://api.bilibili.com'
const SHORT_HOST = 'b23.tv'
const MIXIN_TABLE = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
]
const TOKEN_RE = /(https?:\/\/[^\s<>"'，。！？、；：）】》]+)|((?:www\.|m\.)?(?:bilibili\.com|b23\.tv)\/[^\s<>"'，。！？、；：）】》]+)|(?<![0-9A-Za-z])(BV[0-9A-HJ-NP-Za-km-z]{10})(?![0-9A-Za-z])|(?<![0-9A-Za-z])(av\d+)(?![0-9A-Za-z])/gi
const DEFAULT_TIMEOUT_MS = 10000
const MAX_LINKS = 10
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

function defaultFetch(url, init) {
  return fetch(url, init)
}

export class BiliError extends Error {
  constructor(message, { code } = {}) {
    super(message)
    this.name = 'BiliError'
    if (code !== undefined) this.code = code
  }
}

export function refKey(ref) {
  if (!ref) return ''
  if (ref.kind === 'short') return `short:${ref.url}`
  if (ref.bvid) return `bv:${ref.bvid}:${ref.page || 1}`
  return `av:${ref.aid}:${ref.page || 1}`
}

function normalizePage(value) {
  const page = Number.parseInt(value, 10)
  return Number.isFinite(page) && page > 0 ? page : 1
}

function parsePage(url) {
  return normalizePage(url.searchParams.get('p') || '1')
}

function parseUrlToRef(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (host === SHORT_HOST) {
    if (!url.pathname || url.pathname === '/') return null
    return { kind: 'short', url: url.href }
  }
  if (host !== 'bilibili.com' && !host.endsWith('.bilibili.com')) return null
  let pathname
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    pathname = url.pathname
  }
  const bvid = pathname.match(/\/video\/(BV[0-9A-HJ-NP-Za-km-z]{10})/)
  if (bvid) return { kind: 'video', bvid: bvid[1], page: parsePage(url) }
  const aid = pathname.match(/\/video\/av(\d+)/i)
  if (aid) return { kind: 'video', aid: Number(aid[1]), page: parsePage(url) }
  return null
}

function trimToken(token) {
  return token.replace(/[).,;!?\]}'"]+$/g, '')
}

export function extractVideoRefs(text, { limit = MAX_LINKS } = {}) {
  const refs = []
  const seen = new Set()
  const cap = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : MAX_LINKS
  for (const match of String(text ?? '').matchAll(TOKEN_RE)) {
    if (refs.length >= cap) break
    const rawUrl = match[1] ?? match[2]
    const bareBv = match[3]
    const bareAv = match[4]
    let ref = null
    if (rawUrl) {
      const token = trimToken(rawUrl)
      if (!token) continue
      ref = parseUrlToRef(/^https?:\/\//i.test(token) ? token : `https://${token}`)
    } else if (bareBv) {
      if (bareBv.startsWith('BV')) ref = { kind: 'video', bvid: bareBv, page: 1 }
    } else if (bareAv) {
      const aid = Number(bareAv.slice(2))
      if (Number.isSafeInteger(aid) && aid > 0) ref = { kind: 'video', aid, page: 1 }
    }
    if (!ref) continue
    const key = refKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    refs.push(ref)
  }
  return refs
}

function networkError(error) {
  if (error instanceof BiliError) return error
  const code = error?.cause?.code || error?.code
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return new BiliError('请求 B站超时或已取消。')
  }
  return new BiliError(code ? `无法连接 B站：${code}` : '无法连接 B站，请检查网络。')
}

function headersFor(url, cookie = '') {
  const host = new URL(url).hostname.toLowerCase()
  const headers = {
    'User-Agent': UA,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  }
  if (host === 'bilibili.com' || host.endsWith('.bilibili.com') || host === 'hdslb.com' || host.endsWith('.hdslb.com')) {
    headers.Referer = 'https://www.bilibili.com/'
  }
  if (host === 'api.bilibili.com' && cookie) headers.Cookie = cookie
  return headers
}

async function requestJson(url, { cookie = '', signal, fetchImpl }) {
  let response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: headersFor(url, cookie),
      signal,
      redirect: 'manual',
    })
  } catch (error) {
    throw networkError(error)
  }
  if (!response.ok) {
    if (response.status === 412) throw new BiliError('B站接口返回 HTTP 412（访问被风控/拦截），请稍后再试。', { code: 412 })
    if (response.status === 429) throw new BiliError('B站接口返回 HTTP 429（请求过于频繁），请稍后再试。', { code: 429 })
    throw new BiliError(`B站接口返回 HTTP ${response.status}。`, { code: response.status })
  }
  try {
    return await response.json()
  } catch {
    throw new BiliError('B站接口返回了无法解析的内容（可能被风控）。')
  }
}

function unwrap(json) {
  if (!json || typeof json !== 'object') throw new BiliError('B站接口返回了空数据。')
  if (json.code !== 0) {
    const message = typeof json.message === 'string' && json.message ? json.message : '未知错误'
    throw new BiliError(`B站接口返回错误（${json.code}）：${message}`, { code: json.code })
  }
  if (json.data == null) throw new BiliError('B站接口没有返回数据。')
  return json.data
}

async function fetchView(ref, { signal, fetchImpl }) {
  const params = new URLSearchParams()
  if (ref.bvid) params.set('bvid', ref.bvid)
  else if (ref.aid) params.set('aid', String(ref.aid))
  else throw new BiliError('缺少视频标识。')
  const json = await requestJson(`${API_ORIGIN}/x/web-interface/view?${params}`, { signal, fetchImpl })
  return unwrap(json)
}

function extractWbiFilename(url) {
  try {
    return new URL(url, API_ORIGIN).pathname.split('/').pop()?.split('.')[0] || ''
  } catch {
    return ''
  }
}

export function mixinKeyFromUrls(imgUrl, subUrl) {
  const raw = `${extractWbiFilename(imgUrl)}${extractWbiFilename(subUrl)}`
  if (raw.length < 64) throw new BiliError('B站 WBI 密钥格式异常。')
  return [...MIXIN_TABLE].map((index) => raw[index]).join('').slice(0, 32)
}

export function signQuery(params, mixinKey, wts = Math.floor(Date.now() / 1000)) {
  const sanitized = {}
  for (const [key, value] of Object.entries(params || {})) {
    sanitized[key] = String(value).replace(/[!'()*]/g, '')
  }
  sanitized.wts = String(wts)
  const query = Object.keys(sanitized)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(sanitized[key])}`)
    .join('&')
  const rid = createHash('md5').update(`${query}${mixinKey}`).digest('hex')
  return `${query}&w_rid=${rid}`
}

async function fetchMixinKey({ signal, fetchImpl }) {
  const json = await requestJson(`${API_ORIGIN}/x/web-interface/nav`, { signal, fetchImpl })
  const wbi = json?.data?.wbi_img
  if (!wbi) throw new BiliError('B站没有返回 WBI 签名信息。')
  return mixinKeyFromUrls(wbi.img_url, wbi.sub_url)
}

async function fetchPlayer({ bvid, cid, cookie, signal, fetchImpl }) {
  const mixinKey = await fetchMixinKey({ signal, fetchImpl })
  const query = signQuery({ bvid, cid }, mixinKey)
  const json = await requestJson(`${API_ORIGIN}/x/player/wbi/v2?${query}`, { cookie, signal, fetchImpl })
  return unwrap(json)
}

async function resolveShortLink(shortUrl, { signal, fetchImpl }) {
  let current = shortUrl
  for (let hop = 0; hop < 3; hop += 1) {
    let response
    try {
      response = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
        signal,
      })
    } catch (error) {
      throw networkError(error)
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      try {
        await response.body?.cancel()
      } catch {
        // The redirect response may have no readable body.
      }
      if (!location) throw new BiliError('B站短链接没有返回跳转地址。')
      let next
      try {
        next = new URL(location, current)
      } catch {
        throw new BiliError('B站短链接跳转地址无效。')
      }
      const nextRef = parseUrlToRef(next.href)
      if (nextRef?.kind === 'video') return nextRef
      if (nextRef?.kind === 'short') {
        current = nextRef.url
        continue
      }
      throw new BiliError('B站短链接没有指向支持的视频页面。')
    }
    try {
      await response.body?.cancel()
    } catch {
      // Nothing to release.
    }
    throw new BiliError(`B站短链接没有跳转（HTTP ${response.status}）。`)
  }
  throw new BiliError('B站短链接跳转次数过多。')
}

function isChineseSubtitle(subtitle) {
  const lan = String(subtitle?.lan || '').toLowerCase()
  const doc = String(subtitle?.lan_doc || '')
  return lan.startsWith('zh') || lan.startsWith('ai-zh') || /中文|汉语|简中|繁中/.test(doc)
}

export function selectSubtitle(subtitles) {
  const list = Array.isArray(subtitles)
    ? subtitles.filter((subtitle) => subtitle && typeof subtitle.subtitle_url === 'string' && subtitle.subtitle_url)
    : []
  if (!list.length) return null
  return (
    list.find((subtitle) => isChineseSubtitle(subtitle) && !subtitle.is_lock) ||
    list.find((subtitle) => isChineseSubtitle(subtitle)) ||
    list.find((subtitle) => !subtitle.is_lock) ||
    list[0]
  )
}

function normalizeSubtitleUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) throw new BiliError('字幕地址为空。')
  const value = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl
  let url
  try {
    url = new URL(value)
  } catch {
    throw new BiliError('字幕地址无效。')
  }
  if (url.protocol !== 'https:') throw new BiliError('字幕地址不是 HTTPS，已拒绝读取。')
  const host = url.hostname.toLowerCase()
  if (host !== 'bilibili.com' && !host.endsWith('.bilibili.com') && host !== 'hdslb.com' && !host.endsWith('.hdslb.com')) {
    throw new BiliError('字幕地址不在 B站域名内，已拒绝读取。')
  }
  return url.href
}

async function fetchSubtitle(url, { signal, fetchImpl }) {
  const safeUrl = normalizeSubtitleUrl(url)
  const json = await requestJson(safeUrl, { signal, fetchImpl })
  const body = json?.body
  if (!Array.isArray(body)) throw new BiliError('B站字幕内容格式异常。')
  return body
    .map((item) => (typeof item?.content === 'string' ? item.content.trim() : ''))
    .filter(Boolean)
    .join('\n')
}

function resolveInputRef(input) {
  if (input && typeof input === 'object') {
    if (input.kind === 'video' && (input.bvid || input.aid)) {
      return {
        kind: 'video',
        ...(input.bvid ? { bvid: String(input.bvid) } : { aid: Number(input.aid) }),
        page: normalizePage(input.page),
      }
    }
    if (input.kind === 'short' && typeof input.url === 'string') {
      return { kind: 'short', url: input.url }
    }
  }
  return extractVideoRefs(String(input ?? ''), { limit: 1 })[0] || null
}

export async function readBiliVideo(input, options = {}) {
  const { cookie = '', timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = defaultFetch } = options
  const timeout = Number(timeoutMs)
  const signal = AbortSignal.timeout(
    Number.isFinite(timeout) && timeout > 0 ? Math.min(30000, Math.max(500, Math.trunc(timeout))) : DEFAULT_TIMEOUT_MS,
  )
  let ref = resolveInputRef(input)
  if (!ref) throw new BiliError('没有找到可识别的 B站视频链接或 BV 号。')
  if (ref.kind === 'short') ref = await resolveShortLink(ref.url, { signal, fetchImpl })
  if (!ref || ref.kind !== 'video') throw new BiliError('没有找到可识别的 B站视频链接或 BV 号。')

  const view = await fetchView(ref, { signal, fetchImpl })
  const pages = Array.isArray(view.pages) ? view.pages : []
  const pageCount = pages.length || 1
  const page = normalizePage(ref.page)
  let selectedPage = pages.find((item) => Number(item.page) === page) || null
  if (!selectedPage && page === 1) selectedPage = pages[0] || null
  if (!selectedPage && page > 1) throw new BiliError(`该视频没有第 ${page} P（共 ${pageCount} P）。`)
  const cid = selectedPage?.cid ?? view.cid
  if (!cid) throw new BiliError('B站视频信息里没有找到 cid。')
  const bvid = view.bvid || ref.bvid || ''
  const aid = Number(view.aid ?? ref.aid) || 0
  const url = bvid
    ? `https://www.bilibili.com/video/${bvid}/?p=${page}`
    : `https://www.bilibili.com/video/av${aid}/?p=${page}`

  const result = {
    id: { bvid, aid },
    title: String(view.title || '未命名视频'),
    uploader: String(view.owner?.name || ''),
    duration: Number(view.duration) || 0,
    description: String(view.desc || ''),
    page,
    pageCount,
    partTitle: String(selectedPage?.part || ''),
    url,
    stats: {
      view: Number(view.stat?.view) || 0,
      like: Number(view.stat?.like) || 0,
      reply: Number(view.stat?.reply) || 0,
    },
    cookieProvided: Boolean(cookie),
    subtitle: { status: 'none', text: '', langDoc: '', totalChars: 0, error: '' },
  }

  try {
    const player = await fetchPlayer({ bvid, cid, cookie, signal, fetchImpl })
    const subtitles = player?.subtitle?.subtitles
    const needLogin = Boolean(player?.need_login_subtitle)
    const selected = selectSubtitle(subtitles)
    if (selected) {
      const langDoc = String(selected.lan_doc || selected.lan || '字幕')
      try {
        const text = await fetchSubtitle(selected.subtitle_url, { signal, fetchImpl })
        result.subtitle = {
          status: 'ok',
          text,
          langDoc,
          totalChars: Array.from(text).length,
          error: '',
        }
      } catch (error) {
        result.subtitle = {
          status: 'error',
          text: '',
          langDoc,
          totalChars: 0,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    } else if (needLogin) {
      result.subtitle = { status: 'need_login', text: '', langDoc: '', totalChars: 0, error: '' }
    }
  } catch (error) {
    result.subtitle = {
      status: 'error',
      text: '',
      langDoc: '',
      totalChars: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  return result
}
