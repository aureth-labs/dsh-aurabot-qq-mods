/**
 * 入口发现：把「固定地址」和「会变的真实入口」分开。
 *
 * 面板里可以填三种地址：
 *   ws://ip:26048            直接用（局域网 / 自建服务端）
 *   wss://xxx.trycloudflare.com  直接用（公网快速隧道，重启后会变）
 *   https://固定域名          先去问一下 /api/entry，拿当前真正的 wss 地址
 *
 * 第三种是市场版默认值：固定域名只回一行 JSON（几十字节），游戏流量走 serveo 的
 * SSH 反向隧道，所以地址轮换对用户透明。
 *
 * 2026-12-02：serveo 把 xiaoyu-world 这个子域名卡住了（对外一直 502，重连拿不回来），
 * 存着旧默认值的用户就永远停在「问不到世界入口」。所以这里加一份内置备用入口：
 * 用户填的那个问不通，就依次去问内置的几个固定入口，谁先答用谁——用户不用改配置。
 */

const TIMEOUT_MS = 8000

/** 作者长期开着的固定入口，按顺序试。前两个是 serveo 预留子域名，最后一个是 ngrok 固定域名
 *  （它后面是入口服务，同样只回一行 JSON；换一家隧道，serveo 整个不能用时还能进）。 */
export const KNOWN_SEEDS = [
  'https://dafeiyu-world.serveousercontent.com',
  'https://xiaoyu-world.serveousercontent.com',
  'https://epilogue-pregame-unscrew.ngrok-free.dev',
]

/** 是不是「先去问一下」的类型 */
export function isSeedUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim())
}

/** 把 `https://x/` `https://x/api/entry` 统一成 `https://x`，方便去重 */
function baseOf(s) {
  return String(s || '').trim().replace(/\/+$/, '').replace(/\/api\/entry$/i, '')
}

/**
 * 这次该依次问哪些入口。
 *   - 填的是 ws(s) 地址：只有它，不做任何猜测
 *   - 填的是 https 地址：先问它，再问内置的（去重、跳过和它相同的）
 *   - 没填：只问内置的
 */
export function entryCandidates(raw) {
  const s = String(raw || '').trim()
  if (s && /^wss?:\/\//i.test(s)) return [s]
  if (!s) return KNOWN_SEEDS.slice()
  const first = baseOf(s)
  const list = [first]
  for (const d of KNOWN_SEEDS) {
    if (!list.some((x) => x.toLowerCase() === d.toLowerCase())) list.push(d)
  }
  return list
}

/** 问一次 /api/entry，拿到 ws 地址；拿不到就扔错（错误信息里带原因，方便拼日志） */
async function askEntry(base, timeoutMs, fetchImpl) {
  const target = base + '/api/entry'
  let r
  try {
    r = await fetchImpl(target, {
      signal: AbortSignal.timeout(timeoutMs),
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

/** 上一次问通的入口：填的地址挂了以后，下次直接先问它，免得每次重连都先等一次超时 */
let lastGoodBase = ''

/** 测试用：清掉「上次问通的入口」 */
export function resetEntryHint() {
  lastGoodBase = ''
}

/** 把面板里填的地址解析成真正能连的 ws(s) 地址；已经是 ws(s) 就原样返回 */
export async function resolveEntryUrl(raw, opts = {}) {
  const fetchImpl = opts.fetch || fetch
  const s = String(raw || '').trim()
  if (!s) throw new Error('还没填世界地址')
  if (/^wss?:\/\//i.test(s)) return s
  if (!/^https?:\/\//i.test(s)) throw new Error('地址要以 ws:// 、wss:// 或 https:// 开头')

  const list = entryCandidates(s)
  if (lastGoodBase) {
    const i = list.findIndex((x) => x.toLowerCase() === lastGoodBase.toLowerCase())
    if (i > 0) list.unshift(list.splice(i, 1)[0])
  }
  const errors = []
  for (const base of list) {
    try {
      const ws = await askEntry(base, opts.timeoutMs || TIMEOUT_MS, fetchImpl)
      lastGoodBase = base
      return ws
    } catch (e) {
      errors.push(base + ' → ' + e.message)
      // 日志只是辅助，回调自身出错不能把「换备用入口」这件事带崩
      try { if (typeof opts.log === 'function') opts.log('入口 ' + base + ' 不通：' + e.message) } catch { /* ignore */ }
    }
  }
  throw new Error(errors.join('；'))
}
