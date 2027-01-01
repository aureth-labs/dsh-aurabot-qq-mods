// Multi-platform balance providers, intent parsing, and shared state for the
// Aurabot siliconflow-balance module. No Aurabot/runtime imports here so the
// parsing and fetch functions can be unit-tested directly.

export const ID = 'siliconflow-balance'
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const URL_BILL = 'https://cloud.siliconflow.cn/me/expensebill'
export const URL_WALLET = 'https://cloud.siliconflow.cn/walletd-server/api/v1/subject/profile/peek'
export const URL_BILL_INTL = 'https://cloud.siliconflow.com/me/expensebill'
export const URL_WALLET_INTL = 'https://cloud.siliconflow.com/walletd-server/api/v1/subject/profile/peek'
export const URL_API_CN = 'https://api.siliconflow.cn/v1'
export const URL_API_INTL = 'https://api.siliconflow.com/v1'
export const URL_DEEPSEEK_BALANCE = 'https://api.deepseek.com/user/balance'
export const URL_MOONSHOT_BALANCE = 'https://api.moonshot.cn/v1/users/me/balance'
export const URL_OPENROUTER_CREDITS = 'https://api.openrouter.ai/api/v1/credits'.replace('api.openrouter.ai', 'openrouter.ai')
export const DEFAULT_RECHARGE_AMOUNT = 10

export const DEFAULT_LOW_MESSAGE = '我的{provider}余额只剩 {balance} 了，低于 {threshold_money}，快不够用啦。能帮我充一点吗？扫下面的收款码就行，充好了我会道谢的。'
export const DEFAULT_REQUEST_MESSAGE = '好呀，给{provider}充值的话扫下面这张收款码就行，充好了我会道谢的。{balance_note}'
export const DEFAULT_THANKS_MESSAGE = '谢谢充值！{provider}余额已经到 {balance} 啦。'

export const BASE_DEFAULT_SETTINGS = {
  defaultProvider: 'siliconflow',
  useInternational: false,
  consoleCookie: '',
  apiKey: '',
  subjectId: '',
  deepseekApiKey: '',
  moonshotApiKey: '',
  openrouterApiKey: '',
  customProviders: '',
  paymentQr: '',
  alertTargets: '',
  threshold: 3,
  usdCnyRate: 7.2,
  intervalMin: 5,
  dailyTriggerLimit: 3,
  lowMessage: DEFAULT_LOW_MESSAGE,
  requestMessage: DEFAULT_REQUEST_MESSAGE,
  thanksMessage: DEFAULT_THANKS_MESSAGE,
}

export const DEFAULT_SETTINGS = {
  ...BASE_DEFAULT_SETTINGS,
  useDynamicQr: true,
  rechargeAmount: DEFAULT_RECHARGE_AMOUNT,
}

const BUILTIN_PROVIDERS = [
  { id: 'siliconflow', label: '硅基流动', aliases: ['硅基流动', '硅基', 'siliconflow', 'silicon flow', '大肥鱼'], kind: 'siliconflow' },
  { id: 'deepseek', label: 'DeepSeek', aliases: ['deepseek', '深度求索', 'ds'], kind: 'deepseek' },
  { id: 'moonshot', label: 'Kimi（Moonshot）', aliases: ['moonshot', 'kimi', '月之暗面'], kind: 'moonshot' },
  { id: 'openrouter', label: 'OpenRouter', aliases: ['openrouter', 'open-router'], kind: 'openrouter' },
]
const BUILTIN_IDS = new Set(BUILTIN_PROVIDERS.map((x) => x.id))

