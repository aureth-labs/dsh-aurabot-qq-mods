// 生图：OpenAI 兼容接口 / 自定义接口 / MiniMax H3。
//
// 2026-11-30 从插件内部 src/features/imagegen.js 抽出来重写，自己维护一份，
// 使模块不再依赖插件内部源码（上架要求）。
//
// ★ 和原版的差别 ★
//   · 去掉 Codex 订阅（那是插件自己的登录体系，模块用不上）
//   · 去掉「本地接口 / 外部生图模块」两条分支（模块调不到那些东西）
//   · 保留真正会被用到的三条：openai（含备用接口切换）、custom、minimax
//   · 尺寸 / GIF / 参考图的行为和原版一致，这样画图模块不用改调用方式

import { mimeOf } from './common.mjs'
import { fetchImage } from './net.mjs'

// ---------------- 尺寸 ----------------

export const SHAPE_SIZE = {
  square: '1024x1024',
  portrait: '1024x1536',
  landscape: '1536x1024',
  wide: '1536x864',
}

/** 面板能选的常用尺寸。自定义接口仍可用任意 WxH。 */
export const SIZE_OPTIONS = ['512x512', '768x1024', '1024x768', '1024x1024', '1024x1536', '1536x1024', '1536x864', '2048x2048', '4096x4096']

/** 把 "1024×1024" / "1024*1024" 这类写法统一成 "1024x1024"；不合法返回空串。 */
export function normalizeRequestedSize (value) {
  const s = String(value || '').trim().toLowerCase().replace(/[×*]/g, 'x').replace(/\s+/g, '')
  const m = /^(\d{3,5})x(\d{3,5})$/.exec(s)
  return m ? `${m[1]}x${m[2]}` : ''
}

/** 挑构图：明确给的优先，其次配置里的，最后兜底 portrait。 */
export function pickShape (shape, config) {
  if (Object.hasOwn(SHAPE_SIZE, shape)) return shape
  return Object.hasOwn(SHAPE_SIZE, config?.shape) ? config.shape : 'portrait'
}

/** 构图 → 具体尺寸。 */
export function imageSizeFor (shape, config) {
  return SHAPE_SIZE[pickShape(shape, config)] || config?.size || '1024x1024'
}

/** "1024x768" → { width: '1024', height: '768' }。 */
function dimsOf (size) {
  const m = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(String(size || ''))
  return m ? { width: m[1], height: m[2] } : { width: '', height: '' }
}

// ---------------- GIF ----------------

export const GIF_FIELDS = { output_format: 'gif', frame_count: 8, frame_duration_ms: 200 }

export const gifError = (message) => Object.assign(new Error(message), { gifRequestError: true })

/** GIF 该用多大：比静态图小一圈，不然 8 帧加起来太大。 */
export function gifSizeFor (shape, config) {
  return ({ square: '512x512', portrait: '384x576', landscape: '576x384', wide: '768x432' })[pickShape(shape, config)] || '512x512'
}

/**
 * 数一张 GIF 有几帧（沿着 GIF 块结构跳，不解码像素）。
 *
 * 为什么要数：接口可能「答应当 GIF」但实际返回一张静态图，
 * 那种情况要报错而不是发一张不动的图出去。
 *
 * @param {Buffer} buf
 * @returns {number} 帧数；不是合法 GIF 返回 0
 */
export function gifFrameCount (buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 14 || !/^GIF8[79]a$/.test(buf.toString('ascii', 0, 6)) || !buf.readUInt16LE(6) || !buf.readUInt16LE(8)) return 0
  let p = 13 + ((buf[10] & 128) ? 3 * (1 << ((buf[10] & 7) + 1)) : 0)
  let frames = 0
  const skipBlocks = () => {
    while (p < buf.length) {
      const n = buf[p++]
      if (!n) return true
      p += n
      if (p > buf.length) return false
    }
    return false
  }
  while (p < buf.length) {
    const tag = buf[p++]
    if (tag === 0x3b) return frames
    if (tag === 0x21) { if (p >= buf.length) return 0; p++; if (!skipBlocks()) return 0 }
    else if (tag === 0x2c) {
      if (p + 9 > buf.length || !buf.readUInt16LE(p + 4) || !buf.readUInt16LE(p + 6)) return 0
      const packed = buf[p + 8]; p += 9
      if (packed & 128) p += 3 * (1 << ((packed & 7) + 1))
      if (p >= buf.length || buf[p] < 2 || buf[p] > 8) return 0
      p++
      if (!buf[p] || !skipBlocks()) return 0
      frames++
    } else return 0
  }
  return 0
}

