// 把「一个 BV 号 / B 站链接」读成结构化结果。
// 结果只放内存缓存（短链解析、视频信息、字幕轨、字幕正文），不落盘。

import { createBiliApi } from './bili.mjs'
import { extractVideoRef, normalizeSegments, pickSubtitleTrack, publicTrack, subtitleText } from './parse.mjs'

export function createBiliReader({ fetchImpl, log, now = () => Date.now(), defaultTtlMs = 30 * 60_000 } = {}) {
  const api = createBiliApi({ fetchImpl, log })
  const caches = {
    resolve: new Map(),
    video: new Map(),
    tracks: new Map(),
    subtitle: new Map(),
  }

  function getCached(map, key, ttl) {
    if (!(ttl > 0)) return undefined
    const hit = map.get(key)
    if (!hit) return undefined
    if (hit.expiresAt <= now()) {
      map.delete(key)
      return undefined
    }
    return hit.value
  }

  function remember(map, key, value, ttl) {
    if (!(ttl > 0) || value === undefined) return
    if (map.size >= 200) {
      for (const [cacheKey, item] of map) if (item.expiresAt <= now()) map.delete(cacheKey)
      if (map.size >= 200) map.delete(map.keys().next().value)
    }
    map.set(key, { value, expiresAt: now() + ttl })
  }

  async function resolveRef(ref, ttl) {
    if (ref.kind !== 'short') return ref
    const hit = getCached(caches.resolve, ref.url, ttl)
    if (hit) return { ...hit, page: hit.page > 1 ? hit.page : ref.page }
    const finalUrl = await api.resolveShortLink(ref.url)
    const target = extractVideoRef(finalUrl)
    if (!target || target.kind === 'short') throw new Error('短链没有指向一个 B 站视频（可能失效了）')
    const resolved = {
      kind: target.kind,
      ...(target.kind === 'bvid' ? { bvid: target.bvid } : { aid: target.aid }),
      page: target.page,
    }
    remember(caches.resolve, ref.url, resolved, ttl)
    return { ...resolved, page: target.page > 1 ? target.page : ref.page }
  }

  async function loadVideo(ref, ttl) {
    const key = ref.kind === 'bvid' ? 'b:' + ref.bvid : 'a:' + ref.aid
    const hit = getCached(caches.video, key, ttl)
    if (hit) return hit
    const video = await api.view(ref.kind === 'bvid' ? { bvid: ref.bvid } : { aid: ref.aid })
    if (!video?.bvid || !video?.aid) throw new Error('B 站没有返回这个视频的编号')
    remember(caches.video, key, video, ttl)
    return video
  }

  async function loadTracks(video, cid, ttl, force = false) {
    const key = `${video.aid}|${cid}`
    if (!force) {
      const hit = getCached(caches.tracks, key, ttl)
      if (hit) return hit
    }
    const tracks = await api.subtitleTracks({ aid: video.aid, bvid: video.bvid, cid })
    // 字幕地址带 auth_key，会过期；轨列表只缓存最多 5 分钟。
    remember(caches.tracks, key, tracks, Math.min(ttl, 5 * 60_000))
    return tracks
  }

  async function loadSubtitle(video, cid, lang, ttl) {
    const key = `${video.aid}|${cid}|${String(lang || 'zh').toLowerCase()}`
    const hit = getCached(caches.subtitle, key, ttl)
    if (hit) return hit

    let result = null
    for (let attempt = 0; attempt < 2; attempt++) {
      const tracks = await loadTracks(video, cid, ttl, attempt > 0)
      const track = pickSubtitleTrack(tracks, lang)
      if (!track) {
        result = { track: null, segments: [], text: '', reason: 'no-tracks' }
        break
      }
      try {
        const segments = normalizeSegments(await api.subtitle(track))
        const text = subtitleText(segments)
        result = { track: publicTrack(track), segments, text, reason: text ? null : 'empty' }
        break
      } catch (error) {
        log?.debug?.(`bili-read: 下载字幕失败（第 ${attempt + 1} 次）：` + String(error?.message || error))
        if (attempt === 1) {
          result = {
            track: publicTrack(track),
            segments: [],
            text: '',
            reason: 'download-failed',
            error: String(error?.message || error).slice(0, 200),
          }
        }
      }
    }
    // result 一定有值：要么 break，要么最后一次 attempt 失败时赋值。防御一下。
    if (!result) result = { track: null, segments: [], text: '', reason: 'no-tracks' }
    remember(caches.subtitle, key, result, ttl)
    return result
  }

  /**
   * 读一个视频。
   * options：part 分P序号（不传用链接里的 ?p=）；lang 字幕语言偏好；ttlMs 这次用的缓存时间。
   */
  async function read(input, { part, lang = 'zh', ttlMs: ttl = defaultTtlMs } = {}) {
    const ref0 = extractVideoRef(input)
    if (!ref0) throw new Error('没认出 B 站视频：发 BV 号、av 号或 B 站视频链接')
    const ref = await resolveRef(ref0, ttl)
    const video = await loadVideo(ref, ttl)

    const pages = video.pages?.length ? video.pages : [{ cid: video.cid, page: 1, part: '', duration: video.duration }]
    const explicitPart = Math.trunc(Number(part))
    const linkPart = Math.trunc(Number(ref.page))
    const wanted = explicitPart > 0 ? explicitPart : linkPart > 0 ? linkPart : 1
    const page = pages.find((item) => item.page === wanted) || (wanted === 1 ? pages[0] : null)
    if (!page) throw new Error(`分P ${wanted} 不存在（这条视频共 ${pages.length} P）`)
    const cid = page.cid || video.cid
    if (!cid) throw new Error('B 站没有返回这一 P 的 cid，读不了字幕')

    const subtitle = await loadSubtitle(video, cid, lang, ttl)
    return {
      video: {
        bvid: video.bvid,
        aid: video.aid,
        title: video.title,
        desc: video.desc,
        ownerName: video.ownerName,
        ownerMid: video.ownerMid,
        duration: video.duration,
        view: video.view,
        danmaku: video.danmaku,
        like: video.like,
        reply: video.reply,
        pubdate: video.pubdate,
        tname: video.tname,
        url: video.url,
        pagesCount: pages.length,
      },
      page: { index: page.page, total: pages.length, cid, part: page.part || '', duration: page.duration || 0 },
      subtitle: {
        available: Boolean(subtitle.text),
        reason: subtitle.reason || null,
        error: subtitle.error || '',
        track: subtitle.track || null,
        segmentCount: (subtitle.segments || []).length,
        totalChars: Array.from(subtitle.text || '').length,
        text: subtitle.text || '',
      },
    }
  }

  return { read }
}