export function buildSettingsSchema({ dynamicQr = false } = {}) {
  const schema = [
    { key: 'defaultProvider', label: '默认充值与未指定平台时优先使用的平台', type: 'select', options: [
      { value: 'siliconflow', label: '硅基流动' },
      { value: 'deepseek', label: 'DeepSeek' },
      { value: 'moonshot', label: 'Kimi（Moonshot）' },
      { value: 'openrouter', label: 'OpenRouter' },
    ], hint: '说“查余额”会查询所有已配置平台；说“给你充值”会按这里的默认平台发收款码。' },
    { key: 'useInternational', label: '硅基流动使用国际站（siliconflow.com）', type: 'switch', hint: '关着是 cloud.siliconflow.cn（余额 CNY）；打开是 cloud.siliconflow.com（余额 USD）。两站都要填对应账号的控制台 Cookie' },
    { key: 'consoleCookie', label: '硅基流动控制台 Cookie', type: 'password', hint: '登录 cloud.siliconflow.cn 或 cloud.siliconflow.com 后，从 /me/expensebill 请求复制整段 Cookie 头（至少包含 __SF_auth.session-token）；切换站点后要换成该站的 Cookie' },
    { key: 'apiKey', label: '硅基流动 API Key（旧余额接口已下线，仅保留兼容）', type: 'password', hint: '/v1/user/info 已于 2026-08-14 下线并返回 410，余额查询改用控制台 Cookie；此项不再用于查询' },
    { key: 'subjectId', label: '硅基流动账号标识 subjectId（可选）', type: 'text', hint: '留空会自动从 /me/expensebill 的 x-subject-id 响应头读取；取不到时再手填（每个账号不同，切站也要换）' },
    { key: 'deepseekApiKey', label: 'DeepSeek API Key', type: 'password', hint: '用于 api.deepseek.com/user/balance 查询 DeepSeek 余额；留空则不查询该平台' },
    { key: 'moonshotApiKey', label: 'Kimi / Moonshot API Key', type: 'password', hint: '用于 api.moonshot.cn/v1/users/me/balance 查询 Kimi 可用余额；留空则不查询该平台' },
    { key: 'openrouterApiKey', label: 'OpenRouter API Key', type: 'password', hint: '用于 openrouter.ai/api/v1/credits，按 total_credits - total_usage 计算剩余额度；留空则不查询该平台' },
    { key: 'customProviders', label: '自定义平台（JSON 数组）', type: 'textarea', hint: '例如 [{"id":"my-api","name":"我的中转站","aliases":["我的中转"],"url":"https://example.com/balance","apiKey":"sk-...","currency":"CNY","jsonPath":"data.balance"}]；支持 headers、scale、jsonPath，留空则不启用' },
  ]
  if (dynamicQr) {
    schema.push(
      { key: 'useDynamicQr', label: '优先使用硅基流动官方动态收款码', type: 'switch', hint: '打开后向硅基流动充值且使用国内站 Cookie 时，先生成一张官方支付宝充值码（金额见下一项）；生成失败会退回下面的静态收款码图片，不会中断' },
      { key: 'rechargeAmount', label: '官方动态收款码金额（元）', type: 'number', hint: '默认 10 元，范围 1–100000；被要求充值且对方说了“充值20元”时，按对方说的金额生成' },
    )
  }
  schema.push(
    { key: 'paymentQr', label: '收款码图片', type: 'text', hint: '本地图片绝对路径、图片所在文件夹、或 http(s) 链接；留空时会自动找模块数据目录里的 payment-qr.png / .jpg / .jpeg / .webp / .gif。多平台共用一个收款码；硅基流动国内站动态码生成失败时也用它兜底' },
    { key: 'alertTargets', label: '自动预警发送对象', type: 'textarea', hint: '一行一个或用逗号隔开：group:群号 或 private:QQ号，也可以写 群:群号 / 私聊:QQ号；在 Aurabot 白名单里的群可以直接写群号。留空默认发给主人私聊；任意已配置平台余额低于阈值时，每个对象每个平台每轮只发一次' },
    { key: 'threshold', label: '低余额阈值（人民币元）', type: 'number', hint: '默认 3；人民币平台直接按 3 比较，USD 平台按下面的汇率折算成美元阈值后比较' },
    { key: 'usdCnyRate', label: 'USD→CNY 汇率（用于低余额比较）', type: 'number', hint: '默认 7.2；USD 余额低于 threshold ÷ 汇率 时触发预警，仅影响阈值判断和展示，不参与余额换算' },
    { key: 'intervalMin', label: '自动检查间隔（分钟）', type: 'number', hint: '默认 5 分钟，最小 1；每个已配置平台分别按自己的上次检查时间判断' },
    { key: 'dailyTriggerLimit', label: '每个聊天每天主动触发上限（最多 3 次）', type: 'number', hint: '固定上限 3 次；查余额和“给你充值”都算一次，自动预警和道谢不占次数；多平台一次查询也只算一次' },
    { key: 'lowMessage', label: '低余额请求文案', type: 'textarea', hint: '可用占位符：{provider} {balance} {threshold}（人民币阈值数字） {threshold_money}（按该平台货币格式化的阈值） {threshold}' },
    { key: 'requestMessage', label: '被要求充值时的文案', type: 'textarea', hint: '可用占位符：{provider} {balance} {balance_note} {threshold} {threshold_money}' },
    { key: 'thanksMessage', label: '充值到账道谢文案', type: 'textarea', hint: '可用占位符：{provider} {balance} {threshold} {threshold_money}' },
  )
  return schema
}

export class BalanceError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'BalanceError'
    this.code = code
  }
}

export function formatAmount(amount) {
  const n = Number(amount)
  if (!Number.isFinite(n)) return '--'
  const abs = Math.abs(n)
  if (abs < 0.00005) return '0.00'
  let s = abs.toFixed(4).replace(/0+$/, '')
  if (s.endsWith('.')) s += '00'
  else if (/\.\d$/.test(s)) s += '0'
  return (n < 0 ? '-' : '') + s
}