/** 格式参数归一化：只认 static / gif。 */
function drawFormat (format) {
  if (format == null || format === '' || format === 'static') return 'static'
  if (format === 'gif') return 'gif'
  throw gifError('图片格式只支持 static（静态）或 gif（动图）')
}

// ---------------- 错误 ----------------

const UNSUPPORTED_REFERENCE = '这个生图服务不支持参考图'

/**
 * 把接口的错误响应变成一句人话，并打上标记给上层判断要不要切备用。
 */
function serviceError (status, message, image) {
  if (image && [400, 422].includes(status)) {
    const match = message.match(/(?:at most|max(?:imum)?(?: of)?|up to|only|最多|只支持|仅支持)\s*([1-8])\s*(?:(?:input|reference)\s*)?(?:images?|张)/i)
    const single = /(?:only (?:one|a single) (?:input )?image|(?:multiple images|image array|image\[\]).*(?:not support|unsupported)|(?:not support|unsupported).*multiple images|(?:最多|只支持|仅支持).*一张)/i.test(message)
    const limit = match ? Number(match[1]) : single ? 1 : 0
    if (limit) return Object.assign(new Error(`这个生图服务最多支持 ${limit} 张参考图`), { code: limit === 1 ? 'SINGLE_REFERENCE_ONLY' : 'REFERENCE_LIMIT', referenceLimit: limit })
  }
  const unsupported = [404, 405, 415, 501].includes(status)
    || ([400, 422].includes(status) && /(?:(?:unsupported|not support|does not support|not available|unknown|unrecognized).*(?:image|edit|model)|(?:image|edit|model).*(?:unsupported|not support|does not support|not available)|不支持.*(?:图|编辑|模型)|(?:图|编辑|模型).*不支持)/i.test(message))
  const error = new Error(image && unsupported ? UNSUPPORTED_REFERENCE : message)
  error.imageRequestFailed = true
  error.imageStatus = status
  return error
}

// ---------------- MiniMax ----------------

export const MINIMAX_IMAGE_MODELS = ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed']
export const MINIMAX_IMAGE_AREAS = ['1K', '2K', '4K']

/** MiniMax 的 Key：生图自己的优先，留空就复用语音那个（同一个开放平台 Key）。 */
export function minimaxImageKey (cfg) {
  const own = String(cfg?.imageGen?.minimax?.apiKey || '').trim()
  return own || String(cfg?.voice?.minimax?.apiKey || '').trim()
}

/** 尺寸 → MiniMax 允许的宽高比字符串。 */
function minimaxRatioOf (size) {
  const m = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(String(size || ''))
  if (!m) return 'auto'
  const w = Number(m[1]); const h = Number(m[2])
  if (!w || !h) return 'auto'
  const gcd = (a, b) => (b ? gcd(b, a % b) : a)
  const d = gcd(w, h)
  const a = w / d; const b = h / d
  if (a > b * 3 || b > a * 3) return 'auto'
  const common = [[1, 1], [4, 3], [3, 4], [3, 2], [2, 3], [16, 9], [9, 16], [21, 9]]
  for (const [x, y] of common) if (Math.abs(a / b - x / y) < 0.02) return `${x}:${y}`
  return `${a}:${b}`
}

