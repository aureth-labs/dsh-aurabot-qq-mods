/**
 * quota-alert —— 额度提醒
 * 做什么：每隔一阵看一眼 DeepSeek 账户余额（api.deepseek.com/user/balance）。
 *   余额掉到警戒线（默认 ¥5）以下，就主动私聊主人说一声；说完冷却（默认 12 小时），别刷屏。
 * 用到的接口：api.settings（设置）、api.config（主人 QQ / 总开关）、api.every（定时）、
 *   api.sendText（发私聊）、api.command（/额度）。
 * 外网：只访问 https://api.deepseek.com/user/balance（查自己的余额）。
 * 文件：api.dataDir()/state.json 里记上次查的时间、余额、上次提醒的时间。
 * 契约：扩展接口 v1（api: 1）；capabilities: network、plugin-config。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readBalance, shouldAlert, alertText, fetchBalance } from './lib/quota.mjs'

export { readBalance, shouldAlert, alertText, fetchBalance }

export const DEFAULTS = {
  enabled: true,
  key: '',
  thresholdYuan: 5,
  checkEveryMin: 60,
  cooldownHours: 12,
}

export const SETTINGS = [
  { key: 'enabled', label: '启用', type: 'switch', hint: '关掉就不查也不提醒' },
  { key: 'key', label: 'DeepSeek API Key', type: 'password', hint: '留空就自动找（环境变量 / 余额模块里填的 / DSH 凭据）' },
  { key: 'thresholdYuan', label: '警戒线（元）', type: 'number', min: 0, max: 1000, step: 1, hint: '余额 ≤ 这个数就提醒' },
  { key: 'checkEveryMin', label: '多久查一次（分钟）', type: 'number', min: 5, max: 1440, step: 5 },
  { key: 'cooldownHours', label: '提醒间隔（小时）', type: 'number', min: 1, max: 168, step: 1, hint: '提醒过一次后，这么久内不再提醒' },
]

const clamp = (n, min, max, d) => (Number.isFinite(Number(n)) ? Math.min(max, Math.max(min, Number(n))) : d)

export function normalize(raw = {}) {
  return {
    enabled: raw.enabled !== false,
    key: String(raw.key || '').trim(),
    thresholdYuan: clamp(raw.thresholdYuan, 0, 1000, DEFAULTS.thresholdYuan),
    checkEveryMin: clamp(raw.checkEveryMin, 5, 1440, DEFAULTS.checkEveryMin),
    cooldownHours: clamp(raw.cooldownHours, 1, 168, DEFAULTS.cooldownHours),
  }
}

/** 面板没填 key 时，去环境变量 / 余额模块里的 key / DSH 凭据文件里找。 */
function autoKey(cfg) {
  const ok = (v) => /^sk-[A-Za-z0-9_-]{16,}$/.test(String(v || '').trim())
  for (const name of ['DEEPSEEK_API_KEY', 'DEEPSEEK_KEY', 'DS_API_KEY']) {
    const v = String(process.env[name] || '').trim()
    if (ok(v)) return v
  }
  if (cfg && cfg.ext && cfg.ext.balance && ok(cfg.ext.balance.deepseekKey)) return String(cfg.ext.balance.deepseekKey).trim()
  const home = process.env.HOME || ''
  try {
    const file = home + '/.dsh/.credentials.yaml'
    if (existsSync(file)) {
      for (const m of readFileSync(file, 'utf8').matchAll(/^\s*([A-Za-z0-9_]*(?:API_KEY|APIKEY|_KEY))\s*:\s*(\S+)\s*$/gm)) {
        if (ok(m[2]) && /DEEPSEEK|^DS_/i.test(m[1])) return m[2]
      }
    }
  } catch {}
  return ''
}

export default {
  id: 'quota-alert',
  name: '额度提醒',
  version: '1.0.0',
  api: 1,
  description: '定时看一眼 DeepSeek 账户余额，快见底了主动私聊提醒主人充值',
  defaults: DEFAULTS,
  settings: SETTINGS,

  setup(api) {
    const cfg = () => normalize(api.settings() || {})
    const stateFile = () => join(api.dataDir(), 'state.json')
    const loadState = () => { try { return JSON.parse(readFileSync(stateFile(), 'utf8')) || {} } catch { return {} } }
    const saveState = (s) => { try { mkdirSync(api.dataDir(), { recursive: true }); writeFileSync(stateFile(), JSON.stringify(s, null, 1)) } catch {} }

    const checkOnce = async () => {
      const c = cfg()
      if (!c.enabled) return { ok: false, why: '关着' }
      const whole = api.config() || {}
      const key = c.key || autoKey(whole)
      const r = await fetchBalance(key)
      const st = loadState()
      st.lastCheck = Date.now()
      st.lastBalance = r.ok ? r.balance : st.lastBalance
      if (!r.ok) { saveState(st); return r }
      const verdict = shouldAlert({ balance: r.balance, now: Date.now(), cfg: c, state: st })
      if (verdict.alert) {
        const qq = String(whole.ownerQQ || '').trim()
        if (qq) {
          api.sendText('private:' + qq, alertText(r.balance, c.thresholdYuan))
          st.lastAlertAt = Date.now()
          st.lastAlertedBalance = r.balance
        } else {
          api.log.warn('[quota-alert] 没有 ownerQQ，提醒发不出去')
        }
      }
      saveState(st)
      return { ok: true, balance: r.balance, alerted: verdict.alert, why: verdict.why }
    }

    // 每分钟看一眼表，到点了才去查（settings 改了也能跟上）
    api.every(60_000, async () => {
      const c = cfg()
      if (!c.enabled) return
      const st = loadState()
      const last = Number(st.lastCheck) || 0
      if (last && Date.now() - last < c.checkEveryMin * 60_000) return
      try { await checkOnce() } catch (error) { api.log.warn('[quota-alert] 查余额出错：' + (error && error.message ? error.message : error)) }
    }, '额度提醒')

    api.command({
      name: '额度',
      aliases: ['quota', '余额提醒'],
      desc: '/额度 —— 马上查一次余额，顺便说说要不要提醒',
      run: async () => {
        const r = await checkOnce()
        if (!r.ok) return '没查成：' + (r.why || '不知道为啥')
        return `DeepSeek 余额 ¥${Number(r.balance).toFixed(2)}（警戒线 ¥${cfg().thresholdYuan}）`
      },
    })
  },
}