export function formatMoney(amount, currency = 'CNY') {
  const code = String(currency || 'CNY').toUpperCase()
  const symbol = { CNY: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥' }[code]
  return (symbol || `${code} `) + formatAmount(amount)
}

// The wallet endpoint returns integer strings in 10^-12 CNY.
export function parseScale12(raw) {
  let s
  if (typeof raw === 'string') s = raw.trim()
  else if (typeof raw === 'number' && Number.isInteger(raw)) s = String(raw)
  else throw new BalanceError('bad_amount', '余额字段不是 10^-12 元整数')
  if (!/^-?\d+$/.test(s)) throw new BalanceError('bad_amount', '余额字段不是 10^-12 元整数')
  const bi = BigInt(s)
  const neg = bi < 0n
  const abs = neg ? -bi : bi
  const whole = abs / 1_000_000_000_000n
  const frac = (abs % 1_000_000_000_000n).toString().padStart(12, '0').replace(/0+$/, '')
  const value = Number(`${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`)
  if (!Number.isFinite(value)) throw new BalanceError('bad_amount', '余额数值超出可读范围')
  return value
}

export function normalizeCnCookie(raw) {
  let s = String(raw ?? '').trim()
  if (!s) throw new BalanceError('cookie_missing', '未配置国内站控制台 Cookie')
  s = s.replace(/^cookie\s*:\s*/i, '').replace(/[\r\n]+/g, '; ')
  const parts = []
  for (const seg of s.split(';')) {
    const at = seg.indexOf('=')
    if (at < 0) continue
    const name = seg.slice(0, at).trim()
    const value = seg.slice(at + 1).trim()
    if (/^__SF_auth\.session-token(?:\.\d+)?$/i.test(name) && value) parts.push(`${name}=${value}`)
  }
  if (parts.length) return parts.join('; ')
  if (!s.includes(';')) return `__SF_auth.session-token=${s}`
  throw new BalanceError('invalid_cookie', 'Cookie 里没找到 __SF_auth.session-token')
}

function validateSubjectId(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new BalanceError('bad_subject', 'subjectId 格式不对')
  return s
}

export function parseAlertTargets(raw, groupIds = []) {
  const out = []
  const seen = new Set()
  const groups = new Set((Array.isArray(groupIds) ? groupIds : [groupIds]).map((v) => String(v ?? '').trim()).filter(Boolean))
  for (const token of String(raw ?? '').split(/[\s,，;；]+/)) {
    const t = token.trim()
    if (!t) continue
    let m = t.match(/^(?:group|群|群聊)\s*[:：]\s*(\d{5,12})$/i)
    let target = m ? `group:${m[1]}` : ''
    if (!target) {
      m = t.match(/^(?:private|私聊|人|好友)\s*[:：]\s*(\d{5,12})$/i)
      target = m ? `private:${m[1]}` : ''
    }
    if (!target && /^\d{5,12}$/.test(t)) target = groups.has(t) ? `group:${t}` : `private:${t}`
    if (target && !seen.has(target)) {
      seen.add(target)
      out.push(target)
    }
  }
  return out
}

function cleanIntentText(text) {
  return String(text ?? '')
    .replace(/\[CQ:at,[^\]]*\]/g, ' ')
    .replace(/@[^\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。.!！?？~～]+$/g, '')
    .trim()
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function aliasRegex(alias, flags = 'i') {
  const esc = escapeRegex(alias)
  if (/^[\x00-\x7f]+$/.test(alias)) return new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, flags)
  return new RegExp(esc, flags)
}

function aliasPattern(aliases) {
  const sorted = [...new Set(aliases.map((x) => String(x ?? '').trim()).filter(Boolean))].sort((a, b) => b.length - a.length)
  return sorted.map(escapeRegex).join('|')
}

function getPath(value, path) {
  if (!path) return undefined
  return String(path).split('.').reduce((acc, key) => (acc != null && typeof acc === 'object' ? acc[key] : undefined), value)
}

export function parseCustomProviders(raw) {
  const defs = []
  const errors = []
  if (raw === undefined || raw === null || String(raw).trim() === '') return { providers: defs, errors }
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch (error) {
      errors.push(`自定义平台 JSON 解析失败：${error?.message || error}`)
      return { providers: defs, errors }
    }
  }
  const list = Array.isArray(value) ? value : (value && Array.isArray(value.providers) ? value.providers : null)
  if (!list) {
    errors.push('customProviders 必须是 JSON 数组，例如 [{"id":"my-api","name":"我的中转站","url":"https://...","apiKey":"sk-..."}]')
    return { providers: defs, errors }
  }
  const seen = new Set()
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    const where = `自定义平台第 ${i + 1} 项`
    if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push(`${where}不是对象`); continue }
    const id = String(item.id ?? '').trim().toLowerCase()
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(id)) { errors.push(`${where}的 id 要小写字母开头，只含小写字母、数字和 -，2~40 个字`); continue }
    if (BUILTIN_IDS.has(id)) { errors.push(`${where}的 id「${id}」和内置平台重名`); continue }
    if (seen.has(id)) { errors.push(`${where}的 id「${id}」重复`); continue }
    seen.add(id)
    const url = String(item.url ?? '').trim()
    let urlOk = false
    try { const u = new URL(url); urlOk = u.protocol === 'http:' || u.protocol === 'https:' } catch {}
    if (!urlOk) { errors.push(`${where}（${id}）的 url 必须是 http(s) 地址`); continue }
    const label = String(item.name ?? item.label ?? id).trim() || id
    const aliases = []
    for (const a of [...(Array.isArray(item.aliases) ? item.aliases : []), id, label]) {
      const t = String(a ?? '').trim()
      if (t && !aliases.includes(t)) aliases.push(t)
    }
    let scale = 1
    if (item.scale !== undefined) {
      scale = Number(item.scale)
      if (!Number.isFinite(scale) || scale === 0) { errors.push(`${where}（${id}）的 scale 必须是非零数字`); scale = 1 }
    }
    const headers = {}
    if (item.headers && typeof item.headers === 'object' && !Array.isArray(item.headers)) {
      for (const [k, v] of Object.entries(item.headers)) if (k) headers[String(k)] = String(v ?? '')
    }
    const enabled = item.enabled !== false
    const def = {
      id, label, aliases, kind: 'custom', url, apiKey: String(item.apiKey ?? '').trim(),
      headers, jsonPath: String(item.jsonPath ?? '').trim(), scale,
      currency: String(item.currency ?? 'CNY').trim().toUpperCase() || 'CNY',
      enabled, configured: enabled,
      hint: enabled ? `自定义平台「${label}」没有配置好` : `自定义平台「${label}」已停用`,
    }
    defs.push(def)
  }
  return { providers: defs, errors }
}

