// 带 SSRF、重定向、大小和超时保护的视频下载器。只被视频感知内部调用，不暴露给聊天用户。

import { lookup } from 'node:dns'
import { mkdir, open, unlink } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { dirname } from 'node:path'
import { newError, asVisionError } from './errors.mjs'
import { assertSafeRemoteUrl, isPublicAddress } from './security.mjs'

const REDIRECTS = new Set([301, 302, 303, 307, 308])

function guardedLookup(allowLoopback) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') { callback = options; options = {} }
    const opts = typeof options === 'number' ? { family: options } : { ...(options || {}) }
    const wantsAll = opts.all === true
    lookup(hostname, { ...opts, all: true, verbatim: true }, (error, addresses) => {
      if (error) { callback(error); return }
      if (!Array.isArray(addresses) || !addresses.length) { callback(new Error('主机没有可用的地址')); return }
      if (!allowLoopback && addresses.some((item) => !isPublicAddress(item.address))) {
        callback(newError('DOWNLOAD_UNSAFE_URL', { message: '主机解析到了非公网地址' }))
        return
      }
      if (wantsAll) callback(null, addresses)
      else callback(null, addresses[0].address, addresses[0].family)
    })
  }
}

function headerValue(headers, name) {
  const value = headers?.[name]
  return Array.isArray(value) ? value[0] : value
}

function looksLikeDocumentType(type) {
  const t = String(type || '').toLowerCase()
  return t.startsWith('text/') || t.startsWith('image/') || /(?:html|json|xml|javascript|ecmascript|jpeg|png|gif|webp)/.test(t)
}

function openResponse(url, { controller, allowLoopback, headers }) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http
    let request
    try {
      request = transport.request(url, {
        method: 'GET',
        headers,
        lookup: guardedLookup(allowLoopback),
        signal: controller.signal,
      }, (response) => resolve(response))
    } catch (error) { reject(error); return }
    request.on('error', reject)
    request.end()
  })
}

/**
 * 下载视频到指定的内部临时路径（不使用服务端提供的文件名）。
 * allowLoopback 仅供自动化测试用；模块调用永远不传 true。
 */
