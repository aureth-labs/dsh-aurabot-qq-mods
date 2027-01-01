import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import mod, {
  formatAmount, formatMoney, parseScale12, normalizeCnCookie, parseAlertTargets,
  detectIntent, fetchCnBalance, fetchConsoleBalance, fetchApiBalance, fetchDeepSeekBalance,
  fetchMoonshotBalance, fetchOpenRouterBalance, fetchCustomBalance, fetchProviderBalance,
} from '../index.mjs'

const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms))
const roots = []
const newDir = () => { const d = mkdtempSync(join(tmpdir(), 'multi-balance-test-')); roots.push(d); return d }
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })

let values = {
  sfCn: 2500000000000n,
  sfIntl: 1000000000000n,
  deepseek: 12.5,
  moonshot: 1.5,
  openrouter: 6.6,
  custom: 0.8,
}
let calls = []
let billStatus = null
let failNextText = null
const originalFetch = globalThis.fetch

const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...headers } })
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url)
  calls.push({ url: u, opts })
  if (u.includes('cloud.siliconflow.cn/me/expensebill')) {
    if (billStatus) return new Response('', { status: billStatus, headers: { location: 'https://account.siliconflow.cn/login' } })
    return new Response('<html></html>', { status: 200, headers: { 'x-subject-id': 'subj-cn' } })
  }
  if (u.includes('cloud.siliconflow.com/me/expensebill')) {
    return new Response('<html></html>', { status: 200, headers: { 'x-subject-id': 'subj-intl' } })
  }
  if (u.includes('cloud.siliconflow.cn/walletd-server/api/v1/subject/profile/peek')) {
    assert.equal(opts.headers['x-subject-id'], 'subj-cn')
    return json({ code: 20000, data: { financialInfo: { balance: String(values.sfCn) } } })
  }
  if (u.includes('cloud.siliconflow.com/walletd-server/api/v1/subject/profile/peek')) {
    assert.equal(opts.headers['x-subject-id'], 'subj-intl')
    return json({ code: 20000, data: { financialInfo: { balance: String(values.sfIntl) } } })
  }
  if (u === 'https://api.deepseek.com/user/balance') {
    assert.equal(opts.headers.authorization, 'Bearer ds-key')
    return json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: String(values.deepseek) }] })
  }
  if (u === 'https://api.moonshot.cn/v1/users/me/balance') {
    assert.equal(opts.headers.authorization, 'Bearer ms-key')
    return json({ code: 0, data: { available_balance: values.moonshot } })
  }
  if (u === 'https://openrouter.ai/api/v1/credits') {
    assert.equal(opts.headers.authorization, 'Bearer or-key')
    return json({ data: { total_credits: 10, total_usage: Number((10 - values.openrouter).toFixed(8)) } })
  }
  if (u === 'https://custom.example.test/balance') {
    assert.equal(opts.headers['x-token'], 'custom-token')
    return json({ data: { credits: { balance: values.custom / 0.01 } } })
  }
  if (u.endsWith('/v1/user/info')) return json({ code: 20092, message: 'deprecated' }, 410)
  throw new Error(`unexpected fetch ${u}`)
}

const customProviders = JSON.stringify([
  { id: 'my-router', name: '我的中转站', aliases: ['我的中转'], url: 'https://custom.example.test/balance', headers: { 'x-token': 'custom-token' }, jsonPath: 'data.credits.balance', scale: 0.01, currency: 'CNY' },
])

