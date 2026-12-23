import assert from 'node:assert/strict'
import test from 'node:test'
import { ACT, GAME_NAMES, parseCookie, fetchRoles, signAccount, signAll, summaryText } from '../lib/signer.mjs'

const realFetch = globalThis.fetch
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function stubFetch(handler) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? String(init.body) : '' }
    calls.push(call)
    return handler(call)
  }
  return calls
}

test.afterEach(() => { globalThis.fetch = realFetch })

test('支持的游戏表：五个游戏、act_id / signgame / 域名都对', () => {
  assert.deepEqual(GAME_NAMES, ['原神', '崩铁', '绝区零', '未定事件簿', '星布谷地'])
  assert.equal(ACT.hk4e_cn.actId, 'e202311201442471')
  assert.equal(ACT.hkrpg_cn.actId, 'e202304121516551')
  assert.equal(ACT.nap_cn.actId, 'e202406242138391')
  assert.equal(ACT.nap_cn.host, 'https://act-nap-api.mihoyo.com')
  assert.equal(ACT.nxx_cn.actId, 'e202202251749321')
  assert.equal(ACT.nxx_cn.noSigngameHeader, true)
  assert.equal(ACT.hyg_cn.actId, 'e202611241658231')
  assert.equal(ACT.hyg_cn.signgame, 'hyg')
  assert.equal(ACT.hyg_cn.host, 'https://api-takumi.mihoyo.com')
})

test('parseCookie：认 ltuid_v2 / ltoken_v2 / cookie_token_v2，也认老字段', () => {
  const c = parseCookie('foo=bar; ltoken_v2=v2_lt; ltuid_v2=123456; cookie_token_v2=ct; _MHYUUID=u')
  assert.equal(c.stuid, '123456')
  assert.equal(c.stoken, 'v2_lt')
  assert.equal(c.ltoken, 'v2_lt')
  assert.equal(c.cookieToken, 'ct')
  assert.equal(c.raw, 'foo=bar; ltoken_v2=v2_lt; ltuid_v2=123456; cookie_token_v2=ct; _MHYUUID=u')
  // 老字段
  const old = parseCookie('stoken=st; stuid=999')
  assert.equal(old.stuid, '999')
  assert.equal(old.stoken, 'st')
  // 空 / 缺字段
  assert.equal(parseCookie('').stoken, '')
  assert.equal(parseCookie(undefined).stuid, '')
})

test('signAccount：逐游戏签到，0 成功、-5003 已签、其它 retcode 失败', async () => {
  const store = {
    '10001': {
      stoken: 'st',
      raw: 'ltuid_v2=1; ltoken_v2=st',
      rolesAt: new Date().toISOString(),
      roles: [
        { game: '原神', biz: 'hk4e_cn', uid: 'u1', region: 'cn_gf01', nickname: '旅行者' },
        { game: '崩铁', biz: 'hkrpg_cn', uid: 'u2', region: 'prod_gf_cn', nickname: '开拓者' },
        { game: '绝区零', biz: 'nap_cn', uid: 'u3', region: 'prod_gf_cn', nickname: '绳匠' },
        { game: '未定事件簿', biz: 'nxx_cn', uid: 'u4', region: 'cn_gf01', nickname: '律师' },
        { game: '星布谷地', biz: 'hyg_cn', uid: 'u5', region: 'prod_gf_cn', nickname: '种星人' },
      ],
    },
  }
  const byUid = {
    u1: { retcode: 0, message: 'OK' },
    u2: { retcode: -5003, message: '已签到' },
    u3: { retcode: 1008, message: '登录失效，请重新登录' },
    u4: { retcode: 0, message: 'OK' },
    u5: { retcode: 0, message: 'OK' },
  }
  const calls = stubFetch((call) => {
    if (call.url.includes('/binding/api/getUserGameRolesByCookie')) throw new Error('不该重新拉角色')
    const uid = JSON.parse(call.body).uid
    return jsonResponse(byUid[uid])
  })

  const items = await signAccount(store, '10001')
  assert.equal(calls.length, 5, '五个游戏各签一次')
  const byGame = Object.fromEntries(items.map((x) => [x.game, x]))
  assert.equal(byGame['原神'].ok, true)
  assert.equal(byGame['原神'].already, false)
  assert.equal(byGame['崩铁'].ok, true)
  assert.equal(byGame['崩铁'].already, true)
  assert.equal(byGame['绝区零'].ok, false)
  assert.equal(byGame['绝区零'].retcode, 1008)
  assert.match(byGame['绝区零'].message, /登录失效/)
  assert.equal(byGame['未定事件簿'].ok, true)
  assert.equal(byGame['星布谷地'].ok, true)

  // 请求内容：act_id、region、uid、lang 和签名头
  const hyg = calls.find((c) => c.url.endsWith('/event/luna/hyg/sign'))
  assert.ok(hyg, '星布谷地应走 /event/luna/hyg/sign')
  assert.equal(hyg.method, 'POST')
  assert.equal(hyg.headers['x-rpc-signgame'], 'hyg')
  assert.equal(hyg.headers.DS.split(',').length, 3, 'DS 由 时间,随机串,md5 三段组成')
  assert.deepEqual(JSON.parse(hyg.body), { act_id: 'e202611241658231', region: 'prod_gf_cn', uid: 'u5', lang: 'zh-cn' })
  const nxx = calls.find((c) => c.url.endsWith('/event/luna/nxx/sign'))
  assert.equal(nxx.headers['x-rpc-signgame'], undefined, '未定事件簿不带 x-rpc-signgame 头')
  const zzz = calls.find((c) => c.url.includes('act-nap-api.mihoyo.com'))
  assert.ok(zzz, '绝区零走 act-nap-api.mihoyo.com')
})

