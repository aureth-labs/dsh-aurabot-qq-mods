import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { encodeQrPng } from '../lib/qrpng.mjs'
import { createQr, queryStatus, waitLogin } from '../lib/qr.mjs'

const realFetch = globalThis.fetch
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'miyoushe-test-'))
}
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test.afterEach(() => { globalThis.fetch = realFetch })

test('二维码 PNG：合法 PNG、内容不同图不同、超长会明确报错', () => {
  const url = 'https://user.mihoyo.com/login-platform/mobile.html?expire=1796843004&tk=0bb6a4e6-cca5-463d-884f-08a6a3685f2b&token_types=4#/login/qr'
  const a = encodeQrPng(url)
  assert.match(a, /^data:image\/png;base64,/)
  const buf = Buffer.from(a.slice(a.indexOf(',') + 1), 'base64')
  assert.ok(buf.subarray(0, 8).equals(PNG_SIG), 'PNG 文件头')
  assert.ok(buf.length > 500 && buf.length < 200_000, `体积合理：${buf.length}`)
  const b = encodeQrPng(url.replace('expire=1796843004', 'expire=1796843005'))
  assert.notEqual(a, b, '不同链接应生成不同二维码')
  assert.throws(() => encodeQrPng('x'.repeat(300)), /内容太长/)
})

test('createQr：调官方接口拿 ticket，写 PNG 文件和 device_id', async () => {
  const dir = tempDir()
  const stateFile = join(dir, 'device.json')
  const seen = []
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), headers: init.headers || {}, body: init.body })
    return jsonResponse({ retcode: 0, message: 'OK', data: { url: 'https://user.mihoyo.com/login-platform/mobile.html?expire=1&tk=t1&token_types=4#/login/qr', ticket: 't1' } })
  }
  try {
    const qr = await createQr({ dir: join(dir, 'qr'), stateFile })
    assert.equal(qr.ticket, 't1')
    assert.match(qr.url, /^https:\/\/user\.mihoyo\.com\//)
    assert.ok(existsSync(qr.file), '二维码文件应生成')
    const png = readFileSync(qr.file)
    assert.ok(png.subarray(0, 8).equals(PNG_SIG), '发出去的是 PNG')
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, 'https://passport-api.miyoushe.com/account/ma-cn-passport/web/createQRLogin')
    assert.equal(seen[0].headers['x-rpc-app_id'], 'bll8iq97cem8')
    assert.ok(seen[0].headers['x-rpc-device_id'], '必须带 device_id 头')
    const dev = JSON.parse(readFileSync(stateFile, 'utf8'))
    assert.ok(dev.deviceId.length > 10)
    // 第二次用同一个 device_id
    await createQr({ dir: join(dir, 'qr'), stateFile })
    assert.equal(seen[1].headers['x-rpc-device_id'], seen[0].headers['x-rpc-device_id'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createQr：接口报错要报人话，不能当成拿到码', async () => {
  const dir = tempDir()
  globalThis.fetch = async () => jsonResponse({ retcode: -3005, message: '参数不合法' })
  try {
    await assert.rejects(() => createQr({ dir, stateFile: join(dir, 'device.json') }), /生成登录二维码失败：参数不合法/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('queryStatus：Confirmed 时把 Set-Cookie 拼成 cookie 字符串', async () => {
  const dir = tempDir()
  const stateFile = join(dir, 'device.json')
  const headers = new Headers({ 'content-type': 'application/json' })
  headers.append('set-cookie', 'ltuid_v2=123456; Path=/; HttpOnly')
  headers.append('set-cookie', 'ltoken_v2=v2_lt; Path=/; HttpOnly')
  headers.append('set-cookie', 'cookie_token_v2=ct; Path=/')
  globalThis.fetch = async () => new Response(JSON.stringify({ retcode: 0, message: 'OK', data: { status: 'Confirmed' } }), { status: 200, headers })
  try {
    const r = await queryStatus('t1', { stateFile })
    assert.equal(r.status, 'Confirmed')
    assert.equal(r.cookie, 'ltuid_v2=123456; ltoken_v2=v2_lt; cookie_token_v2=ct')
    assert.deepEqual(r.cookies, ['ltuid_v2=123456', 'ltoken_v2=v2_lt', 'cookie_token_v2=ct'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('queryStatus：Scanned / Expired / Cancelled 如实返回', async () => {
  const dir = tempDir()
  const stateFile = join(dir, 'device.json')
  try {
    globalThis.fetch = async () => jsonResponse({ retcode: 0, data: { status: 'Scanned' } })
    assert.equal((await queryStatus('t1', { stateFile })).status, 'Scanned')
    globalThis.fetch = async () => jsonResponse({ retcode: -3501, message: '二维码已失效' })
    const exp = await queryStatus('t1', { stateFile })
    assert.equal(exp.status, 'Expired')
    globalThis.fetch = async () => jsonResponse({ retcode: -3505, message: '扫码登录已取消' })
    assert.equal((await queryStatus('t1', { stateFile })).status, 'Cancelled')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('waitLogin：过期马上返回失败，不会一直等到超时', async () => {
  const dir = tempDir()
  const stateFile = join(dir, 'device.json')
  globalThis.fetch = async () => jsonResponse({ retcode: -3501, message: '二维码已失效' })
  try {
    const started = Date.now()
    const r = await waitLogin({ ticket: 't1', timeoutMs: 30_000, stateFile })
    assert.equal(r.ok, false)
    assert.equal(r.status, 'Expired')
    assert.ok(Date.now() - started < 5_000, '过期应立刻返回')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