export function buildProviderDefs(config = {}) {
  const cfg = { ...BASE_DEFAULT_SETTINGS, ...(config || {}) }
  const custom = parseCustomProviders(cfg.customProviders)
  const sfIntl = cfg.useInternational === true
  const sfCookie = String(cfg.consoleCookie ?? '').trim()
  const sfConfigured = Boolean(sfCookie)
  const sfHint = sfIntl
    ? '还没配置硅基流动国际站（cloud.siliconflow.com）的控制台 Cookie，去 Aurabot 面板的「多平台余额助手」里填一下。'
    : '还没配置硅基流动国内站的控制台 Cookie，请主人去 Aurabot 面板的「多平台余额助手」里填一下。'
  const builtins = BUILTIN_PROVIDERS.map((p) => {
    if (p.id === 'siliconflow') return { ...p, currency: sfIntl ? 'USD' : 'CNY', configured: sfConfigured, enabled: true, hint: sfHint }
    const keyName = p.id === 'deepseek' ? 'deepseekApiKey' : p.id === 'moonshot' ? 'moonshotApiKey' : 'openrouterApiKey'
    const configured = Boolean(String(cfg[keyName] ?? '').trim())
    const label = p.id === 'deepseek' ? 'DeepSeek' : p.id === 'moonshot' ? 'Kimi / Moonshot' : 'OpenRouter'
    return {
      ...p, label, currency: p.id === 'openrouter' ? 'USD' : 'CNY', configured, enabled: true,
      hint: `还没配置 ${label} 的 API Key，请主人去 Aurabot 面板的「多平台余额助手」里填 ${keyName}。`,
    }
  })
  return { providers: [...builtins, ...custom.providers], errors: custom.errors }
}

export function providerDefs(config = {}) {
  return buildProviderDefs(config).providers
}

export function matchProvidersInText(text, defs) {
  const s = String(text ?? '')
  if (!s) return []
  const hits = []
  for (const def of defs) {
    let best = -1
    let bestLen = 0
    for (const alias of def.aliases || []) {
      const a = String(alias ?? '').trim()
      if (!a) continue
      if (/^[\x00-\x7f]+$/.test(a)) {
        const m = aliasRegex(a).exec(s)
        if (m && (best < 0 || m.index < best || (m.index === best && a.length > bestLen))) { best = m.index; bestLen = a.length }
      } else {
        const index = s.indexOf(a)
        if (index >= 0 && (best < 0 || index < best || (index === best && a.length > bestLen))) { best = index; bestLen = a.length }
      }
    }
    if (best >= 0) hits.push({ id: def.id, index: best, len: bestLen })
  }
  hits.sort((a, b) => a.index - b.index || b.len - a.len)
  const out = []
  for (const hit of hits) if (!out.includes(hit.id)) out.push(hit.id)
  return out
}

const PAYMENT_WORDS_RE = /(?:支付宝|微信|余额宝|花呗|银行卡|信用卡|话费|手机费|电费|水费|燃气费|q币|qq币)/i
const NEGATION_RE = /(?:不用|不需要|不要|不必|无需|不想|别|没让你|没叫你|不要再|不再)\s*(?:再|急着|着急)?\s*(?:给我|帮我|替你|给你|帮忙|帮|替|为|请)?\s*(?:充值|充钱|充点|充一下|充一点|充些|续费)/
const COMPLETED_RE = /(?:充值|充钱|续费|充点钱|充个值)(?:了|啦|咯|喽|完成|成功|到账|好了|过了)|(?:已经|刚刚|刚才|刚)\s*(?:给你|给我|帮你|替你|为)?\s*(?:充值|充了|充钱|续费|充过)/

