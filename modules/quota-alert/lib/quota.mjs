/**
 * lib/quota.mjs —— 看余额、判要不要提醒（纯函数 + 一次 GET，方便测试）。
 */

export const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'

/** 从 DeepSeek 的返回里读总余额（元）。认不出返回 null。 */
export function readBalance(json) {
  const infos = json && Array.isArray(json.balance_infos) ? json.balance_infos : []
  if (!infos.length) return null
  const b = infos[0] || {}
  const n = Number(b.total_balance)
  return Number.isFinite(n) ? n : null
}

/**
 * 要不要提醒。
 * @param {{balance:number, now:number, cfg:{thresholdYuan:number, cooldownHours:number}, state:{lastAlertAt?:number, lastAlertedBalance?:number}}} p
 * @returns {{alert:boolean, why:string}}
 */
export function shouldAlert({ balance, now, cfg, state = {} }) {
  if (!Number.isFinite(balance)) return { alert: false, why: '余额读不出来' }
  if (balance > cfg.thresholdYuan) return { alert: false, why: '还没到线' }
  const cd = Math.max(1, Number(cfg.cooldownHours) || 12) * 3600_000
  const last = Number(state.lastAlertAt) || 0
  if (last && now - last < cd) return { alert: false, why: '刚提醒过，等冷却' }
  return { alert: true, why: '余额到线了' }
}

/** 提醒的话（也放在这里，方便测试）。 */
export function alertText(balance, thresholdYuan) {
  const money = '¥' + Number(balance).toFixed(2)
  return `爹 余额只剩 ${money} 了（警戒线 ¥${thresholdYuan}） 记得充一下`
}

/** 去 DeepSeek 查余额。返回 {ok, balance?, why?} */
export async function fetchBalance(key, { fetchImpl, timeoutMs = 10000 } = {}) {
  const f = fetchImpl || ((u, o) => fetch(u, o))
  if (!key) return { ok: false, why: '没有 key' }
  try {
    const r = await f(DEEPSEEK_BALANCE_URL, {
      headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!r.ok) return { ok: false, why: 'HTTP ' + r.status }
    const json = await r.json()
    const balance = readBalance(json)
    if (balance == null) return { ok: false, why: '认不出返回的格式' }
    return { ok: true, balance }
  } catch (error) {
    return { ok: false, why: error && error.name === 'TimeoutError' ? '超时了' : '连不上' }
  }
}
