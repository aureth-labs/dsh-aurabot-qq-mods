// 睡眠唤醒（sleep-wake）—— 她睡着时主人找她，该醒就醒，醒来知道是什么事。
//
// 起因（主人的原话）：
//   「用户在她睡着时发来的消息被直接忽略，固定的七点作息也与用户实际起床时间不符。」
//
// 插件里 real-life 已有「按睡眠阶段概率叫醒」的机制：
//   浅睡 0.65 / 深睡 0.12 / REM 0.30 / 刚躺下 1.0
// 但有两个问题：
//   1. 叫不醒的消息进 missedWhileAsleep 队列后没人处理 —— 她醒来也不会提
//   2. 概率是纯随机，主人连发三条也可能全被吞
//
// 这个模块补三件事：
//   · 睡着时收到消息 → 按「紧急度 × 阶段」加权判断该不该叫醒（不是纯随机）
//   · 叫醒了 → 告诉她「刚才谁找你、说的是什么」，别让她一头雾水
//   · 醒来时 → 把睡着的漏掉的主动提一句
//
// 纯逻辑在 lib/wake.mjs，是纯函数，可单测。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import {
  GOODNIGHT_WORDS,
  URGENT_WORDS,
  dayKey,
  hourToClock,
  inferWakeHour,
  shouldReportOnWake,
  shouldWake,
  urgencyOf,
  wakePrompt,
} from './lib/wake.mjs'

