// 米游社游戏签到核心逻辑：读账号、拉角色、逐游戏签到。
// 不碰 QQ、不碰模块 API，方便单独跑测试。
//
// 接口来自米游社 App 的签到活动：
//   - 角色列表 GET https://api-takumi.mihoyo.com/binding/api/getUserGameRolesByCookie?game_biz=…
//   - 签到     POST <host>/event/luna/<signgame>/sign
// 请求头里的 DS 是米游社 App 的请求签名（salt + 时间 + 随机串 + body 的 md5），版本号 2.11.1。

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** 支持的游戏：game_biz → 名称、活动 id、接口路径、接口域名。 */
export const ACT = {
  hk4e_cn: { name: '原神', actId: 'e202311201442471', signgame: 'hk4e', host: 'https://api-takumi.mihoyo.com' },
  hkrpg_cn: { name: '崩铁', actId: 'e202304121516551', signgame: 'hkrpg', host: 'https://api-takumi.mihoyo.com' },
  nap_cn: { name: '绝区零', actId: 'e202406242138391', signgame: 'zzz', host: 'https://act-nap-api.mihoyo.com' },
  nxx_cn: { name: '未定事件簿', actId: 'e202202251749321', signgame: 'nxx', host: 'https://api-takumi.mihoyo.com', noSigngameHeader: true },
  // 星布谷地：接口形状和原神/崩铁一致（/event/luna/hyg/sign），act_id 取自 MihoyoBBSTools 的 planet_act_id。
  hyg_cn: { name: '星布谷地', actId: 'e202611241658231', signgame: 'hyg', host: 'https://api-takumi.mihoyo.com' },
}

export const GAME_NAMES = Object.values(ACT).map((g) => g.name)

const SALT = '6s25p5ox5y14umn1p61aqyyvbvvl3lrt'
const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex')
const rand = (n) => {
  const c = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let s = ''
  for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)]
  return s
}

function appDs(query = '', body = '') {
  const t = Math.floor(Date.now() / 1000)
  const r = rand(6)
  return `${t},${r},${md5(`salt=${SALT}&t=${t}&r=${r}&b=${body}&q=${query}`)}`
}

function appHeaders(cookie, ds) {
  return {
    Cookie: cookie,
    DS: ds,
    'x-rpc-app_version': '2.11.1',
    'x-rpc-client_type': '5',
    'x-rpc-device_id': '7a852b4a-d005-4691-b5b4-dd25ab859aaf',
    'x-rpc-language': 'zh-cn',
    'User-Agent': 'okhttp/4.8.0',
  }
}

export function loadAccounts(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { return {} }
}

export function saveAccounts(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(store, null, 2) + '\n', 'utf8')
}

/** 从一段 cookie 里取出米游社登录要用的字段。 */
export function parseCookie(raw) {
  const text = String(raw || '').trim()
  const pick = (k) => {
    const m = text.match(new RegExp(`(?:^|;\\s*)${k}=([^;]+)`))
    return m ? m[1].trim() : ''
  }
  return {
    raw: text,
    stuid: pick('ltuid_v2') || pick('ltuid') || pick('stuid') || pick('account_id') || '',
    stoken: pick('stoken') || pick('ltoken_v2') || pick('ltoken') || '',
    ltoken: pick('ltoken_v2') || pick('ltoken') || '',
    cookieToken: pick('cookie_token_v2') || pick('cookie_token') || '',
  }
}

/** 用这份 cookie 查这个号有哪些游戏角色。 */
export async function fetchRoles(cookie) {
  const out = []
  for (const biz of Object.keys(ACT)) {
    try {
      const res = await fetch(`https://api-takumi.mihoyo.com/binding/api/getUserGameRolesByCookie?game_biz=${biz}`, {
        headers: { Cookie: cookie, 'User-Agent': 'okhttp/4.8.0', Referer: 'https://webstatic.mihoyo.com/' },
        signal: AbortSignal.timeout(15000),
      })
      const json = await res.json().catch(() => ({}))
      for (const role of json?.data?.list || []) {
        out.push({ game: ACT[biz].name, biz, uid: String(role.game_uid), region: role.region, nickname: role.nickname, level: role.level })
      }
      if (json?.retcode && json.retcode !== 0) out.push({ game: ACT[biz].name, biz, error: json.message || String(json.retcode) })
    } catch (error) {
      out.push({ game: ACT[biz].name, biz, error: String(error?.message || error) })
    }
  }
  return out
}

