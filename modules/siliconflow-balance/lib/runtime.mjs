// Shared Aurabot module runtime: QQ intent handling, multi-platform balances,
// low-balance alerts, recharge QR requests, thanks, and daily trigger quota.

import { existsSync, readFileSync, writeFileSync, renameSync, statSync, readdirSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ID, BASE_DEFAULT_SETTINGS, DEFAULT_LOW_MESSAGE, DEFAULT_REQUEST_MESSAGE, DEFAULT_THANKS_MESSAGE,
  buildProviderDefs, detectIntent, parseRechargeAmount, normalizeRechargeAmount, renderTemplate, parseAlertTargets,
  friendlyProviderError, freshState, normalizeState, providerState, fetchProviderBalance,
  formatAmount, formatMoney,
} from './providers.mjs'

const TICK_MS = 60_000
const PENDING_TTL_MS = 48 * 60 * 60 * 1000
const INCREASE_EPSILON = 0.005
const DYNAMIC_QR_TTL_MS = 5 * 60 * 1000

export function makeLog(api) {
  return (level, ...args) => {
    try {
      const fn = api.log && api.log[level]
      if (typeof fn === 'function') fn.call(api.log, ...args)
    } catch {}
  }
}

function timeText(date = new Date()) {
  return date.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
}

function dayString(date = new Date()) {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
}