export default {
  id: 'sleep-wake',
  name: '睡眠唤醒',
  version: '1.0.0',
  api: 1,
  description: '她睡着时主人找她，按紧急度判断该不该叫醒；叫醒后告诉她是谁找了、说了什么；醒来主动提漏掉的消息',

  defaults: {
    enabled: true,
    forceAfter: 3,
    reportOnWake: true,
    inferWakeTime: true,
    urgentBoost: true,
  },

  settings: [
    { key: 'enabled', label: '启用睡眠唤醒', type: 'switch', hint: '关掉后完全交给 real-life 自己的概率判定' },
    { key: 'forceAfter', label: '连发几条一定叫醒', type: 'number', min: 1, max: 10, hint: '默认 3。主人连着发够这个数就必定叫醒' },
    { key: 'reportOnWake', label: '醒来提一句睡着时谁找过', type: 'switch', hint: '默认开。只提主人找过的，不提群消息' },
    { key: 'inferWakeTime', label: '按主人实际作息推断起床时间', type: 'switch', hint: '默认开。看最近 7 天主人第一次说话的时间，不用固定七点' },
    { key: 'urgentBoost', label: '紧急词加权', type: 'switch', hint: '默认开。含「急」「救命」「在吗」这类词会更容易叫醒' },
  ],

  setup(api) {
    const log = api.log

    const file = () => join(api.dataDir(), 'wakes.jsonl')
    let cache = null

    function load() {
      if (cache) return cache
      const p = file()
      if (!existsSync(p)) { cache = []; return cache }
      const out = []
      try {
        for (const line of readFileSync(p, 'utf8').split('\n')) {
          const t = line.trim()
          if (!t) continue
          try { out.push(JSON.parse(t)) } catch {}
        }
      } catch (error) {
        log.warn?.(`睡眠唤醒：读取失败 ${error && error.message}`)
      }
      cache = out
      return cache
    }

    function save(list) {
      try {
        mkdirSync(api.dataDir(), { recursive: true })
        const p = file()
        const tmp = `${p}.tmp`
        const lines = list.map((r) => JSON.stringify(r)).join('\n')
        writeFileSync(tmp, lines ? lines + '\n' : '', 'utf8')
        renameSync(tmp, p)
        cache = list
      } catch (error) {
        log.warn?.(`睡眠唤醒：写入失败 ${error && error.message}`)
      }
    }

    function record(entry) {
      const list = load()
      list.push(entry)
      if (list.length > 500) list.splice(0, list.length - 500)
      save(list)
    }

    /** 从 real-life 拿当前睡眠状态。拿不到就当醒着。 */
    function sleepStateOf() {
      try {
        const rl = api.use('real-life')
        if (!rl || typeof rl.snapshot !== 'function') return null
        const snap = rl.snapshot()
        if (!snap) return null
        return {
          mode: String(snap.mode || ''),
          stage: String(snap.sleep?.stage?.stage || snap.sleep?.stage?.label || ''),
          sleptAt: Number(snap.sleep?.sleptAt) || 0,
          wakeHm: String(snap.sleep?.plannedWakeHm || snap.sleepSchedule?.wakeAt || ''),
          missed: Array.isArray(snap.missedWhileAsleep) ? snap.missedWhileAsleep : [],
        }
      } catch (error) {
        log.debug?.('睡眠唤醒：读不到 real-life 状态', error && error.message)
        return null
      }
    }

    /** 这个人在睡着期间已经漏了几条。 */
    function missedCountOf(missed, userId) {
      return (Array.isArray(missed) ? missed : []).filter((m) => String(m.userId) === String(userId)).length
    }

    // ---------- 核心：睡着时收到消息 ----------
    // 用 message 事件，在 real-life 之后跑（插件按注册顺序，real-life 是内置的先加载）
    api.on('message', async (msg) => {
      const s = api.settings()
      if (!s.enabled) return false
      if (!msg || !msg.chatId) return false

      const st = sleepStateOf()
      if (!st || st.mode !== 'asleep') return false

      // 群聊不处理（real-life 自己会静默，这里不插手）
      if (msg.kind === 'group') return false

      const text = String(msg.text || '')
      if (!text.trim()) return false

      const isOwner = Boolean(api.isOwner?.(msg.userId))
      const missedCount = missedCountOf(st.missed, msg.userId)
      const minutesAsleep = st.sleptAt ? Math.round((Date.now() - st.sleptAt) / 60000) : 0

      const urg = urgencyOf(text, {
        isOwner,
        missedCount,
        urgentHint: s.urgentBoost !== false && URGENT_WORDS.some((w) => text.includes(w)),
      })

      const verdict = shouldWake({
        stage: st.stage || 'light',
        urgency: urg.score,
        minutesAsleep,
        forceAfter: Number(s.forceAfter) || 3,
        missedCount,
      })

      record({
        at: Date.now(),
        day: dayKey(),
        chatId: String(msg.chatId),
        userId: String(msg.userId || ''),
        isOwner,
        text: text.slice(0, 200),
        stage: st.stage,
        minutesAsleep,
        urgency: urg.score,
        urgencyReasons: urg.reasons,
        chance: verdict.chance,
        wake: verdict.wake,
        wakeReason: verdict.reason,
      })

      if (!verdict.wake) {
        log.debug?.(`睡眠唤醒：${isOwner ? '主人' : '别人'}找，判不叫醒（${verdict.reason}）`)
        return false
      }

      // 叫醒：调 real-life 的唤醒接口
      log.info(`睡眠唤醒：叫醒她（${verdict.reason}，紧急度 ${Math.round(urg.score * 100)}%）`)
      try {
        const rl = api.use('real-life')
        if (rl && typeof rl.wakeUp === 'function') {
          await rl.wakeUp({ reason: '有人找' })
        } else if (rl && typeof rl.care === 'function') {
          await rl.care({ wake: true })
        }
      } catch (error) {
        log.warn?.(`睡眠唤醒：调唤醒接口失败 ${error && error.message}`)
      }

      // 告诉她刚才谁找了
      try {
        const missed = [
          ...st.missed.slice(-5),
          { userId: msg.userId, nickname: msg.nickname, text, at: Date.now(), isOwner },
        ]
        const prompt = wakePrompt({
          missed,
          stage: st.stage,
          ownerName: String(api.config()?.ownerName || '主人'),
        })
        await api.think(prompt, { title: '睡眠唤醒 · 刚才谁找了', timeoutMs: 60_000 })
      } catch (error) {
        log.debug?.('睡眠唤醒：生成唤醒上下文失败', error && error.message)
      }

      return false // 不接管消息，让 normal 流程继续处理这条
    })

    // 醒来检查用的状态（声明在 every 之前，避免 TDZ）
    let lastMode = ''
    let pendingReport = null

    // ---------- 醒来时主动提 ----------
    api.every(2 * 60_000, () => {
      const s = api.settings()
      if (!s.enabled || s.reportOnWake === false) return
      const st = sleepStateOf()
      if (!st) return
      // 只有「刚醒」才提：mode 从 asleep 变成 awake 的那一瞬间
      const wasAsleep = lastMode === 'asleep'
      const nowAwake = st.mode === 'awake'
      lastMode = st.mode
      if (!wasAsleep || !nowAwake) return

      const missed = st.missed || []
      const r = shouldReportOnWake(missed)
      if (!r.report) {
        log.debug?.(`睡眠唤醒：醒来但不用提（${r.reason}）`)
        return
      }
      log.info(`睡眠唤醒：她醒了，睡着时主人找过 ${r.count} 次，提一句`)
      // 记一笔，让她下次说话时能看到（走 context 注入）
      pendingReport = { at: Date.now(), items: r.items.slice(-3) }
    }, '睡眠唤醒 · 醒来检查')

    // ---------- 醒来后的上下文注入 ----------
    api.context(() => {
      if (!pendingReport) return ''
      const items = pendingReport.items || []
      if (!items.length) { pendingReport = null; return '' }
      // 只提一次，提完清掉
      const lines = items.map((m) => `- ${String(m.text || '').slice(0, 60)}`)
      pendingReport = null
      return `【你睡着的时候有人找过你】\n${lines.join('\n')}\n想提就自然说一句「刚醒看到」，不想提就别提。`
    })

    // ---------- 工具 ----------
    api.tool(({ chat }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'sleep_wake_status',
          description: '看自己现在是不是睡着、睡到哪个阶段、睡着时谁找过、叫醒概率多少。',
          properties: {},
          execute: async () => {
            const st = sleepStateOf()
            if (!st) return { ok: false, message: '读不到生理模块的状态（real-life 没开？）' }
            const missed = st.missed || []
            const lines = [
              `当前状态：${st.mode === 'asleep' ? `睡着（${st.stage || '未知阶段'}）` : '醒着'}`,
            ]
            if (st.mode === 'asleep') {
              if (st.sleptAt) lines.push(`已睡 ${Math.round((Date.now() - st.sleptAt) / 60000)} 分钟`)
              if (st.wakeHm) lines.push(`预计 ${st.wakeHm} 醒`)
              lines.push(missed.length ? `睡着时收到 ${missed.length} 条消息` : '睡着时没人找')
            }
            return { ok: true, message: lines.join('\n') }
          },
        }),
        api.defineTool({
          name: 'sleep_wake_history',
          description: '看最近几次睡着时谁找过、有没有被叫醒。',
          properties: { limit: { type: 'number', description: '几条，默认 10' } },
          execute: async ({ limit } = {}) => {
            const list = load()
            if (!list.length) return { ok: true, message: '还没有记录' }
            const n = Math.max(1, Math.min(30, Number(limit) || 10))
            const recent = [...list].reverse().slice(0, n)
            return {
              ok: true,
              message: recent.map((r) => {
                const t = new Date(r.at).toLocaleTimeString('zh-CN', { hour12: false })
                const who = r.isOwner ? '主人' : '别人'
                return `${t} ${who}：「${String(r.text).slice(0, 30)}」→ ${r.wake ? '叫醒了' : '没叫醒'}（${r.wakeReason}）`
              }).join('\n'),
            }
          },
        }),
      ]
    })

    // ---------- 规则 ----------
    api.rule(() => {
      if (!api.settings().enabled) return ''
      return [
        '你睡着的时候如果有人找，可能会被叫醒。被叫醒时你会知道是谁找了、说了什么。',
        '别提「未读消息」「消息队列」这种词。就说你刚醒。',
        '如果是主人只是道别，不会叫醒你，别装睡也别怪谁。',
      ].join('\n')
    })

    // ---------- 命令 ----------
    api.command({
      name: '睡眠',
      aliases: ['sleep', '睡着'],
      desc: '看睡眠状态和睡着时谁找过：/睡眠；/睡眠 历史 看最近记录',
      run: async (arg) => {
        if (!api.settings().enabled) return '睡眠唤醒是关的'
        const raw = String(arg || '').trim()
        if (raw === '历史' || raw === 'history') {
          const list = load()
          if (!list.length) return '还没有记录'
          return [...list].reverse().slice(0, 10).map((r) => {
            const t = new Date(r.at).toLocaleTimeString('zh-CN', { hour12: false })
            return `${t} ${r.isOwner ? '主人' : '别人'}：${r.wake ? '叫醒了' : '没叫醒'}（${r.wakeReason}）`
          }).join('\n')
        }
        const st = sleepStateOf()
        if (!st) return '读不到生理模块状态'
        const lines = [`状态：${st.mode === 'asleep' ? `睡着（${st.stage}）` : '醒着'}`]
        if (st.mode === 'asleep') {
          if (st.sleptAt) lines.push(`已睡 ${Math.round((Date.now() - st.sleptAt) / 60000)} 分钟`)
          if (st.wakeHm) lines.push(`预计 ${st.wakeHm} 醒`)
          lines.push(`睡着时收到 ${(st.missed || []).length} 条`)
        }
        return lines.join('\n')
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const st = sleepStateOf()
      const list = load()
      const today = list.filter((r) => r.day === dayKey())
      return {
        ok: true,
        enabled: api.settings().enabled,
        mode: st?.mode || 'unknown',
        stage: st?.stage || '',
        wakeHm: st?.wakeHm || '',
        missedCount: (st?.missed || []).length,
        todayTotal: today.length,
        todayWoken: today.filter((r) => r.wake).length,
      }
    })

    api.route('/history', async (req) => {
      const url = String(req?.url || '')
      const n = Number(new URLSearchParams(url.split('?')[1] || '').get('n')) || 20
      return { ok: true, list: [...load()].reverse().slice(0, n) }
    })

    api.route('/infer-wake', async () => {
      // 从聊天流水推断主人实际起床时间
      try {
        const hub = api.core?.hub
        const ownerQQ = String(api.config()?.ownerQQ || '')
        const msgs = []
        for (const day of (typeof hub?.chatLogDays === 'function' ? hub.chatLogDays() : []).slice(-7)) {
          const log = typeof hub.chatLogOf === 'function' ? hub.chatLogOf(day) : null
          for (const m of Array.isArray(log) ? log : []) {
            msgs.push({ at: Number(m.t) || 0, isOwner: String(m.uid) === ownerQQ })
          }
        }
        const r = inferWakeHour(msgs, { days: 7 })
        if (!r) return { ok: false, message: '样本不够（至少要 2 天的主人来话记录）' }
        return { ok: true, hour: r.hour, clock: hourToClock(r.hour), sampleCount: r.sampleCount }
      } catch (error) {
        return { ok: false, message: `推断失败：${error && error.message ? error.message : error}` }
      }
    })

    log.info(`睡眠唤醒启动：连发 ${api.settings().forceAfter} 条必叫醒，醒来${api.settings().reportOnWake !== false ? '会' : '不会'}提`)

    return {
      status: sleepStateOf,
      history: () => [...load()].reverse(),
      inferWake: () => {
        const hub = api.core?.hub
        const ownerQQ = String(api.config()?.ownerQQ || '')
        const msgs = []
        for (const day of (typeof hub?.chatLogDays === 'function' ? hub.chatLogDays() : []).slice(-7)) {
          const l = typeof hub.chatLogOf === 'function' ? hub.chatLogOf(day) : null
          for (const m of Array.isArray(l) ? l : []) msgs.push({ at: Number(m.t) || 0, isOwner: String(m.uid) === ownerQQ })
        }
        return inferWakeHour(msgs, { days: 7 })
      },
    }
  },
}