/** 小图放大到 MiniMax 的下限 655,360 像素；超过上限 20,000,000 按比例缩小。 */
function minimaxSizeOf (size) {
  const m = /^(\d+)\s*[x×*]\s*(\d+)$/i.exec(String(size || ''))
  if (!m) return ''
  let w = Number(m[1]); let h = Number(m[2])
  if (!w || !h) return ''
  const area = w * h
  const MIN = 655360; const MAX = 20000000
  if (area < MIN) { const k = Math.sqrt(MIN / area); w = Math.round(w * k); h = Math.round(h * k) }
  else if (area > MAX) { const k = Math.sqrt(MAX / area); w = Math.round(w * k); h = Math.round(h * k) }
  return `${w}x${h}`
}

/** MiniMax baseUrl 归一化：允许填 /v1，但拼接口时只能有一个版本前缀。 */
export function minimaxBaseUrl (baseUrl) {
  return String(baseUrl || 'https://api.minimax.cn').trim().replace(/\/+$/, '').replace(/\/v1$/i, '')
}

/** MiniMax 的参考图不支持 GIF（官方只收 JPG/PNG/WEBP/HEIC）。 */
function assertMinimaxReferences (refs) {
  if ((refs || []).some((buf) => String(mimeOf(buf)) === 'image/gif')) {
    throw new Error('MiniMax H3 的参考图不支持 GIF（官方只支持 JPG/PNG/WEBP/HEIC）；请换一张静态图，或先把 GIF 转成 PNG 再试')
  }
}

/**
 * MiniMax H3 Image 的请求体（纯函数，方便单测）。
 * enhance 默认 true：走官方提示词增强，用 aspect_ratio + area 控制尺寸；
 * enhance=false 时直接发 WxH，明确禁用增强。
 */
export function minimaxImageBody ({ prompt, image, images = [], size, count, cfg } = {}) {
  const m = cfg?.imageGen?.minimax || {}
  const model = MINIMAX_IMAGE_MODELS.includes(m.model) ? m.model : 'MiniMax-H3-Image'
  const refs = (Array.isArray(images) && images.length ? images : image ? [image] : []).filter(Boolean)
  const n = Math.max(1, Math.min(10, Math.round(Number(count ?? m.n) || 1)))
  const area = MINIMAX_IMAGE_AREAS.includes(m.area) ? m.area : '2K'
  const areaPixels = { '1K': 1048576, '2K': 4194304, '4K': 16777216 }[area]
  const B64_AREA_LIMIT = 20000000
  const body = { model, prompt: String(prompt || ''), n }
  let outputPixels = areaPixels
  if (m.enhance === false) {
    const exact = minimaxSizeOf(size)
    if (exact) {
      body.size = exact
      body.disable_prompt_enhanced = true
      const dims = /^(\d+)x(\d+)$/.exec(exact)
      outputPixels = dims ? Number(dims[1]) * Number(dims[2]) : areaPixels
    } else {
      body.size = 'auto'
      body.aspect_ratio = minimaxRatioOf(size)
    }
  } else {
    body.size = 'auto'
    body.aspect_ratio = minimaxRatioOf(size)
    body.area = area
  }
  body.response_format = n * outputPixels > B64_AREA_LIMIT ? 'url' : 'b64_json'
  if (refs.length) body.images = refs.map((buf) => ({ image_url: `data:${mimeOf(buf)};base64,${buf.toString('base64')}` }))
  return { endpoint: refs.length ? 'edits' : 'generations', body, images: refs }
}

// ---------------- 自定义接口 ----------------