export function detectIntent(text, config = {}) {
  const raw = String(text ?? '')
  if (!raw.trim() || raw.length > 160) return null
  let s = cleanIntentText(raw)
  if (!s || s.length > 100) return null
  let wakeDaFeiYu = false
  const wake = s.match(/^(?:aurabot|大肥鱼)\s*[,，:：]?\s*/i)
  if (wake) {
    if (/^大肥鱼/i.test(wake[0])) wakeDaFeiYu = true
    s = s.slice(wake[0].length).trim()
  }
  if (!s) return null
  const cfg = { ...BASE_DEFAULT_SETTINGS, ...(config || {}) }
  const defs = providerDefs(cfg)
  const explicit = matchProvidersInText(s, defs)
  if (!explicit.length && PAYMENT_WORDS_RE.test(s)) return null
  if (NEGATION_RE.test(s) || COMPLETED_RE.test(s)) return null

  const providerAlt = aliasPattern(defs.flatMap((d) => d.aliases || []))
  const target = `(?:你|您|机器人|大肥鱼${providerAlt ? '|' + providerAlt : ''})`
  const providerPart = providerAlt ? `(?:${providerAlt})` : '(?!)'

  const rechargeWords = '(?:充值|续费|续个费|充点(?:钱|值)?|充一下|充一点|充些|充钱|充个值|充)'
  const amount = '(?:(?:¥|￥|rmb|RMB)?\\s*\\d+(?:\\.\\d{1,2})?\\s*(?:元|块|块钱)?)?'
  const tail = '(?:吧|呗|吗|么|一下|呀|啊|呢|哈)?'
  const reqPrefix = `(?:(?:我|你|您|能不能|可不可以|能|可以|想|想要|要不要|我来|帮我|帮忙|请|麻烦|求|来|给|帮|替|为|要|我要|给我|给你|替他|替她)\\s*)*`
  const rechargeRe = new RegExp(`^${reqPrefix}(?:${target})?\\s*${rechargeWords}\\s*${amount}\\s*${tail}$`, 'i')
  const rechargeWordRe = /(?:充值|续费|续个费|充点(?:钱|值)?|充一下|充一点|充些|充钱|充个值|充)/
  const recharge = rechargeWords && (rechargeRe.test(s) || (explicit.length > 0 && rechargeWordRe.test(s))) && !/^(?:怎么|如何|怎样|咋)/.test(s)
  if (recharge) {
    const defaultId = BUILTIN_IDS.has(cfg.defaultProvider) || defs.some((d) => d.id === cfg.defaultProvider) ? cfg.defaultProvider : 'siliconflow'
    return { intent: 'recharge', providerIds: explicit.length ? explicit : (wakeDaFeiYu ? ['siliconflow'] : [defaultId]), explicitProviders: explicit.length > 0 }
  }

  const queryPrefix = '(?:帮我|帮忙|请问|请|麻烦|能不能|可以|想)?'
  const queryVerb = '(?:查(?:询|一下|看|下)?|看(?:一下|看|下)?|问(?:一下|下)?|报(?:一下|下)?|说说)'
  const balanceTail = '(?:是多少|还有多少|还剩多少|剩多少|多少|如何|怎么样|呢|呗|吧|吗|么|啊|呀)?'
  const balancePatterns = [
    new RegExp(`^${queryPrefix}\\s*${queryVerb}\\s*(?:${target}\\s*)?(?:在\\s*)?(?:${providerPart}\\s*(?:上|里)?\\s*)?(?:的\\s*)?(?:余额|额度|还有多少钱|还剩多少钱|剩多少钱|多少钱)(?:\\s*${balanceTail})?$`, 'i'),
    new RegExp(`^(?:${target}(?:\\s*在\\s*${providerPart}\\s*(?:上|里)?)?\\s*(?:的)?\\s*)(?:余额|额度)\\s*${balanceTail}$`, 'i'),
    new RegExp(`^${queryPrefix}\\s*(?:${target}\\s*)?(?:的)?\\s*(?:余额|额度)\\s*${balanceTail}$`, 'i'),
    new RegExp(`^余额\\s*${balanceTail}$`),
    new RegExp(`^(?:${target}\\s*)?(?:在\\s*${providerPart}\\s*(?:上|里)?\\s*)?(?:还)?(?:有|剩|剩下|剩余)\\s*(?:多少|几)\\s*(?:钱|块|元|额度|余额)(?:呢|啊|呀|吗)?$`, 'i'),
    new RegExp(`^(?:${target}\\s*)?(?:还)?有\\s*余额\\s*(?:吗|么|呢|多少)?$`, 'i'),
  ]
  const queryStartRe = /^(?:帮我|帮忙|请问|请|麻烦|能不能|可以|想)?\s*(?:查(?:询|一下|看|下)?|看(?:一下|看|下)?|问(?:一下|下)?|报(?:一下|下)?|说说)/
  const queryEndRe = /(?:余额|额度|还有多少钱|还剩多少钱|剩多少钱|多少钱)\s*(?:是多少|还有多少|还剩多少|剩多少|多少|如何|怎么样|呢|呗|吧|吗|么|啊|呀)?$/
  const balance = balancePatterns.some((re) => re.test(s)) || (explicit.length > 1 && queryStartRe.test(s) && queryEndRe.test(s) && !/(?:怎么|如何|怎样|咋|为什么|为何)/.test(s))
  if (balance) {
    const providerIds = explicit.length ? explicit : (wakeDaFeiYu ? ['siliconflow'] : [])
    return { intent: 'balance', providerIds, explicitProviders: explicit.length > 0 }
  }
  return null
}

// Backwards-compatible simple intent used by existing tests.
export function matchIntent(text) {
  const d = detectIntent(text, { ...BASE_DEFAULT_SETTINGS, defaultProvider: 'siliconflow' })
  return d ? d.intent : null
}

export function parseRechargeAmount(text) {
  const s = cleanIntentText(text)
  const m = s.match(/(?:充值|充点(?:钱|值)?|充一下|充一点|充些|充钱|续费|续个费|充)\s*(?:¥|￥)?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|块|块钱)?/)
  if (!m) return { found: false, amount: null, invalid: false }
  const n = Number(m[1])
  if (!Number.isFinite(n) || n < 1 || n > 100000) return { found: true, amount: null, invalid: true }
  return { found: true, amount: Math.round(n * 100) / 100, invalid: false }
}

export function normalizeRechargeAmount(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return DEFAULT_RECHARGE_AMOUNT
  return Math.min(100000, Math.max(1, Math.round(n * 100) / 100))
}

export function renderTemplate(tpl, vars) {
  const fallback = String(tpl ?? '')
  return fallback.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m))
}

