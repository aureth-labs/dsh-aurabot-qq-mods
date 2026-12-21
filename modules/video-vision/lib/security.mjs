// 输入校验、SSRF 防护、路径隔离与隐私脱敏的纯工具层。

import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { newError } from './errors.mjs'

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa']

function ipv4Parts(ip) {
  const parts = String(ip).split('.').map(Number)
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : null
}

export function isPrivateIPv4(ip) {
  const p = ipv4Parts(ip)
  if (!p) return true
  const [a, b] = p
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && p[2] === 0)
    || (a === 192 && b === 0 && p[2] === 2)
    || (a === 192 && b === 88 && p[2] === 99)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && p[2] === 100)
    || (a === 203 && b === 0 && p[2] === 113)
}

function ipv6ToBigInt(raw) {
  let ip = String(raw || '').toLowerCase().split('%')[0]
  if (!ip || !ip.includes(':')) return null
  if (ip.includes('.')) {
    const at = ip.lastIndexOf(':')
    const v4 = ipv4Parts(ip.slice(at + 1))
    if (!v4) return null
    const high = ((v4[0] << 8) | v4[1]).toString(16)
    const low = ((v4[2] << 8) | v4[3]).toString(16)
    ip = ip.slice(0, at + 1) + high + ':' + low
  }
  const halves = ip.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null
  const groups = [...left, ...Array(missing).fill('0'), ...right]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null
  let value = 0n
  for (const group of groups) value = (value << 16n) | BigInt(parseInt(group, 16))
  return value
}

function inV6(value, prefix, bits) {
  const shift = 128n - BigInt(bits)
  return (value >> shift) === (BigInt(prefix) >> shift)
}

const V6_SPECIAL = [
  ['2001:db8::', 32], // 文档
  ['2001:2::', 48], // 基准测试
  ['2001:10::', 28], // ORCHID
  ['2001:20::', 28], // ORCHIDv2
  ['2002::', 16], // 6to4（可内嵌私网 IPv4，保守拒绝）
  ['2001::', 32], // Teredo（可内嵌私网 IPv4，保守拒绝）
  ['64:ff9b::', 96], // NAT64
  ['100::', 64], // 丢弃前缀
].map(([network, bits]) => [ipv6ToBigInt(network), bits])

export function isPrivateIPv6(ip) {
  const value = ipv6ToBigInt(ip)
  if (value === null) return true
  // 只有全球单播 2000::/3 才继续细判，其余传统特殊地址一律保守拒绝。
  if (!inV6(value, 0x20000000n << 96n, 3)) return true
  for (const [network, bits] of V6_SPECIAL) if (inV6(value, network, bits)) return true
  return false
}

/** 仅全球可路由的公网地址返回 true；任何解析失败都按危险处理。 */
export function isPublicAddress(address) {
  const raw = String(address || '').replace(/^\[|\]$/g, '').split('%')[0]
  const family = isIP(raw)
  if (family === 4) return !isPrivateIPv4(raw)
  if (family === 6) return !isPrivateIPv6(raw)
  return false
}

export function isLoopbackOrPrivateHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (host === 'localhost' || host === '::1') return true
  if (LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true
  const family = isIP(host)
  if (family === 4) return isPrivateIPv4(host)
  if (family === 6) return isPrivateIPv6(host)
  return false
}

function parseUrl(raw, code = 'DOWNLOAD_UNSAFE_URL') {
  let url
  try { url = new URL(String(raw || '')) } catch { throw newError(code, { message: 'URL 无法解析' }) }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw newError(code, { message: '只允许 http / https' })
  if (url.username || url.password) throw newError(code, { message: 'URL 不允许包含账号密码' })
  if (!url.hostname) throw newError(code, { message: 'URL 缺少主机名' })
  return url
}

