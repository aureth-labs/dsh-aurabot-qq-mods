// 下载图片：限大小、限协议、挡掉内网地址（防 SSRF）。支持 http(s) / base64:// / 本地文件。
//
// 2026-11-30 从插件内部 src/core/net.js 抽出来，自己维护一份，
// 这样模块不再依赖插件内部源码（上架要求）。行为与原版保持一致：
//   · 每一跳重定向都重新做 SSRF 检查（防「公网地址 302 到你内网」）
//   · strict 模式下只要有一个内网地址就拒绝
//   · 大小上限在下载过程中边读边算，超了就中断

import { readFileSync, statSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { fileURLToPath } from 'node:url'

// ---------------- 内网地址判定 ----------------

/** IPv4 地址是不是内网 / 本机 / 保留地址。 */
function isPrivateIpv4 (ip) {
  const o = String(ip || '').split('.').map(Number)
  if (o.length !== 4 || o.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true
  const [a, b, c] = o
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127) // 100.64/10 运营商级 NAT
    || (a === 169 && b === 254) // 链路本地 / 云元数据
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (c === 0 || c === 2))
    || (a === 192 && b === 88 && c === 99) // 6to4 中继
    // 198.18.0.0/15 是基准测试段，但 Clash/fake-ip 也用它；不能当内网拦，否则代理用户图片全挂
    || (a === 198 && b === 51 && c === 100) // 文档
    || (a === 203 && b === 0 && c === 113) // 文档
    || a >= 224 // 组播 / 保留
}

