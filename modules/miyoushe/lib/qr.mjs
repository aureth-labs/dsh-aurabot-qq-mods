// 米游社扫码登录：走米游社官方的 passport 扫码接口（不需要浏览器）。
//
// 流程：
//   1. POST passport-api.miyoushe.com/account/ma-cn-passport/web/createQRLogin
//      → { url, ticket }；把 url 编码成二维码 PNG
//   2. 用户用米游社 App 扫码并在手机上点「确认登录」
//   3. POST .../queryQRLoginStatus { ticket } → status 变 Confirmed 时，登录 Cookie 在响应头 Set-Cookie 里
//   4. 把 Cookie 交给调用方按 QQ 存下来
//
// 请求头 x-rpc-app_id / x-rpc-device_id 是官方接口要求的；device_id 每次安装随机生成一次并记住。
// 参考：UIGF-org/mihoyo-api-collect 的「米游社扫码登录」文档。

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { encodeQrPng } from './qrpng.mjs'

const HOST = 'https://passport-api.miyoushe.com'
const APP_ID = 'bll8iq97cem8'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function deviceId(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (j && typeof j.deviceId === 'string' && j.deviceId.length > 10) return j.deviceId
  } catch { /* 没有就生成 */ }
  const id = crypto.randomUUID()
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ deviceId: id, createdAt: new Date().toISOString() }, null, 2))
  } catch { /* 写不了也无所谓 */ }
  return id
}

function headers(device) {
  return {
    'content-type': 'application/json',
    'x-rpc-app_id': APP_ID,
    'x-rpc-device_id': device,
    'user-agent': UA,
    origin: 'https://user.mihoyo.com',
    referer: 'https://user.mihoyo.com/',
  }
}

/**
 * 生成登录二维码图片。
 * @returns {Promise<{ticket:string, file:string, url:string}>}
 */
export async function createQr({ dir, stateFile, log } = {}) {
  const device = deviceId(stateFile || path.join(dir || '.', 'device.json'))
  const res = await fetch(`${HOST}/account/ma-cn-passport/web/createQRLogin`, {
    method: 'POST', headers: headers(device), body: '{}', signal: AbortSignal.timeout(20000),
  })
  const json = await res.json().catch(() => ({}))
  if (json.retcode !== 0 || !json.data?.ticket) {
    throw new Error(`生成登录二维码失败：${json.message || json.retcode || '未知错误'}`)
  }
  const { url, ticket } = json.data
  const dataUrl = encodeQrPng(url, { scale: 6 })
  const outDir = dir || '.'
  fs.mkdirSync(outDir, { recursive: true })
  const file = path.join(outDir, `mys-qr-${Date.now()}.png`)
  fs.writeFileSync(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'))
  log?.info?.('米游社扫码：二维码已生成')
  return { ticket, file, url }
}

/** 查一次扫码状态；Confirmed 时把 Set-Cookie 拼成 cookie 字符串返回。 */
export async function queryStatus(ticket, { stateFile, dir, log } = {}) {
  const device = deviceId(stateFile || path.join(dir || '.', 'device.json'))
  const res = await fetch(`${HOST}/account/ma-cn-passport/web/queryQRLoginStatus`, {
    method: 'POST', headers: headers(device), body: JSON.stringify({ ticket }), signal: AbortSignal.timeout(20000),
  })
  const json = await res.json().catch(() => ({}))
  if (json.retcode === -3001) throw new Error('请求头不对，扫码查询被拒')
  if (json.retcode === -3501) return { status: 'Expired', message: json.message }
  if (json.retcode === -3505) return { status: 'Cancelled', message: json.message }
  const status = json.data?.status || ''
  if (status !== 'Confirmed') return { status }
  // 登录 Cookie 在响应头里（ltuid_v2 / ltoken_v2 / cookie_token_v2 等）
  let setCookies = []
  try { setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [] } catch { setCookies = [] }
  const pairs = []
  for (const line of setCookies) {
    const first = String(line).split(';')[0]
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    if (!name || !value) continue
    pairs.push(`${name}=${value}`)
  }
  log?.info?.(`米游社扫码：登录已确认，拿到 ${pairs.length} 个 cookie 字段`)
  return { status, cookie: pairs.join('; '), cookies: pairs }
}

/** 轮询到确认（或过期/取消/超时）。 */
export async function waitLogin({ ticket, timeoutMs = 120000, dir, stateFile, log } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await queryStatus(ticket, { dir, stateFile, log })
      if (r.status === 'Confirmed') return { ok: true, cookie: r.cookie }
      if (r.status === 'Expired' || r.status === 'Cancelled') return { ok: false, status: r.status, message: r.message }
    } catch (error) {
      log?.warn?.('米游社扫码：查询状态失败（继续重试）：', error?.message || error)
    }
    await sleep(2000)
  }
  return { ok: false, status: 'Timeout' }
}