export async function downloadVideo(rawUrl, destPath, {
  maxBytes,
  timeoutMs = 90_000,
  maxRedirects = 3,
  signal = null,
  allowLoopback = false,
} = {}) {
  const limit = Number(maxBytes)
  if (!Number.isFinite(limit) || limit <= 0) throw newError('VIDEO_TOO_LARGE', { message: '下载大小上限无效' })
  const controller = new AbortController()
  let timedOut = false
  let externalAbort = null
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, Math.max(1, Number(timeoutMs) || 90_000))
  const onExternalAbort = () => { externalAbort = signal.reason || new Error('已取消'); controller.abort() }
  if (signal) {
    if (signal.aborted) onExternalAbort()
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }
  let handle = null
  let response = null
  try {
    let current = assertSafeRemoteUrl(rawUrl, { allowLoopback })
    let finalType = ''
    let contentLength = 0
    let bytes = 0
    for (let redirect = 0; ; redirect++) {
      response = await openResponse(current, {
        controller,
        allowLoopback,
        headers: {
          Accept: 'video/*,application/octet-stream;q=0.9,*/*;q=0.1',
          'Accept-Encoding': 'identity',
          'User-Agent': 'Aurabot-VideoVision/1.0',
        },
      })
      const status = Number(response.statusCode) || 0
      if (REDIRECTS.has(status)) {
        const location = headerValue(response.headers, 'location')
        response.resume()
        response = null
        if (!location) throw newError('DOWNLOAD_REDIRECT', { message: '重定向缺少 Location' })
        if (redirect >= maxRedirects) throw newError('DOWNLOAD_REDIRECT', { message: `重定向超过 ${maxRedirects} 次` })
        let next
        try { next = new URL(location, current) } catch { throw newError('DOWNLOAD_REDIRECT', { message: '重定向地址无法解析' }) }
        if (current.protocol === 'https:' && next.protocol === 'http:') throw newError('DOWNLOAD_REDIRECT', { message: '拒绝从 HTTPS 降级重定向到 HTTP' })
        try { current = assertSafeRemoteUrl(next.href, { allowLoopback }) } catch (error) {
          if (error?.code === 'DOWNLOAD_UNSAFE_URL') throw newError('DOWNLOAD_REDIRECT', { message: `重定向目标被拒绝：${error.message}` })
          throw error
        }
        continue
      }
      if (status !== 200) {
        response.resume()
        throw newError('DOWNLOAD_FAILED', { message: `视频下载失败（HTTP ${status || '无响应'}）`, adminDetail: `HTTP ${status || '无响应'}` })
      }
      finalType = String(headerValue(response.headers, 'content-type') || '').split(';')[0].trim().toLowerCase()
      if (looksLikeDocumentType(finalType)) throw newError('DOWNLOAD_INVALID_TYPE', { message: `下载地址返回了 ${finalType || '非视频类型'}，不是视频文件` })
      const encoding = String(headerValue(response.headers, 'content-encoding') || 'identity').toLowerCase()
      if (encoding && encoding !== 'identity') throw newError('DOWNLOAD_INVALID_TYPE', { message: '视频响应使用了不支持的压缩编码' })
      const declared = Number(headerValue(response.headers, 'content-length') || 0)
      if (Number.isFinite(declared) && declared > limit) {
        response.destroy()
        throw newError('VIDEO_TOO_LARGE', { message: `Content-Length ${declared} 超过上限 ${limit}` })
      }
      contentLength = Number.isFinite(declared) && declared > 0 ? declared : 0
      await mkdir(dirname(destPath), { recursive: true })
      handle = await open(destPath, 'wx')
      for await (const chunk of response) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        bytes += buf.length
        if (bytes > limit) throw newError('VIDEO_TOO_LARGE', { message: `视频下载超过上限 ${limit} 字节` })
        if (buf.length) await handle.write(buf)
      }
      if (!response.complete || response.aborted) throw newError('DOWNLOAD_FAILED', { message: '视频下载连接提前结束' })
      if (contentLength && bytes !== contentLength) throw newError('DOWNLOAD_FAILED', { message: '下载字节数与 Content-Length 不一致' })
      if (bytes <= 0) throw newError('DOWNLOAD_FAILED', { message: '下载到的是空文件' })
      await handle.close().catch(() => {})
      handle = null
      return { bytes, contentType: finalType }
    }
  } catch (error) {
    if (response && !response.destroyed) response.destroy()
    if (handle) { await handle.close().catch(() => {}); handle = null }
    // 下载失败时不要把半截文件留给下一次尝试（下次以 wx 打开同一路径）。
    await unlink(destPath).catch(() => {})
    if (timedOut) throw newError('DOWNLOAD_TIMEOUT', { message: '视频下载超时', cause: error })
    if (externalAbort || signal?.aborted) throw newError('CANCELLED', { message: '视频下载已取消', cause: error })
    const mapped = asVisionError(error, 'DOWNLOAD_FAILED')
    if (mapped.code === 'DISK_FULL' || mapped.code === 'DOWNLOAD_UNSAFE_URL' || mapped.code === 'VIDEO_TOO_LARGE'
      || mapped.code === 'DOWNLOAD_INVALID_TYPE' || mapped.code === 'DOWNLOAD_REDIRECT' || mapped.code === 'DOWNLOAD_FAILED') throw mapped
    if (error?.code === 'ENOSPC') throw newError('DISK_FULL', { message: '下载时磁盘空间不足', cause: error })
    throw newError('DOWNLOAD_FAILED', { message: `视频下载失败：${error?.code || error?.message || '网络错误'}`, cause: error })
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternalAbort)
    if (handle) await handle.close().catch(() => {})
    if (response && !response.destroyed) response.destroy()
  }
}