export function friendlyProviderError(def, error) {
  const code = error?.code || ''
  const label = def?.label || '平台'
  if (code === 'not_configured') return def?.hint || `还没配置 ${label} 的查询凭据。`
  if (code === 'cookie_missing' || code === 'invalid_cookie') return '还没配置好国内站的控制台 Cookie，去 Aurabot 面板的「多平台余额助手」里填一下。'
  if (code === 'api_key_missing') return `还没配置 ${label} 的 API Key，去 Aurabot 面板的「多平台余额助手」里填一下。`
  if (code === 'session_expired') return '控制台登录已过期，请主人重新复制一份 Cookie。'
  if (code === 'rate_limited') return `${label} 查询太频繁了，过一会儿再试。`
  if (code === 'api_retired') return '国内站 API Key 查询余额的旧接口已经下线，请配置控制台 Cookie。'
  if (code === 'unauthorized') return `${label} API Key 无效或没有权限。`
  if (code === 'bad_subject') return '拿不到账号标识（x-subject-id），请在面板里填一下 subjectId。'
  if (code === 'network') return `请求 ${label} 失败（网络连接不上或超时）。`
  if (code === 'server_error') return `${label} 服务端报错了，过一会儿再试。`
  if (code === 'bad_response' || code === 'bad_amount') return `${label} 返回了无法识别的数据。`
  return `${label} 查询余额失败了，过一会儿再试。`
}

export function freshProviderState() {
  return { lastBalance: null, lastCurrency: 'CNY', lastCheckedAt: 0, lastAutoCheckAt: 0, lastError: '', lastLowAlertAt: 0, lowAlert: { sent: {} }, pendingThanks: {} }
}

export function freshState() {
  return { version: 2, daily: {}, providers: {} }
}

function normalizeProviderState(value) {
  const ps = freshProviderState()
  if (!value || typeof value !== 'object') return ps
  if (typeof value.lastBalance === 'number' && Number.isFinite(value.lastBalance)) ps.lastBalance = value.lastBalance
  if (typeof value.lastCurrency === 'string') ps.lastCurrency = value.lastCurrency
  for (const key of ['lastCheckedAt', 'lastAutoCheckAt', 'lastLowAlertAt']) {
    const n = Number(value[key])
    if (Number.isFinite(n)) ps[key] = n
  }
  if (typeof value.lastError === 'string') ps.lastError = value.lastError
  if (value.lowAlert && typeof value.lowAlert === 'object' && value.lowAlert.sent && typeof value.lowAlert.sent === 'object' && !Array.isArray(value.lowAlert.sent)) ps.lowAlert.sent = { ...value.lowAlert.sent }
  if (value.pendingThanks && typeof value.pendingThanks === 'object' && !Array.isArray(value.pendingThanks)) ps.pendingThanks = { ...value.pendingThanks }
  return ps
}

export function providerState(st, id) {
  if (!st.providers || typeof st.providers !== 'object' || Array.isArray(st.providers)) st.providers = {}
  if (!st.providers[id]) st.providers[id] = freshProviderState()
  return st.providers[id]
}

export function normalizeState(value) {
  const st = freshState()
  if (!value || typeof value !== 'object') return st
  if (value.daily && typeof value.daily === 'object' && !Array.isArray(value.daily)) st.daily = { ...value.daily }
  if (value.providers && typeof value.providers === 'object' && !Array.isArray(value.providers)) {
    for (const [id, ps] of Object.entries(value.providers)) st.providers[id] = normalizeProviderState(ps)
  }
  const legacyKeys = ['lastBalance', 'lastCurrency', 'lastCheckedAt', 'lastAutoCheckAt', 'lastError', 'lastLowAlertAt', 'lowAlert', 'pendingThanks']
  if (legacyKeys.some((k) => value[k] !== undefined)) {
    const legacy = normalizeProviderState(value)
    const cur = st.providers.siliconflow
    if (!cur) st.providers.siliconflow = legacy
    else {
      if (cur.lastBalance === null && legacy.lastBalance !== null) cur.lastBalance = legacy.lastBalance
      if (!cur.lastCheckedAt && legacy.lastCheckedAt) cur.lastCheckedAt = legacy.lastCheckedAt
      if (!cur.lastAutoCheckAt && legacy.lastAutoCheckAt) cur.lastAutoCheckAt = legacy.lastAutoCheckAt
      if (!cur.lastError && legacy.lastError) cur.lastError = legacy.lastError
      if (!cur.lastLowAlertAt && legacy.lastLowAlertAt) cur.lastLowAlertAt = legacy.lastLowAlertAt
      if (!Object.keys(cur.lowAlert.sent).length && Object.keys(legacy.lowAlert.sent).length) cur.lowAlert = legacy.lowAlert
      if (!Object.keys(cur.pendingThanks).length && Object.keys(legacy.pendingThanks).length) cur.pendingThanks = legacy.pendingThanks
    }
  }
  return st
}

export function joinUrl(base, path) {
  return `${String(base).replace(/\/+$/, '')}/${String(path).replace(/^\/+/, '')}`
}

export async function httpFetch(url, options, timeoutMs = 15_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (error) {
    if (error?.name === 'AbortError') throw new BalanceError('network', '请求超时')
    throw new BalanceError('network', String(error?.message || error))
  } finally {
    clearTimeout(timer)
  }
}

