// B 站公开网页接口（匿名）。不读 Cookie、不读插件配置、不读文件。
//
// 链路：
//   1. x/frontend/finger/spi        拿一个匿名设备号 buvid3（只在内存里）
//   2. x/web-interface/nav          拿 WBI 签名用的两段 key（没登录也会给）
//   3. x/web-interface/wbi/view     视频标题 / 简介 / UP 主 / 分P
//   4. x/v2/dm/view                 字幕轨列表（匿名也能拿到，包括 AI 字幕）
//   5. 返回的字幕地址（*.hdslb.com） 下载字幕 JSON

import { createHash } from 'node:crypto'
import { extractVideoRef } from './parse.mjs'

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const REFERER = 'https://www.bilibili.com/'
const API = 'https://api.bilibili.com'
const MIXIN = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52]

/** WBI 签名：按 mixin 表从两段 key 里取出 32 位，参数排序后连上它取 md5。 */
export function wbiSign(params, imgKey, subKey, now = Date.now()) {
  const raw = String(imgKey || '') + String(subKey || '')
  const mixin = MIXIN.map((i) => raw[i] || '').join('').slice(0, 32)
  const payload = { ...params, wts: Math.round(now / 1000) }
  const query = Object.keys(payload)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(payload[key]).replace(/[!'()*]/g, ''))}`)
    .join('&')
  return query + '&w_rid=' + createHash('md5').update(query + mixin).digest('hex')
}

function friendlyBiliError(code, message) {
  const text = String(message || '')
  if (code === -400) return '请求参数不对（视频号可能写错了）'
  if (code === -404 || code === 62002) return '视频不存在或不可见（可能被删除、私密或审核中）'
  if (code === -403 || code === -412) return '被 B 站风控拦了一下，稍后再试'
  if (code === -101) return '需要登录'
  return `B 站接口返回 ${code}${text ? '：' + text : ''}`
}

function checkEnvelope(body) {
  if (!body || typeof body !== 'object') throw new Error('B 站接口没有返回数据')
  if (body.code !== 0) {
    const error = new Error(friendlyBiliError(body.code, body.message))
    error.code = body.code
    throw error
  }
  return body.data || {}
}

/**
 * 字幕地址只允许 B 站 / 它的图床域名，并统一成 https。
 * 接口返回的 subtitle_url 带 auth_key，别让别的主机骗走它。
 */
export function normalizeSubtitleUrl(input) {
  let url = String(input || '').trim()
  if (!url) return ''
  if (url.startsWith('//')) url = 'https:' + url
  else if (/^http:\/\//i.test(url)) url = 'https://' + url.slice(7)
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return ''
    const host = parsed.hostname.toLowerCase()
    const allowed = host === 'hdslb.com' || host.endsWith('.hdslb.com') || host === 'bilibili.com' || host.endsWith('.bilibili.com')
    return allowed ? parsed.href : ''
  } catch {
    return ''
  }
}

function normalizeView(envelope) {
  const data = checkEnvelope(envelope)
  if (!data.title) throw new Error('B 站没有返回这个视频的信息')
  const pages = (Array.isArray(data.pages) ? data.pages : [])
    .map((page, index) => ({
      cid: page.cid,
      page: Number(page.page) || index + 1,
      part: String(page.part || ''),
      duration: Number(page.duration) || 0,
    }))
    .filter((page) => page.cid)
  if (!pages.length && data.cid) {
    pages.push({ cid: data.cid, page: 1, part: '', duration: Number(data.duration) || 0 })
  }
  const bvid = String(data.bvid || '')
  const aid = data.aid
  return {
    bvid,
    aid,
    cid: data.cid,
    title: String(data.title || ''),
    desc: String(data.desc || ''),
    ownerName: String(data.owner?.name || ''),
    ownerMid: data.owner?.mid || 0,
    duration: Number(data.duration) || 0,
    view: Number(data.stat?.view) || 0,
    danmaku: Number(data.stat?.danmaku) || 0,
    like: Number(data.stat?.like) || 0,
    reply: Number(data.stat?.reply) || 0,
    pubdate: Number(data.pubdate) || 0,
    tname: String(data.tname || ''),
    pages,
    url: `https://www.bilibili.com/video/${bvid || ('av' + aid)}`,
  }
}

/**
 * 建一个匿名 B 站客户端。
 * fetchImpl 可注入（测试用）；不注入就用 Node 自带的 fetch，走系统代理。
 */
export function createBiliApi({ fetchImpl = (...args) => fetch(...args), timeoutMs = 15000, log } = {}) {
  let buvid3 = ''
  let wbi = null // { img, sub, at }

  function headers(useCookie = true) {
    const result = { 'user-agent': UA, referer: REFERER, 'accept-language': 'zh-CN,zh;q=0.9' }
    if (useCookie && buvid3) result.cookie = `buvid3=${buvid3}`
    return result
  }

  function request(url, { redirect = 'follow', timeout = timeoutMs, useCookie = true } = {}) {
    return fetchImpl(url, {
      headers: headers(useCookie),
      redirect,
      signal: AbortSignal.timeout(timeout),
    })
  }

  async function getJson(url, options = {}) {
    const response = await request(url, options)
    let body
    try {
      body = await response.json()
    } catch {
      throw new Error(`B 站接口返回了非 JSON（HTTP ${response?.status ?? '?'}），可能被风控拦了，稍后再试`)
    }
    return { body, status: response?.status }
  }

  /** 申请匿名设备号；失败不致命，后面的接口通常也能直接用。 */
  async function ensureBuvid() {
    if (buvid3) return
    try {
      const { body } = await getJson(`${API}/x/frontend/finger/spi`, { useCookie: false, timeout: 10000 })
      buvid3 = String(body?.data?.b_3 || '')
    } catch (error) {
      log?.debug?.('bili-read: 申请匿名 buvid 失败：' + String(error?.message || error))
    }
  }

  async function ensureWbi() {
    if (wbi && Date.now() - wbi.at < 6 * 3600_000) return wbi
    const { body } = await getJson(`${API}/x/web-interface/nav`)
    const data = body?.data || {}
    const keyOf = (value) => String(value || '').split('/').pop().split('.')[0]
    if (!data.wbi_img?.img_url || !data.wbi_img?.sub_url) throw new Error('拿不到 B 站 WBI 签名参数')
    wbi = { img: keyOf(data.wbi_img.img_url), sub: keyOf(data.wbi_img.sub_url), at: Date.now() }
    return wbi
  }

  async function signedUrl(base, params) {
    const keys = await ensureWbi()
    return `${base}?${wbiSign(params, keys.img, keys.sub)}`
  }

  /** 视频信息：优先 WBI 签名接口，失败了退回不带签名的旧接口。 */
  async function view({ bvid, aid } = {}) {
    await ensureBuvid()
    const params = bvid ? { bvid } : { aid }
    let lastError = null
    try {
      const { body } = await getJson(await signedUrl(`${API}/x/web-interface/wbi/view`, params))
      return normalizeView(body)
    } catch (error) {
      lastError = error
      log?.debug?.('bili-read: wbi/view 失败，换旧接口：' + String(error?.message || error))
    }
    try {
      const query = new URLSearchParams(params).toString()
      const { body } = await getJson(`${API}/x/web-interface/view?${query}`)
      return normalizeView(body)
    } catch (error) {
      lastError = error
    }
    throw lastError || new Error('拿不到视频信息')
  }

  /**
   * 字幕轨列表。弹幕元数据接口 x/v2/dm/view 会带上 subtitle.subtitles，
   * 匿名就能拿到 AI 字幕和 UP 主上传的 CC 字幕；失败时再退到 player/v2。
   */
  async function subtitleTracks({ aid, bvid, cid }) {
    await ensureBuvid()
    const query = new URLSearchParams({ aid: String(aid), oid: String(cid), type: '1' }).toString()
    try {
      const { body } = await getJson(`${API}/x/v2/dm/view?${query}`)
      const data = checkEnvelope(body)
      return Array.isArray(data.subtitle?.subtitles) ? data.subtitle.subtitles : []
    } catch (error) {
      log?.debug?.('bili-read: dm/view 拿字幕轨失败：' + String(error?.message || error))
      if (!bvid) throw error
      try {
        const fallbackQuery = new URLSearchParams({ bvid, cid: String(cid) }).toString()
        const { body } = await getJson(`${API}/x/player/v2?${fallbackQuery}`)
        const data = checkEnvelope(body)
        return Array.isArray(data.subtitle?.subtitles) ? data.subtitle.subtitles : []
      } catch {
        throw error
      }
    }
  }

  /** 下载一条字幕轨的 JSON，返回 { from, to, content } 数组。 */
  async function subtitle(track) {
    const url = normalizeSubtitleUrl(track?.subtitle_url)
    if (!url) throw new Error('字幕地址不是 B 站的，拒绝下载')
    const { body } = await getJson(url, { timeout: Math.max(timeoutMs, 20000) })
    return Array.isArray(body?.body) ? body.body : []
  }

  /** 短链只拿跳转地址（不读落地页内容），最多跟 3 跳。 */
  async function resolveShortLink(url) {
    let current = String(url || '')
    for (let hop = 0; hop < 3; hop++) {
      const response = await request(current, { redirect: 'manual', timeout: 10000, useCookie: false })
      const location = response?.headers?.get?.('location') || ''
      if (!location) return current
      current = new URL(location, current).href
      const ref = extractVideoRef(current)
      if (ref && ref.kind !== 'short') return current
    }
    return current
  }

  return { view, subtitleTracks, subtitle, resolveShortLink }
}