/** 视频下载地址必须是来自 OneBot 的公网 http(s) 地址；在解析 DNS 前后各有校验。 */
export function assertSafeRemoteUrl(raw, { allowLoopback = false } = {}) {
  const url = parseUrl(raw, 'DOWNLOAD_UNSAFE_URL')
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!allowLoopback && (host === 'localhost' || host.endsWith('.localhost'))) throw newError('DOWNLOAD_UNSAFE_URL', { message: '下载地址指向本机' })
  const family = isIP(host)
  if (!allowLoopback && family && !isPublicAddress(host)) throw newError('DOWNLOAD_UNSAFE_URL', { message: '下载地址指向非公网 IP' })
  if (url.href.length > 4096) throw newError('DOWNLOAD_UNSAFE_URL', { message: '下载地址过长' })
  return url
}

/** 管理员配置的模型端点。允许本地/局域网；公网由外部传输授权单独控制。 */
export function parseEndpointUrl(raw, label = 'API Base URL') {
  let url
  try { url = new URL(String(raw || '').trim()) } catch { throw newError('NOT_CONFIGURED', { message: `${label} 未配置或格式无效` }) }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw newError('NOT_CONFIGURED', { message: `${label} 只允许 http / https` })
  if (url.username || url.password) throw newError('NOT_CONFIGURED', { message: `${label} 不允许包含账号密码` })
  if (url.search || url.hash) throw newError('NOT_CONFIGURED', { message: `${label} 不要带查询参数或片段，请将凭据放在 API Key 设置` })
  return url
}

export function hostOfUrl(raw) {
  try { return new URL(raw).hostname.replace(/^\[|\]$/g, '').toLowerCase() } catch { return '' }
}

export function isLocalEndpoint(raw) {
  return isLoopbackOrPrivateHost(hostOfUrl(raw))
}

/** 判断某个已配置端点的外发许可。不会做 DNS 查询，避免把域名解析变成外发动作。 */
export function assertOutboundAllowed(rawUrl, settings, label = '模型服务') {
  if (isLocalEndpoint(rawUrl)) return
  if (settings.externalDataEnabled !== true || settings.externalConsent !== true) {
    throw newError('EXTERNAL_NOT_CONFIRMED', {
      message: `${label} 是外部地址，但外部数据传输未开启或未确认授权`,
      userMessage: '我还没学会看视频呢，等主人把视觉模型和授权都配置好再来找我吧。',
    })
  }
}

export function hashText(text, length = 64) {
  return createHash('sha256').update(String(text)).digest('hex').slice(0, length)
}

/** 不把 QQ 号或群号直接当目录名。 */
export function principalHash(chatId, userId) {
  return hashText(JSON.stringify([String(chatId || ''), String(userId || '')]), 40)
}

export function makeTaskDir(base = tmpdir()) {
  let dir
  try { dir = mkdtempSync(join(base, 'aurabot-video-vision-')) } catch (error) {
    if (error?.code === 'ENOSPC') throw newError('DISK_FULL', { message: '创建临时目录时磁盘空间不足', cause: error })
    throw newError('TEMP_FILE_FAILED', { message: `无法创建临时目录：${error.code || error.message}`, cause: error })
  }
  return dir
}

export function removeDirSafe(dir) {
  if (!dir) return true
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 })
    return true
  } catch {
    return false
  }
}

/** 无论回调成功还是抛错都删除任务目录，返回回调结果。 */
export async function withTaskDir(fn, { base = tmpdir(), onCleanupFailed = null } = {}) {
  const dir = makeTaskDir(base)
  try { return await fn(dir) } finally {
    if (!removeDirSafe(dir) && typeof onCleanupFailed === 'function') {
      try { onCleanupFailed() } catch {}
    }
  }
}

export function randomToken(bytes = 12) {
  return randomBytes(bytes).toString('hex')
}

export function clipText(value, max = 1000) {
  const text = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim()
  return text.length > max ? text.slice(0, Math.max(0, max - 1)) + '…' : text
}

export function escapeForPromptJson(value) {
  // 避免 U+2028/U+2029 与起分隔作用的尖括号干扰外层提示；仍保持合法 JSON。
  return JSON.stringify(value)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}