export async function readJson(res) {
  try {
    return await res.json()
  } catch {
    throw new BalanceError('bad_response', '响应不是 JSON')
  }
}

export function isRedirect(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

async function fetchApiJson(url, headers = {}, timeoutMs = 15_000) {
  const res = await httpFetch(url, {
    method: 'GET',
    redirect: 'manual',
    headers: { accept: 'application/json', 'user-agent': UA, ...headers },
  }, timeoutMs)
  if (isRedirect(res.status)) throw new BalanceError('unauthorized', `API 重定向 ${res.status}`)
  if (res.status === 401 || res.status === 403) throw new BalanceError('unauthorized', `API 返回 ${res.status}`)
  if (res.status === 429) throw new BalanceError('rate_limited', 'API 返回 429')
  if (res.status === 410) throw new BalanceError('api_retired', '接口已下线')
  if (res.status >= 500) throw new BalanceError('server_error', `API 返回 ${res.status}`)
  if (!res.ok) throw new BalanceError('server_error', `API 返回 ${res.status}`)
  return readJson(res)
}

function requireApiKey(apiKey, label = '平台') {
  const key = String(apiKey ?? '').trim()
  if (!key) throw new BalanceError('api_key_missing', `未配置 ${label} API Key`)
  return key
}

export async function fetchConsoleBalance({ cookie, subjectId = '', timeoutMs = 15_000, international = false } = {}) {
  const cookieHeader = normalizeCnCookie(cookie)
  const billUrl = international ? URL_BILL_INTL : URL_BILL
  const walletUrl = international ? URL_WALLET_INTL : URL_WALLET
  const common = {
    cookie: cookieHeader,
    'user-agent': UA,
    'accept-language': 'zh-CN,zh;q=0.9',
    referer: billUrl,
  }
  let sid = validateSubjectId(subjectId)

  const bill = await httpFetch(billUrl, { method: 'GET', redirect: 'manual', headers: { ...common, accept: 'text/html,application/xhtml+xml' } }, timeoutMs)
  if (isRedirect(bill.status)) throw new BalanceError('session_expired', `控制台页面重定向 ${bill.status}`)
  if (bill.status === 401 || bill.status === 403) throw new BalanceError('session_expired', `控制台页面返回 ${bill.status}`)
  if (bill.status === 429) throw new BalanceError('rate_limited', '控制台页面返回 429')
  if (!bill.ok) throw new BalanceError('server_error', `控制台页面返回 ${bill.status}`)
  if (!sid) sid = validateSubjectId(bill.headers.get('x-subject-id') || '')
  try { await bill.body?.cancel?.() } catch {}
  if (!sid) throw new BalanceError('bad_subject', '控制台页面没有返回 x-subject-id')

  const res = await httpFetch(walletUrl, {
    method: 'GET',
    redirect: 'manual',
    headers: { ...common, accept: 'application/json', 'x-subject-id': sid },
  }, timeoutMs)
  if (isRedirect(res.status)) throw new BalanceError('session_expired', `钱包接口重定向 ${res.status}`)
  if (res.status === 401 || res.status === 403) throw new BalanceError('session_expired', `钱包接口返回 ${res.status}`)
  if (res.status === 429) throw new BalanceError('rate_limited', '钱包接口返回 429')
  if (res.status >= 500) throw new BalanceError('server_error', `钱包接口返回 ${res.status}`)
  if (!res.ok) throw new BalanceError('server_error', `钱包接口返回 ${res.status}`)
  const body = await readJson(res)
  if (!body || typeof body !== 'object') throw new BalanceError('bad_response', '钱包响应为空')
  if (Number(body.code) !== 20000) throw new BalanceError('server_error', `钱包业务码 ${body.code}`)
  const info = body.data?.financialInfo
  if (!info || typeof info !== 'object') throw new BalanceError('bad_response', '钱包响应缺少 financialInfo')
  // Both consoles store wallet amounts as integer strings scaled by 1e12 in the account currency.
  return { amount: parseScale12(info.balance), currency: international ? 'USD' : 'CNY', raw: String(info.balance), source: international ? 'console-intl' : 'console' }
}

export async function fetchCnBalance(options = {}) {
  return fetchConsoleBalance({ ...options, international: false })
}

export async function fetchApiBalance({ apiKey, baseUrl, timeoutMs = 15_000, international = true } = {}) {
  const key = String(apiKey ?? '').trim()
  if (!key) throw new BalanceError('api_key_missing', '未配置 API Key')
  const base = baseUrl || URL_API_INTL
  const body = await fetchApiJson(joinUrl(base, 'user/info'), { authorization: `Bearer ${key}` }, timeoutMs)
  if (Number(body?.code) === 20092) throw new BalanceError('api_retired', '接口已下线')
  if (body && body.code !== undefined && Number(body.code) !== 20000) {
    throw new BalanceError('server_error', `API 业务码 ${body.code}`)
  }
  const data = body?.data
  if (!data || typeof data !== 'object') throw new BalanceError('bad_response', 'API 响应缺少 data')
  const raw = data.totalBalance ?? data.balance ?? data.chargeBalance
  const amount = Number(raw)
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(amount)) throw new BalanceError('bad_amount', 'API 响应没有可用余额')
  return { amount, currency: international ? 'USD' : 'CNY', raw: String(raw), source: international ? 'api-intl' : 'api-cn' }
}