export function createSetup(api, options = {}) {
  const log = options.log || makeLog(api)
  const defaults = { ...BASE_DEFAULT_SETTINGS, ...(options.defaults || {}) }
  const statePath = api.dataDir('state.json')

  const settings = () => {
    const merged = { ...defaults, ...(api.settings() || {}) }
    // Aurabot loads config.json at startup; pick up panel or external edits live.
    try {
      const raw = JSON.parse(readFileSync(join(api.dir, '..', '..', 'config.json'), 'utf8'))
      const ext = raw?.ext?.[ID]
      if (ext && typeof ext === 'object') Object.assign(merged, ext)
    } catch {}
    return merged
  }

  // A module reload while the panel held an empty secret can overwrite config.json.
  // Keep a private copy of the cookie and push it back into Aurabot's live config.
  try {
    const savedCookie = readFileSync(api.dataDir('console-cookie.txt'), 'utf8').trim()
    if (savedCookie && !String(api.settings()?.consoleCookie || '').trim()) {
      api.saveSettings({ consoleCookie: savedCookie })
      log('info', '已从模块数据目录恢复控制台 Cookie 并写入配置')
    }
  } catch {}

  const ownerQQ = () => String(api.config()?.ownerQQ || '').trim()
  const stringSetting = (key, fallback = '') => {
    const v = settings()[key]
    return v === undefined || v === null || String(v).trim() === '' ? fallback : String(v)
  }
  const numberSetting = (key, fallback, min, max) => {
    const n = Number(settings()[key])
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, n))
  }
  const thresholdValue = () => numberSetting('threshold', 3, 0, 1_000_000)
  const usdCnyRate = () => numberSetting('usdCnyRate', 7.2, 0.1, 1000)
  const intervalMs = () => numberSetting('intervalMin', 5, 1, 1440) * 60_000
  const dailyLimit = () => Math.floor(numberSetting('dailyTriggerLimit', 3, 1, 3))
  const thresholdInCurrency = (currency, s = settings()) => {
    const code = String(currency || 'CNY').toUpperCase()
    if (code === 'USD') return thresholdValue() / usdCnyRate()
    return thresholdValue()
  }

  function loadState() {
    if (!existsSync(statePath)) return freshState()
    try {
      return normalizeState(JSON.parse(readFileSync(statePath, 'utf8')))
    } catch (error) {
      log('warn', '状态文件读取失败，按空状态继续：', String(error?.message || error))
      return freshState()
    }
  }

  function saveState(st) {
    try {
      const tmp = `${statePath}.tmp`
      writeFileSync(tmp, JSON.stringify(st), 'utf8')
      renameSync(tmp, statePath)
    } catch (error) {
      log('warn', '状态文件写入失败：', String(error?.message || error))
    }
  }

  function resolveAlertTargets(s = settings()) {
    const cfg = api.config() || {}
    const allow = cfg.allow || {}
    const groups = Array.isArray(allow.groups) ? allow.groups : []
    const parsed = parseAlertTargets(s.alertTargets, groups)
    if (parsed.length) return parsed
    const owner = ownerQQ()
    return owner ? [`private:${owner}`] : []
  }

  function qrPathFromDir(dir) {
    for (const name of ['payment-qr.png', 'payment-qr.jpg', 'payment-qr.jpeg', 'payment-qr.webp', 'payment-qr.gif']) {
      const p = join(dir, name)
      try { if (existsSync(p) && statSync(p).isFile()) return p } catch {}
    }
    return ''
  }

  function qrFromDirectory(dir) {
    const namedQr = qrPathFromDir(dir)
    if (namedQr) return namedQr
    try {
      const images = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && /\.(?:png|jpe?g|webp|gif)$/i.test(d.name))
        .map((d) => {
          const path = join(dir, d.name)
          return { path, qr: /qr|pay|收款|付款|二维码/i.test(d.name), mtime: statSync(path).mtimeMs }
        })
        .filter((x) => x.qr)
        .sort((a, b) => b.mtime - a.mtime)
      if (images.length) return images[0].path
      const anyImage = readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && /\.(?:png|jpe?g|webp|gif)$/i.test(d.name))
        .map((d) => {
          const path = join(dir, d.name)
          return { path, mtime: statSync(path).mtimeMs }
        })
        .sort((a, b) => b.mtime - a.mtime)
      return anyImage[0]?.path || ''
    } catch { return '' }
  }

  // Returns { kind: 'file'|'url', value } or null.
  function resolveStaticQr(s) {
    const ref = String(s.paymentQr || '').trim()
    if (ref) {
      if (/^https?:\/\//i.test(ref)) return { kind: 'url', value: ref }
      if (/^file:\/\//i.test(ref)) {
        try {
          const p = fileURLToPath(ref)
          if (existsSync(p) && statSync(p).isFile()) return { kind: 'file', value: p }
        } catch {}
        return null
      }
      if (isAbsolute(ref)) {
        try {
          const st = statSync(ref)
          if (st.isFile()) return { kind: 'file', value: ref }
          if (st.isDirectory()) {
            const found = qrFromDirectory(ref)
            if (found) return { kind: 'file', value: found }
          }
        } catch {}
      }
      return null
    }
    const auto = qrFromDirectory(api.dataDir(''))
    return auto ? { kind: 'file', value: auto } : null
  }

  const canDynamicQr = (s) => typeof options.prepareDynamicQr === 'function' && s.useDynamicQr === true && s.useInternational !== true && Boolean(String(s.consoleCookie || '').trim())
  function canProvideQr(s, providerId = 'siliconflow') {
    if (resolveStaticQr(s)) return true
    return providerId === 'siliconflow' && canDynamicQr(s)
  }

  let dynamicQrQueue = Promise.resolve()
  function withDynamicQrLock(fn) {
    const run = dynamicQrQueue.then(fn, fn)
    dynamicQrQueue = run.catch(() => {})
    return run
  }

  async function prepareRechargeQr(s, explicitAmount = null, providerId = 'siliconflow') {
    if (providerId === 'siliconflow' && canDynamicQr(s)) {
      const amount = normalizeRechargeAmount(explicitAmount ?? s.rechargeAmount)
      try {
        const qr = await withDynamicQrLock(() => options.prepareDynamicQr(s, amount))
        if (qr && qr.qr) return { ...qr, qr, dynamic: true, expireAt: qr.expireAt || Date.now() + DYNAMIC_QR_TTL_MS, amount: qr.amount ?? amount }
        log('warn', '官方动态收款码生成结果为空，退回静态收款码')
      } catch (error) {
        log('warn', `官方动态收款码生成失败，退回静态收款码：${error?.message || error}`)
      }
    }
    const staticRef = resolveStaticQr(s)
    if (staticRef) return { qr: staticRef.value, dynamic: false }
    return null
  }

  async function sendText(chatId, text, cause = 'auto') {
    try {
      const sent = await api.sendText(String(chatId), String(text), { proactive: true, proactiveCause: `siliconflow-balance:${cause}` })
      if (!sent) log('warn', `主动消息未发出（可能被出站策略拦下）→ ${chatId}`)
      return Boolean(sent)
    } catch (error) {
      log('warn', `主动消息发送出错 → ${chatId}：`, String(error?.message || error))
      return false
    }
  }

  async function safeReply(msg, text) {
    try {
      const sent = await api.reply(msg, String(text))
      if (!sent) log('warn', `回复未发出 → ${msg.chatId}`)
      return Boolean(sent)
    } catch (error) {
      log('warn', `回复出错 → ${msg.chatId}：`, String(error?.message || error))
      return false
    }
  }

  async function sendRechargePack(chatId, text, cause, replyMsg = null, prepared = null) {
    if (!prepared || !prepared.qr) return { ok: false, imageSent: false, textSent: false, error: 'no_qr' }
    let finalText = String(text)
    if (prepared.dynamic) {
      finalText += `\n\n（这是硅基流动官方支付宝充值码，${DYNAMIC_QR_TTL_MS / 60000} 分钟内有效，金额 ${formatMoney(prepared.amount)}；过期了再跟我说一声。）`
    }
    let imageSent = false
    let textSent = false
    try {
      imageSent = Boolean(await api.sendImage(String(chatId), prepared.qr))
      if (!imageSent) log('warn', `收款码图片未发出（可能被出站策略拦下）→ ${chatId}`)
    } catch (error) {
      log('warn', `收款码图片发送出错 → ${chatId}：`, String(error?.message || error))
    }
    if (!imageSent) return { ok: false, imageSent: false, textSent: false, error: 'image_failed' }
    if (replyMsg) {
      try {
        textSent = Boolean(await api.reply(replyMsg, finalText))
      } catch (error) {
        log('warn', `充值请求文字回复出错 → ${chatId}：`, String(error?.message || error))
      }
    }
    if (!textSent) textSent = await sendText(chatId, finalText, cause)
    return textSent ? { ok: true, imageSent, textSent } : { ok: false, imageSent, textSent, error: 'text_failed' }
  }

  const quotaKey = (chatId) => String(chatId ?? '')

  function consumeQuota(st, chatId, now) {
    const key = quotaKey(chatId)
    const today = dayString(new Date(now))
    const limit = dailyLimit()
    let day = st.daily[key]
    if (!day || day.date !== today) day = { date: today, count: 0 }
    if (day.count >= limit) {
      st.daily[key] = day
      return { allowed: false, limit, used: day.count, remaining: 0 }
    }
    day.count += 1
    st.daily[key] = day
    return { allowed: true, limit, used: day.count, remaining: Math.max(0, limit - day.count) }
  }

  function limitText(quota) {
    return `今天在这个聊天里已经主动触发 ${quota.limit} 次了，明天再来吧。查余额和请求充值都算一次。`
  }

  function quotaSuffix(quota) {
    if (quota.remaining <= 0) return `\n\n（今日这个聊天的主动触发：${quota.used}/${quota.limit}，已用完）`
    return `\n\n（今日这个聊天的主动触发：${quota.used}/${quota.limit}）`
  }

  function renderVars(result, s) {
    const currency = result.currency || 'CNY'
    const threshold = thresholdInCurrency(currency, s)
    const hasAmount = typeof result.amount === 'number' && Number.isFinite(result.amount)
    return {
      provider: result.providerLabel || '平台',
      balance: hasAmount ? formatMoney(result.amount, currency) : '暂时查不到',
      balance_note: hasAmount ? `当前余额 ${formatMoney(result.amount, currency)}。` : '',
      threshold: formatAmount(threshold),
      threshold_money: formatMoney(threshold, currency),
      currency,
    }
  }

  function renderLowText(result, s) {
    const tpl = String(s.lowMessage || '').trim() || DEFAULT_LOW_MESSAGE
    return renderTemplate(tpl, renderVars(result, s))
  }

  function renderRequestText(result, s) {
    const tpl = String(s.requestMessage || '').trim() || DEFAULT_REQUEST_MESSAGE
    return renderTemplate(tpl, renderVars(result, s))
  }

  function renderThanksText(result, s) {
    const tpl = String(s.thanksMessage || '').trim() || DEFAULT_THANKS_MESSAGE
    return renderTemplate(tpl, renderVars(result, s))
  }

  function addPending(st, providerId, chatId, baseline, reason, now) {
    const ps = providerState(st, providerId)
    ps.pendingThanks[chatId] = {
      at: now,
      baseline: typeof baseline === 'number' && Number.isFinite(baseline) ? baseline : null,
      credited: false,
      reason,
    }
  }

  let applyQueue = Promise.resolve()
  function withApplyLock(fn) {
    const run = applyQueue.then(fn, fn)
    applyQueue = run.catch(() => {})
    return run
  }

  function applyBalance(result, { allowLowAlert = true } = {}) {
    return withApplyLock(async () => {
      const s = settings()
      const now = Date.now()
      const providerId = result.providerId
      const providerLabel = result.providerLabel || providerId
      const st = loadState()
      const ps = providerState(st, providerId)
      const prev = ps.lastBalance
      const eps = Math.max(INCREASE_EPSILON, Math.abs(result.amount) * 1e-9, Math.abs(typeof prev === 'number' ? prev : 0) * 1e-9)
      const credited = []
      for (const [chatId, entry] of Object.entries(ps.pendingThanks)) {
        if (!entry || typeof entry !== 'object') { delete ps.pendingThanks[chatId]; continue }
        if (entry.baseline === null || entry.baseline === undefined) {
          entry.baseline = result.amount
          if (ps.lastBalance === null) continue
        }
        const baseline = Number(entry.baseline)
        if (!Number.isFinite(baseline)) { delete ps.pendingThanks[chatId]; continue }
        if (result.amount >= baseline + eps) {
          // Keep the pending entry until the thank-you message is actually sent, so a failed send is retried.
          credited.push({ chatId, entry })
        } else if (now - Number(entry.at || 0) > PENDING_TTL_MS) {
          delete ps.pendingThanks[chatId]
        }
      }
      ps.lastBalance = result.amount
      ps.lastCurrency = result.currency || 'CNY'
      ps.lastCheckedAt = now
      ps.lastError = ''
      const providerThreshold = thresholdInCurrency(ps.lastCurrency, s)
      if (ps.lastBalance >= providerThreshold) ps.lowAlert = { sent: {} }
      saveState(st)

      for (const { chatId, entry } of credited) {
        const text = renderThanksText({ ...result, providerLabel }, s)
        const ok = await sendText(chatId, text, 'thanks')
        if (!ok) log('warn', `充值到账道谢发送失败，下次检查重试（${providerLabel} → ${chatId}）`)
        else {
          try {
            const latest = loadState()
            const lps = providerState(latest, providerId)
            const cur = lps.pendingThanks[chatId]
            if (cur && Number(cur.at) === Number(entry.at)) delete lps.pendingThanks[chatId]
            saveState(latest)
          } catch {}
        }
        log('info', `检测到${providerLabel}充值到账：${formatAmount(entry.baseline)} → ${formatAmount(result.amount)}，聊天 ${chatId}`)
      }

      if (!allowLowAlert || result.amount >= providerThreshold) return st

      const recipients = resolveAlertTargets(s).filter((chatId) => !ps.lowAlert.sent[chatId])
      if (!recipients.length) return st
      const prepared = await prepareRechargeQr(s, null, providerId)
      if (!prepared) {
        log('warn', `${providerLabel}低于阈值，但没有可用的收款码（静态收款码未配置，动态收款码也不可用）`)
        return st
      }
      const lowText = renderLowText({ ...result, providerLabel }, s)
      for (const chatId of recipients) {
        const latest = loadState()
        const lps = providerState(latest, providerId)
        if (lps.lowAlert.sent[chatId]) continue
        const pack = await sendRechargePack(chatId, lowText, 'low', null, prepared)
        if (!pack.ok) { log('warn', `低余额预警发送失败（${providerLabel} → ${chatId}）`); continue }
        const sentAt = Date.now()
        lps.lowAlert.sent[chatId] = sentAt
        lps.lastLowAlertAt = sentAt
        addPending(latest, providerId, chatId, result.amount, 'low', sentAt)
        // If a recharge arrived while the alert was being sent, do not lower the stored value.
        if (lps.lastBalance === null || result.amount >= lps.lastBalance) {
          lps.lastBalance = result.amount
          lps.lastCurrency = result.currency || 'CNY'
        }
        saveState(latest)
        ps.lowAlert.sent[chatId] = sentAt
        addPending(st, providerId, chatId, result.amount, 'low', sentAt)
        log('info', `已向 ${chatId} 发送${providerLabel}低余额预警（余额 ${formatAmount(result.amount)}）`)
      }
      return st
    })
  }

  const inflight = new Map()
  function getProviderBalance(def, s) {
    const key = def.id
    if (!inflight.has(key)) {
      const task = fetchProviderBalance(def, s).finally(() => inflight.delete(key))
      inflight.set(key, task)
    }
    return inflight.get(key)
  }

  function providerErrorMessage(def, error) {
    log('warn', `${def.label} 余额查询失败：`, String(error?.message || error))
    return friendlyProviderError(def, error)
  }

  function noProviderHint(defs, configErrors = []) {
    const lines = defs.filter((d) => d.configured === false || d.enabled === false).map((d) => `- ${d.label}：${d.hint || '还没配置查询凭据'}`)
    let text
    if (!lines.length) text = '还没有配置任何可查询余额的平台，请主人去 Aurabot 面板的「多平台余额助手」里填一下。'
    else if (lines.length === 1) text = lines[0].replace(/^- /, '')
    else text = `还没有配置任何可查询余额的平台：\n${lines.join('\n')}`
    if (configErrors.length) text += `\n自定义平台配置有问题：${configErrors.join('；')}`
    return text
  }

  async function handleBalanceQuery(msg, quota, targets, s) {
    const results = await Promise.all(targets.map(async (def) => {
      try {
        const result = await getProviderBalance(def, s)
        return { def, ok: true, result: { ...result, providerId: def.id, providerLabel: def.label } }
      } catch (error) {
        return { def, ok: false, message: providerErrorMessage(def, error) }
      }
    }))
    const multi = targets.length > 1
    const nowText = timeText()
    let text
    if (!multi) {
      const item = results[0]
      text = item.ok
        ? `${item.def.label}余额：${formatMoney(item.result.amount, item.result.currency)}\n查询时间：${nowText}`
        : `${item.def.label}余额查询失败：${item.message}`
    } else {
      const lines = results.map((item) => item.ok
        ? `- ${item.def.label}：${formatMoney(item.result.amount, item.result.currency)}`
        : `- ${item.def.label}：查询失败（${item.message}）`)
      text = `余额概览：\n${lines.join('\n')}\n查询时间：${nowText}`
    }
    const lowNotes = results.filter((item) => item.ok && item.result.amount < thresholdInCurrency(item.result.currency, s)).map((item) => {
      const th = thresholdInCurrency(item.result.currency, s)
      const prefix = multi ? `${item.def.label}余额` : '余额'
      const action = multi ? `给${item.def.label}充值` : '给你充值'
      return `${prefix}低于 ${formatMoney(th, item.result.currency)} 了，想充值的话跟我说“${action}”。`
    })
    if (lowNotes.length) text += `\n\n${lowNotes.join('\n')}`
    await safeReply(msg, text + quotaSuffix(quota))
    for (const item of results) {
      if (!item.ok) continue
      try { await applyBalance(item.result, { allowLowAlert: true }) } catch (error) { log('warn', `${item.def.label} 余额处理失败：`, String(error?.message || error)) }
    }
  }

  async function handleRechargeRequest(msg, quota, explicitAmount, defs) {
    const s = settings()
    let sentAny = false
    let errorReplied = false
    for (const def of defs) {
      let result = null
      if (def.configured) {
        try {
          const raw = await getProviderBalance(def, s)
          result = { ...raw, providerId: def.id, providerLabel: def.label }
          await applyBalance(result, { allowLowAlert: false })
        } catch (error) {
          providerErrorMessage(def, error)
          result = null
        }
      }
      const prepared = await prepareRechargeQr(s, explicitAmount, def.id)
      if (!prepared) {
        log('warn', `${def.label} 没有可用收款码（静态收款码未配置，动态收款码也不可用）`)
        continue
      }
      let text = renderRequestText(result || { providerId: def.id, providerLabel: def.label, amount: null, currency: def.currency || 'CNY' }, s)
      if (!sentAny) text += quotaSuffix(quota)
      const pack = await sendRechargePack(msg.chatId, text, 'request', sentAny ? null : msg, prepared)
      if (!pack.ok) {
        log('warn', `${def.label} 收款码发送失败`)
        if (!sentAny && !errorReplied) {
          errorReplied = await safeReply(msg, '收款码发送失败了，请稍后再试。')
        }
        continue
      }
      sentAny = true
      const st = loadState()
      const now = Date.now()
      const ps = providerState(st, def.id)
      const baseline = result && Number.isFinite(result.amount) ? result.amount : ps.lastBalance
      addPending(st, def.id, msg.chatId, baseline, 'request', now)
      if (result && result.amount < thresholdInCurrency(result.currency, s)) ps.lowAlert.sent[msg.chatId] = now
      saveState(st)
    }
    if (!sentAny && !errorReplied) await safeReply(msg, '收款码发送失败了，请稍后再试。')
  }

  let autoBusy = false
  async function autoTick(force = false) {
    if (autoBusy) return
    autoBusy = true
    try {
      const s = settings()
      const info = buildProviderDefs(s)
      if (info.errors.length) log('warn', `自定义平台配置有问题：${info.errors.join('；')}`)
      const now = Date.now()
      for (const def of info.providers) {
        if (!def.configured || def.enabled === false) continue
        const stBefore = loadState()
        const psBefore = providerState(stBefore, def.id)
        if (!force && now - Number(psBefore.lastAutoCheckAt || 0) < intervalMs()) continue
        psBefore.lastAutoCheckAt = now
        saveState(stBefore)
        try {
          const result = await getProviderBalance(def, s)
          await applyBalance({ ...result, providerId: def.id, providerLabel: def.label }, { allowLowAlert: true })
        } catch (error) {
          const latest = loadState()
          const ps = providerState(latest, def.id)
          ps.lastAutoCheckAt = now
          ps.lastError = String(error?.message || error)
          saveState(latest)
          providerErrorMessage(def, error)
        }
      }
    } finally {
      autoBusy = false
    }
  }

  function onMessage(msg) {
    try {
      const messageType = msg?.messageType || msg?.kind
      if (!msg || (messageType !== 'group' && messageType !== 'private')) return false
      if (!String(msg.text || '').trim() || !msg.chatId) return false
      const s = settings()
      const parsed = detectIntent(msg.text, s)
      if (!parsed) return false
      const info = buildProviderDefs(s)
      if (info.errors.length) log('warn', `自定义平台配置有问题：${info.errors.join('；')}`)
      const byId = new Map(info.providers.map((d) => [d.id, d]))
      const { intent, providerIds, explicitProviders } = parsed
      const defsFromIntent = providerIds.map((id) => byId.get(id)).filter(Boolean)
      const allDefs = info.providers.filter((d) => d.enabled !== false)

      if (intent === 'balance') {
        const requested = defsFromIntent.length ? defsFromIntent : allDefs
        const targets = explicitProviders ? requested : requested.filter((d) => d.configured)
        if (!targets.length) {
          void safeReply(msg, noProviderHint(requested, info.errors))
          return true
        }
        const st = loadState()
        const quota = consumeQuota(st, msg.chatId, Date.now())
        saveState(st)
        if (!quota.allowed) { void safeReply(msg, limitText(quota)); return true }
        void handleBalanceQuery(msg, quota, targets, s).catch((error) => log('warn', '处理余额查询出错：', String(error?.message || error)))
        return true
      }

      if (intent === 'recharge') {
        const selected = (defsFromIntent.length ? defsFromIntent : [byId.get(s.defaultProvider) || byId.get('siliconflow')]).filter(Boolean)
        const ready = selected.filter((d) => canProvideQr(s, d.id))
        if (!ready.length) {
          void safeReply(msg, '收款码还没配置好，先在 Aurabot 面板的「多平台余额助手」里把收款码图片路径填上，或者把官方动态收款码打开。')
          return true
        }
        const amountInfo = parseRechargeAmount(msg.text)
        if (amountInfo.found && amountInfo.invalid) {
          void safeReply(msg, '充值金额要在 1 到 100000 元之间。')
          return true
        }
        const explicitAmount = amountInfo.found ? amountInfo.amount : null
        const st = loadState()
        const quota = consumeQuota(st, msg.chatId, Date.now())
        saveState(st)
        if (!quota.allowed) { void safeReply(msg, limitText(quota)); return true }
        void handleRechargeRequest(msg, quota, explicitAmount, ready).catch((error) => log('warn', '处理充值请求出错：', String(error?.message || error)))
        return true
      }
      return false
    } catch (error) {
      log('warn', '消息处理出错：', String(error?.message || error))
      return false
    }
  }

  const off = typeof api.on === 'function' ? api.on('message', onMessage) : null
  const stopEvery = typeof api.every === 'function'
    ? api.every(TICK_MS, () => autoTick(false).catch((error) => log('warn', '自动检查出错：', String(error?.message || error))), '多平台余额自动助手检查')
    : null
  const stopLater = typeof api.later === 'function'
    ? api.later(8000, () => { if (api.config?.()?.debug) return; return autoTick(true).catch((error) => log('warn', '自动检查出错：', String(error?.message || error))) })
    : null

  return {
    onMessage,
    stop() {
      for (const candidate of [off, stopEvery, stopLater]) {
        if (typeof candidate === 'function') { try { candidate() } catch {} }
        else if (candidate && typeof candidate.cancel === 'function') { try { candidate.cancel() } catch {} }
      }
    },
    __test: {
      onMessage,
      autoTick: (force = false) => autoTick(force === true),
      state: loadState,
      settings,
      consumeQuota: (st, chatId, now = Date.now()) => consumeQuota(st, chatId, now),
      limitText,
      prepareRechargeQr: (explicitAmount = null, providerId = 'siliconflow') => prepareRechargeQr(settings(), explicitAmount, providerId),
      canProvideQr: (providerId = 'siliconflow') => canProvideQr(settings(), providerId),
      resolveAlertTargets: () => resolveAlertTargets(settings()),
    },
  }
}