async function signOne(cookie, biz, role) {
  const act = ACT[biz]
  const body = JSON.stringify({ act_id: act.actId, region: role.region, uid: role.uid, lang: 'zh-cn' })
  const headers = { ...appHeaders(cookie, appDs('', body)), 'Content-Type': 'application/json' }
  if (!act.noSigngameHeader) headers['x-rpc-signgame'] = act.signgame
  const res = await fetch(`${act.host}/event/luna/${act.signgame}/sign`, {
    method: 'POST', headers, body, signal: AbortSignal.timeout(15000),
  })
  const json = await res.json().catch(() => ({}))
  return { game: act.name, nickname: role.nickname, uid: role.uid, retcode: json.retcode ?? null, message: json.message || '' }
}

/**
 * 给一个账号把能签的游戏都签一遍。
 * @param {object} store 账号表（会被原地更新角色缓存）
 * @param {string} qq
 * @returns {Promise<Array<{game:string,nickname?:string,ok:boolean,already?:boolean,retcode?:number|null,message?:string}>>}
 */
export async function signAccount(store, qq, { refreshRoles = true } = {}) {
  const entry = store[String(qq)]
  if (!entry?.stoken) throw new Error('还没有这个号（缺 stoken）')
  let roles = Array.isArray(entry.roles) ? entry.roles : []
  const stale = !entry.rolesAt || (Date.now() - Date.parse(entry.rolesAt)) > 24 * 3600 * 1000
  const missingGame = Object.keys(ACT).some((biz) => !roles.some((r) => r.biz === biz))
  if (refreshRoles && (!roles.length || roles.some((r) => r.error) || stale || missingGame)) {
    const fresh = await fetchRoles(entry.raw).catch(() => [])
    if (fresh.length) {
      roles = fresh
      entry.roles = fresh
      entry.rolesAt = new Date().toISOString()
    }
  }
  const out = []
  for (const role of roles) {
    if (!role.uid || role.error) { out.push({ game: role.game, ok: false, message: role.error || '没找到这个游戏的角色' }); continue }
    try {
      const r = await signOne(entry.raw, role.biz, role)
      const already = r.retcode === -5003
      out.push({ game: r.game, nickname: r.nickname, ok: r.retcode === 0 || already, already, retcode: r.retcode, message: r.message })
    } catch (error) {
      out.push({ game: role.game, nickname: role.nickname, ok: false, message: String(error?.message || error) })
    }
  }
  return out
}

/** 所有人签一遍；返回按账号分组的结果。 */
export async function signAll(store, { accounts = null } = {}) {
  const qqs = accounts || Object.keys(store)
  const results = []
  for (const qq of qqs) {
    if (!store[String(qq)]) continue
    try {
      const items = await signAccount(store, qq)
      results.push({ qq: String(qq), ok: items.filter((x) => x.ok).length, total: items.length, items })
    } catch (error) {
      results.push({ qq: String(qq), ok: 0, total: 0, error: String(error?.message || error), items: [] })
    }
  }
  return results
}

/** 一行一条的简短汇总（发到 QQ 用）。 */
export function summaryText(results) {
  if (!results.length) return '还没有任何米游社账号，先发一次 cookie 过来才能签到。'
  const lines = []
  for (const r of results) {
    const name = (r.items.find((x) => x.nickname)?.nickname) || r.qq
    if (r.error) { lines.push(`${name}(${r.qq})：${r.error}`); continue }
    const detail = r.items.map((x) => {
      if (x.ok) return x.already ? `${x.game}今天已签` : `${x.game}✓`
      return `${x.game}✗(${x.message || x.retcode})`
    }).join(' ')
    lines.push(`${name}(${r.qq})：${detail}`)
  }
  return lines.join('\n')
}