export async function fetchDeepSeekBalance({ apiKey, timeoutMs = 15_000 } = {}) {
  const key = requireApiKey(apiKey, 'DeepSeek')
  const body = await fetchApiJson(URL_DEEPSEEK_BALANCE, { authorization: `Bearer ${key}` }, timeoutMs)
  const infos = Array.isArray(body?.balance_infos) ? body.balance_infos : []
  if (!infos.length) throw new BalanceError('bad_response', 'DeepSeek 响应缺少 balance_infos')
  const info = infos.find((x) => String(x?.currency || '').toUpperCase() === 'CNY') || infos[0]
  const raw = info?.total_balance
  const amount = Number(raw)
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(amount)) throw new BalanceError('bad_amount', 'DeepSeek 响应没有可用余额')
  return { amount, currency: String(info.currency || 'CNY').toUpperCase(), raw: String(raw), source: 'deepseek' }
}

export async function fetchMoonshotBalance({ apiKey, timeoutMs = 15_000 } = {}) {
  const key = requireApiKey(apiKey, 'Kimi / Moonshot')
  const body = await fetchApiJson(URL_MOONSHOT_BALANCE, { authorization: `Bearer ${key}` }, timeoutMs)
  if (body && body.code !== undefined && Number(body.code) !== 0) throw new BalanceError('server_error', `Moonshot 业务码 ${body.code}`)
  const data = body?.data && typeof body.data === 'object' ? body.data : body
  const raw = data?.available_balance ?? body?.available_balance
  const amount = Number(raw)
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(amount)) throw new BalanceError('bad_amount', 'Moonshot 响应没有可用余额')
  return { amount, currency: 'CNY', raw: String(raw), source: 'moonshot' }
}

export async function fetchOpenRouterBalance({ apiKey, timeoutMs = 15_000 } = {}) {
  const key = requireApiKey(apiKey, 'OpenRouter')
  const body = await fetchApiJson(URL_OPENROUTER_CREDITS, { authorization: `Bearer ${key}` }, timeoutMs)
  const data = body?.data && typeof body.data === 'object' ? body.data : body
  const total = Number(data?.total_credits)
  const usage = Number(data?.total_usage ?? 0)
  if (!Number.isFinite(total) || !Number.isFinite(usage)) throw new BalanceError('bad_amount', 'OpenRouter 响应缺少 total_credits / total_usage')
  const amount = Number((total - usage).toFixed(8))
  return { amount, currency: 'USD', raw: String(amount), source: 'openrouter' }
}

const DEFAULT_JSON_PATHS = [
  'data.totalBalance', 'data.total_balance', 'data.balance', 'data.available_balance', 'data.credits', 'data.amount',
  'total_balance', 'totalBalance', 'available_balance', 'balance', 'credits', 'amount',
]

export async function fetchCustomBalance(def, { timeoutMs = 15_000 } = {}) {
  const headers = { 'user-agent': UA, ...(def.headers || {}) }
  if (def.apiKey) headers.authorization = /^Bearer\s+/i.test(def.apiKey) ? def.apiKey : `Bearer ${def.apiKey}`
  const body = await fetchApiJson(def.url, headers, timeoutMs)
  let raw
  if (def.jsonPath) raw = getPath(body, def.jsonPath)
  else if (typeof body === 'number' || typeof body === 'string') raw = body
  else for (const path of DEFAULT_JSON_PATHS) { const v = getPath(body, path); if (v !== undefined && v !== null && v !== '') { raw = v; break } }
  const amount = Number(raw)
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(amount)) throw new BalanceError('bad_amount', '自定义平台响应没有可用余额，请检查 jsonPath')
  const scaled = Number(amount * (Number.isFinite(Number(def.scale)) ? Number(def.scale) : 1))
  if (!Number.isFinite(scaled)) throw new BalanceError('bad_amount', '自定义平台余额换算失败')
  return { amount: scaled, currency: def.currency || 'CNY', raw: String(raw), source: 'custom' }
}

export async function fetchProviderBalance(def, config = {}) {
  if (!def) throw new BalanceError('bad_response', '未知平台')
  if (def.configured === false) throw new BalanceError('not_configured', def.hint || '平台未配置')
  const cfg = { ...BASE_DEFAULT_SETTINGS, ...(config || {}) }
  let result
  if (def.kind === 'siliconflow') {
    if (!String(cfg.consoleCookie ?? '').trim()) throw new BalanceError('cookie_missing', '未配置控制台 Cookie')
    result = await fetchConsoleBalance({
      cookie: cfg.consoleCookie,
      subjectId: cfg.subjectId,
      international: cfg.useInternational === true,
    })
  } else if (def.kind === 'deepseek') {
    result = await fetchDeepSeekBalance({ apiKey: cfg.deepseekApiKey })
  } else if (def.kind === 'moonshot') {
    result = await fetchMoonshotBalance({ apiKey: cfg.moonshotApiKey })
  } else if (def.kind === 'openrouter') {
    result = await fetchOpenRouterBalance({ apiKey: cfg.openrouterApiKey })
  } else if (def.kind === 'custom') {
    result = await fetchCustomBalance(def)
  } else {
    throw new BalanceError('bad_response', `未知平台类型 ${def.kind}`)
  }
  return { ...result, providerId: def.id, providerLabel: def.label }
}
