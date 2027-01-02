// 生图发送医生：查她画的图卡在哪一步——生成失败、存了没发、发送报错、
// 被出站策略拦下、网关断开，还是「发送结果不确定」。
//
// 只读 Aurabot 自己写的日志（logs/aurabot-YYYY-MM-DD.log），并旁听最终
// `send` 事件里带图片段的消息；不联网、不改日志、不拦截/重发任何消息。
// 命令「图诊」、工具 image_send_doctor、管理面板都能看同一份诊断。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { collectImageEvents, logDays, readRecentLogs } from './lib/logscan.mjs'
import { attemptFromSend, diagnose, renderText } from './lib/diagnose.mjs'

const MAX_EVENTS = 300
const MAX_ATTEMPTS = 80
const ATTEMPT_KEEP_MS = 3 * 24 * 60 * 60 * 1000
const SCAN_GAP_MS = 15 * 1000
const HINT_CODES = new Set(['send-failed', 'send-uncertain', 'policy-blocked', 'gen-failed', 'send-queued', 'gateway-down'])

function clip(text, max = 120) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

export default {
  id: 'image-send-doctor',
  name: '生图发送医生',
  version: '1.0.0',
  api: 1,
  description: '查她画的图卡在哪一步：生成失败、存盘没发、发送报错、被拦下还是 QQ 网关断开；读生图/发送日志并给出下一步。带命令、工具和面板。',
  category: 'manage',
  tags: ['生图', '排障', '日志'],
  platforms: ['qq'],
  author: 'jingxi',
  license: 'MIT',
  homepage: 'https://github.com/aureth-labs/dsh-aurabot-qq-mods/tree/main/modules/image-send-doctor',
  capabilities: ['filesystem', 'plugin-internals'],
  defaults: {
    enabled: true,
    windowMinutes: 30,
    logDays: 2,
    hintOnFailure: true,
  },
  settings: [
    { key: 'enabled', label: '启用生图发送医生', type: 'switch', hint: '关掉后不监听发送、不扫描日志，命令和工具都会回「关着呢」；面板仍可手动查' },
    { key: 'windowMinutes', label: '默认回看分钟数', type: 'number', min: 1, max: 1440, step: 1, hint: '命令/工具不带分钟数时看最近这么久，默认 30' },
    { key: 'logDays', label: '日志回看天数', type: 'number', min: 1, max: 14, step: 1, hint: '读最近几天的 aurabot-YYYY-MM-DD.log 尾部，默认 2' },
    { key: 'hintOnFailure', label: '发现失败时主动提醒', type: 'switch', hint: '检测到新的生图发送异常时，在她下一次回主人之前塞一行提醒；同一条异常只提醒一次' },
  ],
  panel: 'panel.js',
  navGroup: 'market',

  setup(api) {
    const here = dirname(fileURLToPath(import.meta.url))
    // api.dataDir() 是 plugins-data/aurabot/modules-data/image-send-doctor；往上两层是 plugins-data/aurabot
    const dataDir = (() => {
      try {
        return api.dataDir()
      } catch (error) {
        return join(here, 'data')
      }
    })()
    try {
      mkdirSync(dataDir, { recursive: true })
    } catch (error) {
      /* 数据目录不可写也不影响读日志 */
    }
    const base = resolve(dataDir, '..', '..')
    const logsDir = join(base, 'logs')
    const stateFile = join(dataDir, 'state.json')
    const log = api.log || { info() {}, warn() {}, debug() {} }
    const cfg = () => api.settings() || {}

    const clamp = (value, fallback, min, max) => {
      const n = Number(value)
      if (!Number.isFinite(n)) return fallback
      return Math.min(max, Math.max(min, n))
    }

    let events = []
    let attempts = []
    let lastHintAt = 0
    let lastScanAt = 0
    let runtimeGateway = ''
    let disposed = false
    let lastPersistAt = 0

    const loadState = () => {
      try {
        if (!existsSync(stateFile)) return
        const raw = JSON.parse(readFileSync(stateFile, 'utf8'))
        const cutoff = Date.now() - ATTEMPT_KEEP_MS
        attempts = (Array.isArray(raw.attempts) ? raw.attempts : []).filter((a) => a && Number(a.t) >= cutoff).slice(-MAX_ATTEMPTS)
        lastHintAt = Number(raw.lastHintAt) || 0
      } catch (error) {
        attempts = []
        lastHintAt = 0
      }
    }

    const saveState = () => {
      try {
        const cutoff = Date.now() - ATTEMPT_KEEP_MS
        attempts = attempts.filter((a) => a && Number(a.t) >= cutoff).slice(-MAX_ATTEMPTS)
        const tmp = stateFile + '.tmp'
        writeFileSync(tmp, JSON.stringify({ version: 1, attempts, lastHintAt }, null, 2), 'utf8')
        renameSync(tmp, stateFile)
        lastPersistAt = Date.now()
      } catch (error) {
        log.warn(`生图发送医生：保存记录失败：${error?.message || error}`)
      }
    }

    const scanLogs = () => {
      if (disposed) return events
      try {
        const days = clamp(cfg().logDays, 2, 1, 14)
        const read = readRecentLogs(logsDir, days, { tailBytes: 768 * 1024 })
        events = collectImageEvents(read.logs).slice(-MAX_EVENTS)
        lastScanAt = Date.now()
      } catch (error) {
        log.warn(`生图发送医生：扫描日志失败：${error?.message || error}`)
      }
      return events
    }

    const gatewayNow = () => {
      try {
        const raw = api.core?.onebot?.state
        const state = typeof raw === 'function' ? raw() : raw
        if (state) return String(state)
      } catch (error) {
        /* 读不到实时状态就看事件或日志 */
      }
      return runtimeGateway || 'unknown'
    }

    const makeReport = (minutesArg) => {
      const c = cfg()
      const minutes = minutesArg != null && Number.isFinite(Number(minutesArg))
        ? clamp(minutesArg, 30, 1, 1440)
        : clamp(c.windowMinutes, 30, 1, 1440)
      if (!lastScanAt || Date.now() - lastScanAt > SCAN_GAP_MS) scanLogs()
      return diagnose({ events, attempts, gateway: gatewayNow(), now: Date.now(), minutes })
    }

    const maybeHint = () => {
      const c = cfg()
      if (c.enabled === false || c.hintOnFailure === false) return ''
      if (!lastScanAt || Date.now() - lastScanAt > 30 * 1000) scanLogs()
      const minutes = clamp(c.windowMinutes, 30, 5, 60)
      const report = diagnose({ events, attempts, gateway: gatewayNow(), now: Date.now(), minutes })
      if (!HINT_CODES.has(report.verdict.code)) return ''
      const marker = Number(report.verdict.eventT) || 0
      if (marker && marker <= lastHintAt) return ''
      if (marker) {
        lastHintAt = marker
        saveState()
      }
      const detail = report.verdict.detail ? clip(report.verdict.detail, 70) : ''
      return `【生图发送医生提醒】${report.verdict.title}${detail ? `：${detail}` : ''}。${report.verdict.advice}`
    }

    loadState()
    scanLogs()

    // 旁听最终发往 QQ 的消息段：只记有图片段的消息，不改、不拦、不重发。
    api.on('send', (message, meta = {}) => {
      try {
        if (cfg().enabled === false) return
        const attempt = attemptFromSend(message, meta, Date.now())
        if (!attempt) return
        attempts.push(attempt)
        if (attempts.length > MAX_ATTEMPTS) attempts = attempts.slice(-MAX_ATTEMPTS)
        saveState()
        // 发送后的失败日志通常在同一秒或一两秒后写下，稍等一下再扫一遍
        api.later(2500, () => {
          if (!disposed) scanLogs()
        })
      } catch (error) {
        log.warn(`生图发送医生：记录发送动作失败：${error?.message || error}`)
      }
    })

    api.on('onebot/state', (state) => {
      if (state) runtimeGateway = String(state)
    })

    api.every(20 * 1000, () => {
      if (disposed || cfg().enabled === false) return
      scanLogs()
      // 记录太久没落盘就顺手清一下旧动作
      if (Date.now() - lastPersistAt > 10 * 60 * 1000) saveState()
    }, 'image-send-doctor-scan')

    api.context(({ chat } = {}) => {
      try {
        if (!chat || chat.kind === 'system') return ''
        if (typeof api.isOwner === 'function' && !api.isOwner(chat.userId)) return ''
        return maybeHint()
      } catch (error) {
        return ''
      }
    })

    api.rule(() => '你能查生图为什么没发到 QQ：主人说「图没收到 / 怎么没发出来 / 刚才画好了吗」或你拿不准那张图有没有发出去时，用 image_send_doctor 查。它读本地日志和网关状态，不会发消息也不会重画。')

    api.command({
      name: '图诊',
      aliases: ['生图体检', 'imagecheck'],
      desc: '查她画的图卡在哪：生成失败、没发、发送报错还是网关断了。参数可写回看分钟数，例如「图诊 60」',
      run: async (arg) => {
        try {
          if (cfg().enabled === false) return '生图发送医生关着呢（面板里可以打开）。'
          const m = String(arg || '').match(/\d+/)
          const report = makeReport(m ? Number(m[0]) : undefined)
          return renderText(report)
        } catch (error) {
          log.warn(`图诊失败：${error?.message || error}`)
          return `图诊没跑起来：${error?.message || error}`
        }
      },
    })

    api.tool(({ chat, sessionId } = {}) => {
      if (!chat || chat.kind === 'system') return []
      // 只给主人用：这一轮说话的人必须全是主人
      const allOwner = api.core?.hub?.turnSendersAllOwner?.(sessionId)
      if (!allOwner && !api.isOwner?.(chat.userId)) return []
      return api.defineTool({
        name: 'image_send_doctor',
        description: '排查她画的图为什么没发到 QQ：读 Aurabot 生图/发送日志和 QQ 网关状态，判断是生成失败、存盘没发、发送报错、被拦下、网关没连还是结果不确定，并给下一步。主人说图没收到、怎么没发出来、刚才画好了吗，或你重画前拿不准，先调用它。',
        properties: {
          minutes: { type: 'number', description: '回看多少分钟（1–1440），不写就按模块设置（默认 30）' },
        },
        execute: async ({ minutes } = {}) => {
          try {
            if (cfg().enabled === false) return { ok: false, message: '生图发送医生关着呢，在面板里打开再用。' }
            const report = makeReport(minutes != null ? Number(minutes) : undefined)
            return { ok: true, message: renderText(report) }
          } catch (error) {
            return { ok: false, message: `图诊没跑起来：${error?.message || error}` }
          }
        },
      })
    })

    api.route(
      '/report',
      async (req) => {
        try {
          const q = api.core?.http?.query?.(req) || {}
          const report = makeReport(q.minutes != null && q.minutes !== '' ? Number(q.minutes) : undefined)
          report.tips = '只读本机日志与网关状态；「发送动作」来自 send 事件的图片消息，日志里看不到 QQ 客户端是否真的收到。'
          return {
            ok: true,
            report,
            dirs: { base, logsDir, days: logDays(logsDir).slice(-7), windowMinutes: report.minutes },
            tips: report.tips,
          }
        } catch (error) {
          return { ok: false, message: String(error?.message || error) }
        }
      },
      { access: 'panel' },
    )

    api.route(
      '/clear',
      async () => {
        attempts = []
        lastHintAt = 0
        saveState()
        return { ok: true }
      },
      { access: 'panel' },
    )

    api.onDispose(() => {
      disposed = true
      saveState()
      events = []
      attempts = []
    })

    log.info(`生图发送医生已就绪：日志目录 ${logsDir}`)
    return { buildReport: makeReport, rescan: scanLogs }
  },
}