const v4FromGroups = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`

/** 把 IPv6 文本拆成 8 个 16 位数字；不合法返回 null。 */
function v6Groups (ip) {
  const s = String(ip || '').toLowerCase().split('%')[0]
  const parts = s.split('::')
  if (parts.length > 2) return null
  const head = parts[0] ? parts[0].split(':') : []
  const tail = parts.length === 2 ? (parts[1] ? parts[1].split(':') : []) : null
  if (tail === null) {
    if (head.length !== 8) return null
    return head.map(parseGroup)
  }
  const fill = 8 - head.length - tail.length
  if (fill < 0) return null
  return [...head, ...Array(fill).fill('0'), ...tail].map(parseGroup)
}

function parseGroup (x) {
  if (!/^[0-9a-f]{1,4}$/.test(x)) return NaN
  return parseInt(x, 16)
}

/**
 * IPv6 里嵌的 IPv4（::ffff:a.b.c.d / ::ffff:xxxx:xxxx）已经在上层转成十六进制；
 * 这里统一按 16 位分组判断。IPv4-mapped、NAT64、6to4、Teredo 等能夹带内网 IPv4 的
 * 前缀整套拒绝，避免用一条公网 IPv6 骗过检查。
 */
function isPrivateIpv6 (g) {
  if (!g || g.some((x) => !Number.isInteger(x) || x < 0 || x > 0xffff)) return true
  if (g.every((x) => x === 0)) return true // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true // ::1
  // ::ffff:0:0/96（IPv4-mapped）：按最后 32 位当 IPv4 检查
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isPrivateIpv4(v4FromGroups(g[6], g[7]))
  }
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true // ::/96
  if (g[0] === 0x64 && g[1] === 0xff9b) return true // NAT64
  if (g[0] === 0x2002) return true // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true // 文档
  if ((g[0] & 0xfe00) === 0xfc00) return true // ULA fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true // 链路本地
  if ((g[0] & 0xff00) === 0xff00) return true // 组播
  return false
}

export function isPrivateIp (ip) {
  if (!ip) return true
  let s = String(ip).trim().toLowerCase().split('%')[0]
  if (!s) return true
  if (isIP(s) === 4) return isPrivateIpv4(s)
  // URL 解析器会把 [::ffff:192.168.1.1] 正规化成 [::ffff:c0a8:101]；
  // 这里再兼容 DNS 直接返回带点分 IPv4 的形态，先转成十六进制分组。
  if (s.includes('.')) {
    const m = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/)
    if (!m) return true
    const v4 = m[1].split('.').map(Number)
    if (v4.length !== 4 || v4.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true
    s = s.slice(0, m.index) + (((v4[0] << 8) | v4[1]).toString(16)) + ':' + (((v4[2] << 8) | v4[3]).toString(16))
  }
  if (isIP(s) === 4) return isPrivateIpv4(s)
  return isPrivateIpv6(v6Groups(s))
}

/**
 * 检查一组 IP 里有没有内网地址。
 * 默认严格：只要有一个是内网就拦。
 */
export function ssrfBlocked (ips, mode = 'strict') {
  const list = (Array.isArray(ips) ? ips : []).filter((x) => typeof x === 'string' && x)
  if (!list.length) return true
  return mode === 'loose' ? list.every(isPrivateIp) : list.some(isPrivateIp)
}

/** 这个地址能不能访问：只允许 http/https，不能是本机 / 内网。 */
export async function assertPublicUrl (url) {
  const u = new URL(url)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只允许 http / https')
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost')) throw new Error('不允许访问本机地址')
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true, verbatim: true })).map((x) => x.address)
  if (ssrfBlocked(ips)) throw new Error('不允许访问内网地址')
}

/**
 * 手动跟重定向：每一跳都重新做 SSRF 检查，避免「公网地址 302 到你内网」。
 * 默认最多 5 跳；fetchImpl 只给测试注入。
 */
export async function fetchGuarded (url, o = {}) {
  const fetchImpl = o.fetchImpl || fetch
  let current = String(url)
  for (let hop = 0; hop <= 5; hop++) {
    await assertPublicUrl(current)
    const r = await fetchImpl(current, { signal: AbortSignal.timeout(o.timeoutMs ?? 20000), redirect: 'manual' })
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const loc = r.headers.get('location')
      if (loc) {
        current = new URL(loc, current).href
        continue
      }
    }
    return r
  }
  throw new Error('重定向次数太多')
}

/** 把字节数写成「10.3MB」这种人话。错误信息里带上实际大小和上限，才好判断。 */
export function formatBytes (n) {
  const v = Number(n) || 0
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + 'MB'
  if (v >= 1024) return Math.round(v / 1024) + 'KB'
  return v + 'B'
}

/** 「太大了」这句话里两个数都要给，否则用户不知道该换图还是该调上限。 */
function tooLarge (actual, maxBytes) {
  return new Error(`图片太大：${formatBytes(actual)}，上限 ${formatBytes(maxBytes)}`)
}

/**
 * 取一段图片字节。
 *
 * @param {string} src http(s) 地址 / base64://… / file:// / 本地绝对路径
 * @param {{maxBytes?:number, timeoutMs?:number, allowLocal?:boolean, fetchImpl?:Function}} [o]
 * @returns {Promise<Buffer>}
 */
export async function fetchImage (src, o = {}) {
  const maxBytes = o.maxBytes ?? 10 * 1024 * 1024
  const s = String(src || '').trim()
  if (!s) throw new Error('没有地址')

  // base64:// 直接解
  if (s.startsWith('base64://')) {
    const buf = Buffer.from(s.slice(9), 'base64')
    if (buf.length > maxBytes) throw tooLarge(buf.length, maxBytes)
    return buf
  }

  // http(s)：走 SSRF 防护，边读边算大小
  if (/^https?:\/\//i.test(s)) {
    const r = await fetchGuarded(s, o)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const len = Number(r.headers.get('content-length') || 0)
    if (len > maxBytes) throw tooLarge(len, maxBytes)
    const reader = r.body.getReader()
    const chunks = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > maxBytes) {
        try { reader.cancel() } catch (e) { /* 忽略 */ }
        throw tooLarge(total, maxBytes)
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks)
  }

  // 本地文件：只在调用方明确允许时读（网关在本机，给的可能是本地缓存路径）
  if (o.allowLocal !== false) {
    const p = s.startsWith('file://') ? fileURLToPath(s) : s
    if (/^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/')) {
      if (statSync(p).size > maxBytes) throw tooLarge(statSync(p).size, maxBytes)
      return readFileSync(p)
    }
  }
  throw new Error('不认识的地址')
}

/**
 * 取一个 OneBot 图片段的字节：先试 url，再试 file；都不行就问网关 get_image 换真实地址。
 *
 * （SnowLuma 对内联来源的图片只给 `file: <md5>.png`，url 为空，所以最后一步是必需的。）
 *
 * @param {{type:string, data:object}} seg OneBot 消息段
 * @param {{call:Function}} onebot 要一个「有 call() 的网关对象」
 * @param {object} [o] 传给 fetchImage 的选项
 */
export async function segmentBytes (seg, onebot, o = {}) {
  const d = (seg && seg.data) || {}
  const tries = [d.url, d.file, d.path].filter((x) => typeof x === 'string' && x.trim())
  let lastErr = null
  for (const src of tries) {
    try {
      return await fetchImage(src, o)
    } catch (error) {
      lastErr = error
    }
  }
  if (onebot && d.file) {
    try {
      const info = await onebot.call('get_image', { file: d.file }, { timeoutMs: 15000 })
      for (const src of [info?.file, info?.url].filter(Boolean)) {
        try {
          return await fetchImage(src, o)
        } catch (error) {
          lastErr = error
        }
      }
    } catch (error) {
      lastErr = error
    }
  }
  throw lastErr || new Error('这个图片段没有可用的地址')
}