test('signAccount：角色缓存缺游戏 / 过期时重新拉角色', async () => {
  const store = {
    '10002': {
      stoken: 'st',
      raw: 'ltuid_v2=2; ltoken_v2=st',
      rolesAt: new Date().toISOString(),
      roles: [{ game: '原神', biz: 'hk4e_cn', uid: 'u1', region: 'cn_gf01', nickname: '旅行者' }],
    },
  }
  const rolesByBiz = {
    hk4e_cn: [{ game_uid: 'u1', region: 'cn_gf01', nickname: '旅行者', level: 60 }],
    hkrpg_cn: [{ game_uid: 'u2', region: 'prod_gf_cn', nickname: '开拓者', level: 70 }],
    nap_cn: [{ game_uid: 'u3', region: 'prod_gf_cn', nickname: '绳匠', level: 60 }],
    nxx_cn: [{ game_uid: 'u4', region: 'cn_gf01', nickname: '律师', level: 80 }],
    hyg_cn: [{ game_uid: 'u5', region: 'prod_gf_cn', nickname: '种星人', level: 20 }],
  }
  const calls = stubFetch((call) => {
    const url = new URL(call.url)
    if (url.pathname.includes('getUserGameRolesByCookie')) return jsonResponse({ retcode: 0, data: { list: rolesByBiz[url.searchParams.get('game_biz')] || [] } })
    return jsonResponse({ retcode: 0, message: 'OK' })
  })
  const items = await signAccount(store, '10002')
  assert.equal(calls.filter((c) => c.url.includes('getUserGameRolesByCookie')).length, 5, '缺游戏就重新拉五个 game_biz')
  assert.equal(items.length, 5)
  assert.equal(store['10002'].roles.length, 5, '角色缓存应被更新')
  assert.ok(items.every((x) => x.ok))
})

test('fetchRoles：按 game_biz 汇总角色，接口报错也记下来', async () => {
  stubFetch((call) => {
    const biz = new URL(call.url).searchParams.get('game_biz')
    if (biz === 'nap_cn') return jsonResponse({ retcode: -100, message: '系统繁忙' })
    return jsonResponse({ retcode: 0, data: { list: [{ game_uid: '9' + biz, region: 'cn_gf01', nickname: 'N', level: 1 }] } })
  })
  const roles = await fetchRoles('cookie')
  assert.equal(roles.filter((r) => r.uid).length, 4, '原神/崩铁/未定/星布谷地有角色')
  assert.ok(roles.some((r) => r.biz === 'nap_cn' && r.error === '系统繁忙'))
  assert.ok(roles.some((r) => r.biz === 'hyg_cn' && r.uid === '9hyg_cn'))
})

test('signAll：按账号分组，缺 stoken 的账号记成错误而不是抛掉', async () => {
  const store = {
    '1': {
      stoken: 'st',
      raw: 'ltuid_v2=1; ltoken_v2=st',
      rolesAt: new Date().toISOString(),
      roles: [{ game: '原神', biz: 'hk4e_cn', uid: 'u1', region: 'cn_gf01', nickname: '甲' }],
    },
    '2': { raw: 'ltuid_v2=2' }, // 没有 stoken
  }
  stubFetch(() => jsonResponse({ retcode: 0, message: 'OK' }))
  const results = await signAll(store)
  assert.equal(results.length, 2)
  assert.equal(results[0].qq, '1')
  assert.equal(results[0].ok, 1)
  assert.equal(results[0].total, 1)
  assert.equal(results[1].qq, '2')
  assert.equal(results[1].ok, 0)
  assert.match(results[1].error, /缺 stoken/)
})

test('summaryText：一行一个账号，失败原因带出来', () => {
  const text = summaryText([
    { qq: '1', ok: 2, total: 2, items: [{ game: '原神', nickname: '甲', ok: true, already: false }, { game: '崩铁', nickname: '甲', ok: true, already: true }] },
    { qq: '2', ok: 0, total: 0, error: '网络不通', items: [] },
  ])
  assert.equal(text, '甲(1)：原神✓ 崩铁今天已签\n2(2)：网络不通')
  assert.match(summaryText([]), /还没有任何米游社账号/)
})
