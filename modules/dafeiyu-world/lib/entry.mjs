/**
 * 入口发现：把「固定地址」和「会变的真实入口」分开。
 *
 * 面板里可以填三种地址：
 *   ws://ip:26048            直接用（局域网 / 自建服务端）
 *   wss://xxx.trycloudflare.com  直接用（公网快速隧道，重启后会变）
 *   https://固定域名          先去问一下 /api/entry，拿当前真正的 wss 地址
 *
 * 第三种是市场版默认值：固定域名只回一行 JSON（几十字节），游戏流量走不计量
 * 的 Cloudflare 隧道，所以地址轮换对用户透明，也不会把 ngrok 的额度烧掉。
 */

const TIMEOUT_MS = 8000

/** 是不是「先去问一下」的类型 */
export function isSeedUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim())
}

/** 把面板里填的地址解析成真正能连的 ws(s) 地址；已经是 ws(s) 就原样返回 */
export async function resolveEntryUrl(raw, opts = {}) {
  const fetchImpl = opts.fetch || fetch
  const s = String(raw || '').trim()
  if (!s) throw new Error('还没填世界地址')
  if (/^wss?:\/\//i.test(s)) return s
  if (!/^https?:\/\//i.test(s)) throw new Error('地址要以 ws:// 、wss:// 或 https:// 开头')

  const base = s.replace(/\/+$/, '')
  const target = /\/api\/entry$/i.test(base) ? base : base + '/api/entry'
  let r
  try {
    r = await fetchImpl(target, {
      signal: AbortSignal.timeout(opts.timeoutMs || TIMEOUT_MS),
      headers: { accept: 'application/json', 'ngrok-skip-browser-warning': '1' },
    })
  } catch (e) {
    throw new Error('问不到世界地址（' + (e.name === 'TimeoutError' ? '超时' : e.message) + '）')
  }
  if (!r.ok) throw new Error('世界地址服务返回 ' + r.status)
  let j
  try { j = await r.json() } catch { throw new Error('世界地址服务返回的不是 JSON') }
  if (!j || j.ok === false) throw new Error((j && j.error) || '世界现在没开')
  const ws = String(j.ws || '').trim()
  if (!/^wss?:\/\//i.test(ws)) throw new Error('世界地址服务里没有可用的 ws 地址')
  return ws
}