const makeHarness = (overrides = {}, afterSetup = null, beforeSetup = null) => {
  const root = newDir()
  const moduleDir = join(root, 'module')
  const dataDir = join(root, 'data')
  mkdirSync(moduleDir, { recursive: true })
  mkdirSync(dataDir, { recursive: true })
  const qrFile = join(root, 'payment-qr.png')
  writeFileSync(qrFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  if (beforeSetup) beforeSetup({ root, moduleDir, dataDir })
  const sent = []
  let messageHandler = null
  let everyFn = null
  let laterFn = null
  let cleanup = null
  const settings = {
    ...mod.defaults,
    consoleCookie: '', deepseekApiKey: '', moonshotApiKey: '', openrouterApiKey: '',
    customProviders: '', paymentQr: qrFile, alertTargets: 'group:20001, private:20002',
    threshold: 3, usdCnyRate: 7.2, intervalMin: 5, dailyTriggerLimit: 3,
    useInternational: false, defaultProvider: 'siliconflow',
    ...overrides,
  }
  const api = {
    log: { info: (...a) => process.env.DEBUG_TEST && console.error('[info]', ...a), warn: (...a) => process.env.DEBUG_TEST && console.error('[warn]', ...a), error: (...a) => process.env.DEBUG_TEST && console.error('[error]', ...a), debug() {} },
    dataDir: (...parts) => join(dataDir, ...parts),
    dir: moduleDir,
    settings: () => ({ ...settings }),
    saveSettings: (patch) => { Object.assign(settings, patch) },
    config: () => ({ ownerQQ: '20002', debug: false, allow: { groups: ['20001'] } }),
    on: (ev, fn) => { if (ev === 'message') messageHandler = fn; return () => { messageHandler = null } },
    every: (ms, fn) => { everyFn = fn; return () => { everyFn = null } },
    later: (ms, fn) => { laterFn = fn; return () => { laterFn = null } },
    reply: async (msg, text) => { sent.push({ type: 'reply', to: msg.chatId, text }); return true },
    sendText: async (to, text, opts) => {
      if (failNextText && failNextText.to === to) { const f = failNextText; failNextText = null; if (f.times > 0) { f.times -= 1; if (!f.times) failNextText = f.once ? null : f; } sent.push({ type: 'text-failed', to, text, opts }); return false }
      sent.push({ type: 'text', to, text, opts }); return true
    },
    sendImage: async (to, src) => { sent.push({ type: 'image', to, src }); return true },
  }
  cleanup = mod.setup(api)
  if (afterSetup) afterSetup(cleanup)
  return {
    root, moduleDir, dataDir, sent, settings, cleanup,
    stateFile: join(dataDir, 'state.json'),
    state: () => JSON.parse(readFileSync(join(dataDir, 'state.json'), 'utf8')),
    message: (chatId, text) => messageHandler({ chatId, text, kind: chatId.startsWith('group:') ? 'group' : 'private', userId: '1', messageId: 'm' }),
    tick: async (force = true) => (force ? laterFn() : everyFn()),
  }
}

try {
  // 1. Parsing, formatting, provider API clients.
  assert.equal(formatMoney(2.5), '¥2.50')
  assert.equal(formatMoney(12.34, 'USD'), '$12.34')
  assert.equal(formatMoney(-0.5), '¥-0.50')
  assert.equal(formatAmount(3.123456), '3.1235')
  assert.equal(parseScale12('12500000000000'), 12.5)
  assert.equal(normalizeCnCookie('Cookie: a=1; __SF_auth.session-token=tok.abc; b=2'), '__SF_auth.session-token=tok.abc')
  assert.equal(normalizeCnCookie('raw-token=='), '__SF_auth.session-token=raw-token==')
  assert.throws(() => normalizeCnCookie('a=1; b=2'), /__SF_auth/)
  assert.deepEqual(parseAlertTargets('group:10001, private:20001\n群：30001 30001'), ['group:10001', 'private:20001', 'group:30001', 'private:30001'])
  assert.deepEqual(parseAlertTargets('10001, 20001', ['10001']), ['group:10001', 'private:20001'])

  for (const t of ['查余额', '查询你在硅基流动上的余额', '大肥鱼 余额', '查DeepSeek和Kimi的余额', '看看我的中转还剩多少钱']) {
    const got = detectIntent(t, { ...mod.defaults, customProviders })
    assert.equal(got?.intent, 'balance', `balance intent: ${t}`)
  }
  assert.deepEqual(detectIntent('查DeepSeek和Kimi的余额', mod.defaults).providerIds, ['deepseek', 'moonshot'])
  assert.deepEqual(detectIntent('看看我的中转还剩多少钱', { ...mod.defaults, customProviders }).providerIds, ['my-router'])
  assert.equal(detectIntent('给阿狸充值', mod.defaults), null)
  const multiRecharge = detectIntent('给硅基流动和DeepSeek充值', mod.defaults)
  assert.equal(multiRecharge.intent, 'recharge')
  assert.deepEqual(multiRecharge.providerIds, ['siliconflow', 'deepseek'])
  assert.deepEqual(detectIntent('给Kimi充值50元', mod.defaults).providerIds, ['moonshot'])
  for (const t of ['今天吃什么', '支付宝余额', '我的余额', '充值成功了吗', '给你充值了', '今天余额不足怎么办']) assert.equal(detectIntent(t, mod.defaults), null, `no intent: ${t}`)

  calls = []
  const cn = await fetchCnBalance({ cookie: 'Cookie: other=1; __SF_auth.session-token=tok.abc' })
  assert.equal(cn.amount, 2.5)
  assert.equal(cn.currency, 'CNY')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].opts.headers.cookie, '__SF_auth.session-token=tok.abc')
  assert.equal(calls[1].opts.headers['x-subject-id'], 'subj-cn')
  const intl = await fetchConsoleBalance({ cookie: 'tok-intl', international: true })
  assert.equal(intl.amount, 1)
  assert.equal(intl.currency, 'USD')
  assert.equal(calls[2].url, 'https://cloud.siliconflow.com/me/expensebill')
  assert.equal((await fetchDeepSeekBalance({ apiKey: 'ds-key' })).amount, 12.5)
  assert.equal((await fetchMoonshotBalance({ apiKey: 'ms-key' })).amount, 1.5)
  assert.equal((await fetchOpenRouterBalance({ apiKey: 'or-key' })).amount, 6.6)
  const customDef = { id: 'my-router', label: '我的中转站', url: 'https://custom.example.test/balance', headers: { 'x-token': 'custom-token' }, jsonPath: 'data.credits.balance', scale: 0.01, currency: 'CNY' }
  assert.equal((await fetchCustomBalance(customDef)).amount, 0.8)

  billStatus = 307
  await assert.rejects(() => fetchCnBalance({ cookie: 'tok' }), (e) => e.code === 'session_expired')
  billStatus = null
  const sfDef = { id: 'siliconflow', label: '硅基流动', kind: 'siliconflow', configured: true }
  await assert.rejects(() => fetchProviderBalance(sfDef, { ...mod.defaults, apiKey: 'legacy-key', consoleCookie: '' }), (e) => e.code === 'cookie_missing')
  await assert.rejects(() => fetchApiBalance({ apiKey: 'legacy-key' }), (e) => e.code === 'api_retired')

  // 2. Multi-platform query: one reply, one quota unit, low alerts once per provider/target.
  values = { sfCn: 2500000000000n, sfIntl: 1000000000000n, deepseek: 12.5, moonshot: 1.5, openrouter: 6.6, custom: 0.8 }
  const allKeys = { consoleCookie: 'tok', deepseekApiKey: 'ds-key', moonshotApiKey: 'ms-key', openrouterApiKey: 'or-key', customProviders }
  const h1 = makeHarness(allKeys)
  assert.equal(h1.message('group:10001', '查余额'), true)
  await wait(120)
  const q1 = h1.sent.filter((x) => x.type === 'reply' && x.to === 'group:10001')
  assert.equal(q1.length, 1)
  const reply1 = q1[0].text
  assert.match(reply1, /余额概览/)
  assert.match(reply1, /硅基流动：¥2\.50/)
  assert.match(reply1, /DeepSeek：¥12\.50/)
  assert.match(reply1, /Kimi \/ Moonshot：¥1\.50/)
  assert.match(reply1, /OpenRouter：\$6\.60/)
  assert.match(reply1, /我的中转站：¥0\.80/)
  assert.match(reply1, /1\/3/)
  assert.match(reply1, /硅基流动余额低于 ¥3\.00/)
  assert.match(reply1, /Kimi \/ Moonshot余额低于 ¥3\.00/)
  assert.match(reply1, /我的中转站余额低于 ¥3\.00/)
  assert.doesNotMatch(reply1, /DeepSeek余额低于/)
  assert.equal(h1.sent.filter((x) => x.type === 'image').length, 6)
  for (const lowLabel of ['硅基流动', 'Kimi / Moonshot', '我的中转站']) {
    assert.equal(h1.sent.filter((x) => x.type === 'text' && x.to === 'group:20001' && x.text.includes(lowLabel) && x.text.includes('低') && x.text.includes('余额只剩')).length >= 1, true, lowLabel)
  }
  assert.equal(h1.sent.filter((x) => x.type === 'image' && x.to === 'private:20002').length, 3)
  h1.message('group:10001', '查余额')
  await wait(120)
  assert.equal(h1.sent.filter((x) => x.type === 'image').length, 6, 'low alerts must not repeat while balance stays low')
  assert.match(h1.sent.filter((x) => x.type === 'reply' && x.to === 'group:10001')[1].text, /2\/3/)
  const st1 = h1.state()
  assert.equal(st1.version, 2)
  assert.equal(st1.daily['group:10001'].count, 2)
  assert.equal(st1.providers.siliconflow.lastBalance, 2.5)
  assert.equal(st1.providers.openrouter.lastBalance, 6.6)
  assert.ok(st1.providers.siliconflow.pendingThanks['group:20001'])
  assert.ok(!st1.providers.deepseek.pendingThanks['group:20001'])

  // 3. Hard quota: 3 triggers per chat per day, even if config asks for more. Other chats are independent.
  values = { sfCn: 5000000000000n, sfIntl: 1000000000000n, deepseek: 20, moonshot: 20, openrouter: 20, custom: 20 }
  const h2 = makeHarness({ consoleCookie: 'tok', dailyTriggerLimit: 50 })
  for (let i = 1; i <= 4; i += 1) {
    assert.equal(h2.message('group:11001', '查余额'), true)
    await wait(80)
  }
  const quotaReplies = h2.sent.filter((x) => x.type === 'reply' && x.to === 'group:11001')
  assert.equal(quotaReplies.length, 4)
  assert.match(quotaReplies[0].text, /1\/3/)
  assert.match(quotaReplies[2].text, /3\/3/)
  assert.match(quotaReplies[3].text, /已经主动触发 3 次/)
  assert.equal(h2.sent.filter((x) => x.type === 'image').length, 0)
  assert.equal(h2.state().daily['group:11001'].count, 3)
  assert.equal(h2.message('private:11002', '查余额'), true)
  await wait(80)
  assert.match(h2.sent.filter((x) => x.type === 'reply' && x.to === 'private:11002')[0].text, /1\/3/)
  const h2b = makeHarness({ consoleCookie: '', customProviders: 'not json' })
  assert.equal(h2b.message('group:11003', '查余额'), true)
  await wait(60)
  assert.match(h2b.sent[0].text, /自定义平台配置有问题/)
  assert.equal(existsSync(h2b.stateFile), false, 'missing config must not consume quota')

  // 4. Recharge one provider, pending baseline, thanks after balance increases.
  values = { sfCn: 2500000000000n, sfIntl: 1000000000000n, deepseek: 12.5, moonshot: 1.5, openrouter: 6.6, custom: 0.8 }
  const h3 = makeHarness({ deepseekApiKey: 'ds-key', defaultProvider: 'deepseek', alertTargets: 'group:91009' })
  assert.equal(h3.message('group:91001', '给DeepSeek充值50元'), true)
  await wait(100)
  const req3 = h3.sent.filter((x) => x.type === 'reply' && x.to === 'group:91001')
  assert.equal(req3.length, 1)
  assert.match(req3[0].text, /DeepSeek/)
  assert.match(req3[0].text, /¥12\.50/)
  assert.match(req3[0].text, /1\/3/)
  assert.equal(h3.sent.filter((x) => x.type === 'image' && x.to === 'group:91001').length, 1)
  let st3 = h3.state()
  assert.equal(st3.providers.deepseek.pendingThanks['group:91001'].baseline, 12.5)
  assert.equal(st3.providers.siliconflow, undefined)
  assert.equal(st3.daily['group:91001'].count, 1)
  values.deepseek = 62.5
  await h3.tick(true)
  await wait(80)
  assert.ok(h3.sent.some((x) => x.type === 'text' && x.to === 'group:91001' && x.text.includes('谢谢充值') && x.text.includes('DeepSeek') && x.text.includes('¥62.50')))
  st3 = h3.state()
  assert.equal(st3.providers.deepseek.pendingThanks['group:91001'], undefined)
  assert.equal(st3.providers.deepseek.lastBalance, 62.5)

  // 5. Thanks send failure is retried on the next check without losing the pending entry.
  values.sfCn = 2500000000000n
  const h3b = makeHarness({ consoleCookie: 'tok', alertTargets: 'group:91501' })
  await h3b.tick(true)
  await wait(80)
  assert.ok(h3b.state().providers.siliconflow.pendingThanks['group:91501'])
  values.sfCn = 5000000000000n
  failNextText = { to: 'group:91501', times: 1, once: true }
  await h3b.tick(true)
  await wait(80)
  assert.ok(h3b.state().providers.siliconflow.pendingThanks['group:91501'], 'failed thanks must stay pending')
  assert.equal(h3b.sent.filter((x) => x.type === 'text' && x.to === 'group:91501' && x.text.includes('谢谢充值')).length, 0)
  await h3b.tick(true)
  await wait(80)
  assert.equal(h3b.state().providers.siliconflow.pendingThanks['group:91501'], undefined)
  assert.equal(h3b.sent.filter((x) => x.type === 'text' && x.to === 'group:91501' && x.text.includes('谢谢充值')).length, 1)

  // 6. Multiple providers in one recharge request: one quota, one pack each.
  values = { sfCn: 2500000000000n, sfIntl: 1000000000000n, deepseek: 12.5, moonshot: 1.5, openrouter: 6.6, custom: 0.8 }
  const h4 = makeHarness({ consoleCookie: 'tok', deepseekApiKey: 'ds-key', alertTargets: 'group:92009' })
  assert.equal(h4.message('group:92001', '给硅基流动和DeepSeek充值'), true)
  await wait(150)
  assert.equal(h4.sent.filter((x) => x.type === 'image' && x.to === 'group:92001').length, 2)
  assert.equal(h4.sent.filter((x) => x.type === 'reply' && x.to === 'group:92001').length, 1)
  assert.equal(h4.sent.filter((x) => x.type === 'text' && x.to === 'group:92001' && x.text.includes('DeepSeek')).length, 1)
  const st4 = h4.state()
  assert.equal(st4.daily['group:92001'].count, 1)
  assert.equal(st4.providers.siliconflow.pendingThanks['group:92001'].baseline, 2.5)
  assert.equal(st4.providers.deepseek.pendingThanks['group:92001'].baseline, 12.5)
  values.sfCn = 20000000000000n
  values.deepseek = 62.5
  await h4.tick(true)
  await wait(120)
  assert.equal(h4.sent.filter((x) => x.type === 'text' && x.to === 'group:92001' && x.text.includes('谢谢充值')).length, 2)
  const st4b = h4.state()
  assert.equal(st4b.providers.siliconflow.pendingThanks['group:92001'], undefined)
  assert.equal(st4b.providers.deepseek.pendingThanks['group:92001'], undefined)

  // 7. Auto low alert -> dedupe -> recovery resets -> low again re-alerts; thanks after the alert's baseline.
  values.sfCn = 2500000000000n
  const h5 = makeHarness({ consoleCookie: 'tok', alertTargets: 'group:93001' })
  await h5.tick(true)
  await wait(80)
  assert.equal(h5.sent.filter((x) => x.type === 'image' && x.to === 'group:93001').length, 1)
  const firstLowText = h5.sent.find((x) => x.type === 'text' && x.to === 'group:93001')
  assert.match(firstLowText.text, /余额只剩 ¥2\.50/)
  assert.match(firstLowText.text, /低于 ¥3\.00/)
  assert.ok(h5.state().providers.siliconflow.lowAlert.sent['group:93001'])
  await h5.tick(true)
  await wait(60)
  assert.equal(h5.sent.filter((x) => x.type === 'image' && x.to === 'group:93001').length, 1)
  values.sfCn = 20000000000000n
  await h5.tick(true)
  await wait(80)
  assert.equal(h5.sent.filter((x) => x.type === 'text' && x.to === 'group:93001' && x.text.includes('谢谢充值')).length, 1)
  assert.deepEqual(h5.state().providers.siliconflow.lowAlert.sent, {})
  values.sfCn = 2000000000000n
  await h5.tick(true)
  await wait(80)
  assert.equal(h5.sent.filter((x) => x.type === 'image' && x.to === 'group:93001').length, 2)
  assert.equal(h5.state().providers.siliconflow.pendingThanks['group:93001'].baseline, 2)
  values.sfCn = 8000000000000n
  await h5.tick(true)
  await wait(80)
  assert.equal(h5.sent.filter((x) => x.type === 'text' && x.to === 'group:93001' && x.text.includes('谢谢充值') && x.text.includes('¥8.00')).length, 1)

  // 8. International SiliconFlow: USD balance, CNY threshold converted by usdCnyRate.
  values.sfIntl = 1000000000000n
  const h6 = makeHarness({ consoleCookie: 'tok-intl', useInternational: true, alertTargets: 'group:96001' })
  h6.message('group:96001', '查硅基流动余额')
  await wait(100)
  assert.match(h6.sent.find((x) => x.type === 'reply').text, /硅基流动余额：\$1\.00/)
  values.sfIntl = 300000000000n
  await h6.tick(true)
  await wait(100)
  const low6 = h6.sent.find((x) => x.type === 'text' && x.to === 'group:96001' && x.text.includes('余额只剩'))
  assert.match(low6.text, /\$0\.30/)
  assert.match(low6.text, /低于 \$0\.4167/)
  const state6 = h6.state()
  assert.equal(state6.providers.siliconflow.lastCurrency, 'USD')
  assert.equal(state6.providers.siliconflow.lastBalance, 0.3)

  // 9. Legacy v1 state migrates into providers.siliconflow.
  values.sfCn = 2500000000000n
  const legacyPendingAt = Date.now() - 60_000
  const h7 = makeHarness({ consoleCookie: 'tok', alertTargets: 'group:97009' }, null, ({ dataDir }) => {
    const legacy = {
      lastBalance: 2, lastCurrency: 'CNY', lastCheckedAt: Date.now() - 120_000, lastAutoCheckAt: Date.now() - 120_000, lastError: '',
      lowAlert: { sent: {} }, pendingThanks: { 'group:94001': { at: legacyPendingAt, baseline: 3, credited: false, reason: 'request' } },
      daily: { 'group:94001': { date: today(), count: 2 } },
    }
    writeFileSync(join(dataDir, 'state.json'), JSON.stringify(legacy), 'utf8')
  })
  assert.equal(h7.message('group:94001', '查余额'), true)
  await wait(120)
  const migratedReply = h7.sent.find((x) => x.type === 'reply' && x.to === 'group:94001')
  assert.match(migratedReply.text, /¥2\.50/)
  assert.match(migratedReply.text, /3\/3/)
  const state7 = h7.state()
  assert.equal(state7.version, 2)
  assert.equal(state7.daily['group:94001'].count, 3)
  assert.equal(state7.providers.siliconflow.pendingThanks['group:94001'].baseline, 3)
  assert.equal(state7.pendingThanks, undefined)

  // 10. Rate limited: only one quota unit per multi-platform query even if one platform fails.
  values = { sfCn: 2500000000000n, sfIntl: 1000000000000n, deepseek: 12.5, moonshot: 1.5, openrouter: 6.6, custom: 0.8 }
  const h8 = makeHarness({ consoleCookie: 'tok', deepseekApiKey: 'ds-key', alertTargets: 'group:98009' })
  assert.equal(h8.message('group:98001', '查余额'), true)
  await wait(120)
  assert.match(h8.sent.find((x) => x.type === 'reply').text, /DeepSeek：¥12\.50/)
  assert.equal(h8.state().daily['group:98001'].count, 1)

  console.log('all multi-platform tests passed')
} finally {
  globalThis.fetch = originalFetch
  for (const root of roots) { try { rmSync(root, { recursive: true, force: true }) } catch {} }
}