function fill (tpl, vars) {
  return String(tpl ?? '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])))
}

function customFields (cp) {
  const method = String(cp.method || 'GET').toUpperCase() === 'GET' ? 'GET' : 'POST'
  const params = (Array.isArray(cp.params) ? cp.params : [])
    .map((p) => ({ key: String(p && p.key != null ? p.key : '').trim(), value: p ? p.value : '' }))
    .filter((p) => p.key)
  return { method, params }
}

function customSupportsReference (cp, placeholder = '{image}') {
  const { method, params } = customFields(cp)
  const sentParams = method === 'POST' ? Object.values(Object.fromEntries(params.map((p) => [p.key, p.value]))) : params.map((p) => p.value)
  return [String(cp.url || '').split('#')[0], ...sentParams].some((v) => String(v || '').includes(placeholder))
}

/**
 * 自定义接口这次要发什么（纯函数，方便单测）。
 * @returns {{url:string, method:string, headers:object, body?:string}}
 */
export function customRequest (imageGen, prompt, image, images = image ? [image] : []) {
  const cp = imageGen.custom || {}
  const { method, params } = customFields(cp)
  const { width, height } = dimsOf(imageGen.size)
  const raw = { prompt, model: imageGen.model || '', size: imageGen.size || '', width, height, image: image ? image.toString('base64') : '', images: JSON.stringify(images.map((buf) => buf.toString('base64'))) }
  const enc = { ...raw, prompt: encodeURIComponent(prompt), image: encodeURIComponent(raw.image), images: encodeURIComponent(raw.images) }
  if (images.length && !customSupportsReference(cp) && !customSupportsReference(cp, '{images}')) throw serviceError(415, UNSUPPORTED_REFERENCE, image)
  if (images.length > 1 && !customSupportsReference(cp, '{images}')) throw Object.assign(new Error('这个生图服务仅支持单张参考图'), { code: 'SINGLE_REFERENCE_ONLY' })
  let url = fill(cp.url, enc)
  if (method === 'GET' && params.length) {
    const q = params.map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(fill(p.value, raw))}`).join('&')
    const hashAt = url.indexOf('#')
    const base = hashAt < 0 ? url : url.slice(0, hashAt)
    const fragment = hashAt < 0 ? '' : url.slice(hashAt)
    url = base + (base.includes('?') ? '&' : '?') + q + fragment
  }

  const headers = {}
  if (imageGen.apiKey) headers.authorization = `Bearer ${imageGen.apiKey}`

  let body
  if (method === 'POST') {
    const obj = {}
    for (const p of params) obj[p.key] = cp.bodyType !== 'form' && p.value === '{images}' ? images.map((buf) => buf.toString('base64')) : fill(p.value, raw)
    if (cp.bodyType === 'form') {
      headers['content-type'] = 'application/x-www-form-urlencoded'
      body = new URLSearchParams(obj).toString()
    } else {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(obj)
    }
  }
  return { url, method, headers, body }
}

/** 按 "data.0.url" 这种路径取值。 */
function dotted (obj, path) {
  let cur = obj
  for (const k of String(path || '').split('.').map((s) => s.trim()).filter(Boolean)) {
    if (cur === null || cur === undefined) return null
    cur = cur[k]
  }
  return cur ?? null
}

/** 没配取值路径时，在返回的 JSON 里随便找个像图片的东西。 */
function findImage (obj, depth = 0) {
  if (depth > 6 || obj === null || obj === undefined) return null
  if (typeof obj === 'string') {
    if (/^data:image\//i.test(obj)) return obj
    if (/^https?:\/\//i.test(obj) && /\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(obj)) return obj
    return null
  }
  if (Array.isArray(obj)) {
    for (const it of obj) { const r = findImage(it, depth + 1); if (r) return r }
    return null
  }
  if (typeof obj === 'object') {
    for (const k of ['url', 'image', 'imageUrl', 'image_url', 'output', 'data', 'images', 'result']) {
      if (k in obj) { const r = findImage(obj[k], depth + 1); if (r) return r }
    }
    for (const v of Object.values(obj)) { const r = findImage(v, depth + 1); if (r) return r }
  }
  return null
}

/** 接口返回的「图片地址 / base64」变成 Buffer。 */
async function valueToBuffer (v) {
  if (typeof v !== 'string' || !v) throw new Error('生图接口没有返回图片')
  const b64 = /^data:image\/[^;]+;base64,(.+)$/i.exec(v)
  if (b64) return Buffer.from(b64[1], 'base64')
  if (/^https?:\/\//i.test(v)) return fetchImage(v, { maxBytes: 20 * 1024 * 1024, allowLocal: false, timeoutMs: 120000 })
  throw new Error('生图接口返回的既不是图片地址也不是图片')
}

// ---------------- 取模型列表 ----------------

/**
 * 问接口有哪些模型（面板「测试连接」用）。
 * @param {{baseUrl:string, apiKey?:string, fetchImpl?:Function, timeoutMs?:number}} opts
 * @returns {Promise<string[]>}
 */
export async function fetchOpenAIModels ({ baseUrl, apiKey, fetchImpl, timeoutMs = 20000 } = {}) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('请先填服务地址（一般以 /v1 结尾）')
  if (!/^https?:\/\//i.test(base)) throw new Error('服务地址要以 http:// 或 https:// 开头')
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args))
  let r
  try {
    r = await doFetch(`${base}/models`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new Error('连不上这个地址：' + String(error.message || error))
  }
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) throw new Error('Key 不对（HTTP ' + r.status + '）')
    throw new Error('接口返回 HTTP ' + r.status)
  }
  const j = await r.json().catch(() => null)
  const list = (j && (j.data || j.models || j.result)) || []
  const ids = (Array.isArray(list) ? list : [])
    .map((x) => (typeof x === 'string' ? x : x && (x.id || x.name || x.model)))
    .filter((x) => typeof x === 'string' && x.trim())
  return [...new Set(ids)].sort()
}

// ---------------- 主入口 ----------------

/**
 * 造一个生图器。
 *
 * @param {{
 *   getConfig: () => object,     // 每次现取配置（改面板立刻生效）
 *   log?: object,                // api.log
 *   fetchImpl?: Function,        // 测试注入
 * }} opts
 */
export function createImageGen ({ getConfig, log = {}, fetchImpl } = {}) {
  const fetch = fetchImpl || ((...args) => globalThis.fetch(...args))

  /** OpenAI 兼容接口。 */
  async function viaOpenAI (c, prompt, image, refs) {
    const base = String(c.baseUrl || '').replace(/\/+$/, '')
    if (!base || !c.model) throw new Error('还没填生图服务地址或模型')
    const headers = image ? {} : { 'content-type': 'application/json' }
    if (c.apiKey) headers.authorization = `Bearer ${c.apiKey}`
    // 配了备用服务时，5xx 交给上层切备用（比原地重试快，也不会两边都烧钱）
    const hasFallback = Boolean(c.fallbackEnabled && Array.isArray(c.fallbacks) && c.fallbacks.length)
    // response_format、image_size 不是每家都认（官方 OpenAI 就不认）：被拒了去掉再发
    const body = { model: c.model, prompt, size: c.size, n: 1, ...(c.gif ? GIF_FIELDS : { response_format: 'b64_json', image_size: c.size }) }
    let requestBody
    if (image) {
      requestBody = new FormData()
      refs.forEach((buf, index) => requestBody.append(refs.length > 1 ? 'image[]' : 'image', new Blob([buf], { type: mimeOf(buf) }), `reference-${index + 1}.` + mimeOf(buf).split('/')[1]))
      // ★ response_format 一定要带上（2026-11-30 排查出的 bug）★
      // 不带的话接口只回 url，而那个 CDN（img2.lsyzzzz.com）国内连不上
      //   → 请求 36 秒成功，然后下载图片时卡死 120 秒 → 用户看到
      //     「The operation was aborted due to timeout」
      // 和 JSON 分支保持一致：静态图要 b64_json，GIF 用 GIF 的那套字段。
      const formFields = { prompt, model: c.model, size: c.size, ...(c.gif ? GIF_FIELDS : { response_format: 'b64_json' }) }
      for (const [key, value] of Object.entries(formFields)) if (value !== undefined && value !== null) requestBody.append(key, value)
    }
    let r, j
    let retries = 0
    for (;;) {
      try {
        r = await fetch(`${base}/images/${image ? 'edits' : 'generations'}`, { method: 'POST', headers, body: requestBody || JSON.stringify(body), signal: AbortSignal.timeout(180000) })
      } catch (error) {
        error.imageRequestFailed = true
        error.imageNetworkFailure = true
        throw error
      }
      j = await r.json().catch(() => ({}))
      if (r.ok) break
      const message = j?.error?.message || j?.message || `HTTP ${r.status}`
      const bad = !image && r.status === 400 && ['response_format', 'image_size'].find((k) => k in body && message.includes(k))
      if (bad) { delete body[bad]; continue }
      // 网关类瞬时失败（502/503/504）自动重试：中转站抖一下不该让整张图报废。
      // 只重试 5xx —— 超时故意不重试：请求可能已被上游受理并在出图，重发会出两张、算两次钱。
      if (!c.gif && !hasFallback && r.status >= 500 && r.status <= 504 && retries < 2) {
        retries += 1
        const wait = retries === 1 ? 1000 : 3000
        log.warn?.(`生图接口 HTTP ${r.status}，${wait / 1000}s 后重试（第 ${retries}/2 次）`)
        await new Promise((resolve) => setTimeout(resolve, wait))
        continue
      }
      throw serviceError(r.status, message, image)
    }
    const item = (j.data || j.images || [])[0] || {}
    let buf
    if (item.b64_json) buf = Buffer.from(item.b64_json, 'base64')
    // 有的服务返回 CDN 链接，下载可能要几十秒，默认 20 秒会误判成失败
    else if (item.url) buf = await fetchImage(item.url, { maxBytes: 20 * 1024 * 1024, allowLocal: false, timeoutMs: 120000 })
    else throw new Error('生图服务没有返回图片')
    return buf
  }

  /** 自定义接口：GET 把参数拼在地址上，POST 放进 JSON / 表单。 */
  async function viaCustom (c, prompt, image, refs) {
    const cp = c.custom || {}
    if (!cp.url) throw new Error('还没填自定义生图接口地址')
    const req = customRequest(c, prompt, image, refs)
    log.info?.(`生图请求：${req.method} ${image ? '（含参考图）' : req.url.slice(0, 160)}`)
    let r
    try {
      r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: AbortSignal.timeout(180000) })
    } catch (error) {
      error.imageRequestFailed = true
      error.imageNetworkFailure = true
      throw error
    }
    const type = String(r.headers.get('content-type') || '')
    // 直接返回图片字节（pollinations 这类）
    if (type.startsWith('image/')) {
      if (!r.ok) throw serviceError(r.status, `HTTP ${r.status}`, image)
      return Buffer.from(await r.arrayBuffer())
    }
    const j = await r.json().catch(() => null)
    if (!r.ok) throw serviceError(r.status, (j && (j.error?.message || j.message)) || `HTTP ${r.status}`, image)
    if (!j) throw new Error('生图接口没有返回图片')
    const v = (cp.responsePath ? dotted(j, cp.responsePath) : null) || findImage(j)
    if (!v) throw new Error('生图接口没有返回图片地址')
    return valueToBuffer(v)
  }

  /** MiniMax H3：同步接口（最长 600 秒），支持多图参考编辑和一次多张。 */
  async function viaMinimaxImage (cfg, c, prompt, refs, count) {
    const m = c.minimax || {}
    const key = minimaxImageKey(cfg)
    if (!key) throw new Error('没填 MiniMax API Key')
    const base = minimaxBaseUrl(m.baseUrl)
    const req = minimaxImageBody({ prompt, images: refs, size: c.size, count, cfg })
    if (req.images.length > 16) throw new Error('MiniMax H3 最多支持 16 张参考图')
    let r
    try {
      r = await fetch(`${base}/v1/images/${req.endpoint}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(600000),
      })
    } catch (error) {
      error.imageRequestFailed = true
      error.imageNetworkFailure = true
      throw error
    }
    const j = await r.json().catch(() => ({}))
    if (!r.ok) {
      const message = j?.error?.message || j?.base_resp?.status_msg || j?.message || '接口没有返回错误说明'
      const code = j?.error?.code ?? j?.base_resp?.status_code
      const error = new Error(`MiniMax 生图失败（HTTP ${r.status}${code !== undefined ? '，code ' + code : ''}）：${message}`)
      error.imageRequestFailed = true
      error.imageStatus = r.status
      throw error
    }
    const items = Array.isArray(j.data) ? j.data : Array.isArray(j.images) ? j.images : []
    const bufs = []
    let firstError = ''
    for (const item of items) {
      try {
        if (item?.b64_json) bufs.push(Buffer.from(item.b64_json, 'base64'))
        else if (item?.url) {
          const url = String(item.url)
          if (/^data:image\//i.test(url)) bufs.push(await valueToBuffer(url))
          else bufs.push(await fetchImage(url, { maxBytes: 40 * 1024 * 1024, allowLocal: false, timeoutMs: 120000, fetchImpl: fetch }))
        } else if (item?.error) firstError = firstError || String(item.error.message || item.error.code || '生成失败')
      } catch (error) { firstError = firstError || String(error?.message || error) }
    }
    if (!bufs.length) throw new Error(`MiniMax 生图没有返回图片${firstError ? '：' + firstError : ''}`)
    if (count > 1 && bufs.length < count) log.warn?.(`MiniMax 一次请求要 ${count} 张，实际成功 ${bufs.length} 张${firstError ? '（' + firstError + '）' : ''}`)
    return count > 1 ? bufs : bufs[0]
  }

  /**
   * 画一张图。
   *
   * @param {string} prompt
   * @param {{format?:string, shape?:string, image?:Buffer, images?:Buffer[], size?:string, count?:number, onRetry?:Function}} opts
   * @returns {Promise<Buffer|Buffer[]>} 单张返回 Buffer，MiniMax 多张返回数组
   */
  async function generate (prompt, { format, shape, image, images, size, count, onRetry } = {}) {
    const cfg = getConfig()
    const config = cfg.imageGen
    const gif = drawFormat(format) === 'gif'
    const defaultCount = config.provider === 'minimax' ? config.minimax?.n : 1
    const many = Math.max(1, Math.min(10, Math.round(Number(count ?? defaultCount) || 1)))
    if (gif && !config.allowGif) throw gifError('GIF 动图还没开启，请先在生图设置里打开「允许按需生成 GIF」')
    if (gif && config.provider !== 'openai') throw gifError('当前生图接法暂不支持按需 GIF，请使用支持 GIF 的 OpenAI 格式接口')
    if (many > 1 && config.provider !== 'minimax') throw new Error('一次生成多张目前只支持 MiniMax H3 接法')

    const requestedSize = size == null || size === '' ? '' : normalizeRequestedSize(size)
    if (size != null && size !== '' && !requestedSize) throw new Error('图片尺寸格式不对，应为 1024x1024 或 2048x2048 这类格式')

    const c = { ...config, size: requestedSize || imageSizeFor(shape, config) }
    c.gif = gif
    if (gif && !requestedSize) c.size = gifSizeFor(shape, config)

    const refs = images ?? (image ? [image] : [])
    const refLimit = c.provider === 'minimax' ? 16 : 8
    if (!Array.isArray(refs) || refs.length > refLimit || refs.some((buf) => !Buffer.isBuffer(buf) || !String(mimeOf(buf)).startsWith('image/'))) throw new Error(`参考图须为最多 ${refLimit} 张可用图片`)
    if (image != null && (!Buffer.isBuffer(image) || !String(mimeOf(image)).startsWith('image/'))) throw new Error('参考图不是可用的图片')
    if (c.provider === 'minimax') assertMinimaxReferences(refs)
    image = refs[0] || null
    if (image && c.img2img === false) throw new Error('参考图功能已关闭')

    if (!c.enabled) throw new Error('生图还没开启')

    const full = [c.stylePrompt, prompt].filter(Boolean).join('，')
    const t = Date.now()
    let buf
    try {
      buf = c.provider === 'custom'
        ? await viaCustom(c, full, image, refs)
        : c.provider === 'minimax'
          ? await viaMinimaxImage(cfg, c, full, refs, many)
          : await viaOpenAI(c, full, image, refs)
    } catch (error) {
      // 主接口失败 → 按顺序切备用接口
      if (gif || many > 1 || !c.fallbackEnabled || !error.imageRequestFailed) throw error
      let last = error
      for (const endpoint of c.fallbacks || []) {
        if (!endpoint.model || !endpoint.baseUrl) continue
        if (onRetry) await onRetry({ error: last })
        try {
          buf = await viaOpenAI({ ...c, ...endpoint }, full, image, refs)
          break
        } catch (next) {
          last = next
          if (!next.imageRequestFailed) throw next
        }
      }
      if (!buf) throw last
    }

    // MiniMax 一次多张：整组返回
    if (Array.isArray(buf)) {
      if (!buf.length) throw new Error('生图接口没有返回图片')
      if (buf.some((item) => !item || !item.length || !String(mimeOf(item)).startsWith('image/'))) throw new Error('生图接口返回的不是图片')
      log.info?.(`画好了 ${buf.length} 张图（${Math.round(buf.reduce((n, item) => n + item.length, 0) / 1024)}KB，${Math.round((Date.now() - t) / 1000)}s）：${prompt.slice(0, 40)}`)
      return buf
    }

    // 要 GIF 却给了静态图：报错，别发一张不动的出去
    if (gif && gifFrameCount(buf) < 2) {
      const kind = ({ 'image/png': 'PNG 静态图', 'image/jpeg': 'JPEG 静态图', 'image/webp': 'WebP 图片', 'image/gif': '单帧或损坏的 GIF' })[mimeOf(buf)] || '无法识别的内容'
      throw gifError(`接口没有返回有效的多帧 GIF 动图，实际返回${kind}；已停止发送，请检查接口或模型的 GIF 支持`)
    }

    if (!buf || !buf.length) throw new Error('生图接口没有返回图片')
    if (!String(mimeOf(buf)).startsWith('image/')) throw new Error('生图接口返回的不是图片')
    log.info?.(`画好了一张图（${Math.round(buf.length / 1024)}KB，${Math.round((Date.now() - t) / 1000)}s）：${prompt.slice(0, 40)}`)
    return buf
  }

  /** 现在能不能画（面板填好了没）。 */
  const enabled = () => {
    const cfg = getConfig()
    const c = cfg.imageGen
    if (!c.enabled) return false
    if (c.provider === 'minimax') return Boolean(minimaxImageKey(cfg)) && Boolean(c.minimax?.model || c.model)
    return c.provider === 'custom' ? Boolean(c.custom && c.custom.url) : Boolean(c.baseUrl && c.model)
  }

  /** 不能画的话，给一句人话说明缺什么。 */
  const notReadyReason = () => {
    const cfg = getConfig()
    const c = cfg.imageGen
    if (!c.enabled) return '生图还没开启：面板里把总开关打开并保存'
    if (c.provider === 'minimax') return minimaxImageKey(cfg) ? '' : '没填 MiniMax API Key'
    if (c.provider === 'custom') return c.custom && c.custom.url ? '' : '自定义生图接口地址还没填'
    return c.baseUrl && c.model ? '' : '还没填生图服务地址或模型'
  }

  /** 最多能收几张参考图。 */
  const referenceLimit = () => {
    const c = getConfig().imageGen
    if (c.img2img === false) return 0
    if (!c.enabled) return 0
    if (c.provider === 'minimax') return minimaxImageKey(getConfig()) ? 16 : 0
    if (c.provider === 'custom') return customSupportsReference(c.custom || {}, '{images}') ? 8 : customSupportsReference(c.custom || {}) ? 1 : 0
    if (!c.baseUrl || !c.model) return 0
    if (/^dall-e-3$/i.test(c.model || '')) return 0
    if (/^dall-e-2$/i.test(c.model || '')) return 1
    return 8
  }

  const supportsReference = () => referenceLimit() > 0

  return { generate, enabled, notReadyReason, supportsReference, referenceLimit, dispose: () => {} }
}
