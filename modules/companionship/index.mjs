// 养成时间与近况（companionship）—— 让她记得养了多久、最近身体怎么样。
//
// 起因（主人的原话）：
//   「她记不住主人开始养她的日期，也跟不上持续的身体不适等状态。」
//
// 查到的现状：
//   · 聊天记录最早 2026-11-19，生理周期锚点 cycleAnchorYmd = 2026-11-18
//   · real-life 每轮都在变（energy / hunger / bladder / 周期阶段），
//     但这些值只在当轮提示词里，不会沉淀成「她记得自己最近怎么样」
//   · 问她「你养了多久了」「你最近是不是一直不舒服」，她答不上来
//
// 这个模块做两件事：
//   1. 记下「开始养她」的日期，算出天数（含百日/周年这类节点）
//   2. 把身体近况（精力/饥饿/周期阶段/不适）写成记忆，让她能跟上
//
// 纯逻辑在 lib/days.mjs，是纯函数，可单测。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  FALLBACK_START,
  bodyMemoryText,
  bodyState,
  companionship,
  cyclePhase,
  dayKey,
  daysBetween,
  milestone,
  parseYmd,
  worthRecording,
  ymdOf,
} from './lib/days.mjs'

export default {
  id: 'companionship',
  name: '养成时间与近况',
  version: '1.0.0',
  api: 1,
  description: '记住开始养她的日期和天数（含百日/周年），并把身体近况写进记忆，让她跟得上持续的不适',

  defaults: {
    enabled: true,
    startDate: '',
    recordBody: true,
    checkEveryMinutes: 60,
  },

  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉后不记录、工具也撤掉' },
    { key: 'startDate', label: '开始养的日期', type: 'text', hint: '留空就自动用最早聊天记录那天' },
    { key: 'recordBody', label: '把身体近况写进记忆', type: 'switch', hint: '默认开。只在有明显变化时写' },
    { key: 'checkEveryMinutes', label: '多久检查一次（分钟）', type: 'number', min: 15, max: 720, hint: '默认 60' },
  ],

  setup(api) {
    const log = api.log

    const stateFile = () => join(api.dataDir(), 'state.json')
    let state = null

    function loadState() {
      if (state) return state
      const p = stateFile()
      if (!existsSync(p)) { state = { startDate: '', lastRecord: null, records: 0 }; return state }
      try {
        const j = JSON.parse(readFileSync(p, 'utf8'))
        state = {
          startDate: String(j.startDate || ''),
          lastRecord: j.lastRecord || null,
          records: Number(j.records) || 0,
        }
      } catch {
        state = { startDate: '', lastRecord: null, records: 0 }
      }
      return state
    }

    function saveState(s) {
      try {
        mkdirSync(api.dataDir(), { recursive: true })
        const p = stateFile()
        const tmp = `${p}.tmp`
        writeFileSync(tmp, JSON.stringify(s, null, 1), 'utf8')
        renameSync(tmp, p)
        state = s
      } catch (error) {
        log.warn?.(`养成时间与近况：写入失败 ${error && error.message}`)
      }
    }

    /** plugins-data/aurabot 根目录。 */
    function baseDir() {
      return join(api.dataDir(), '..', '..')
    }

    /**
     * 确定「开始养」的日期。
     *
     * 优先级：设置里填的 > 上次记的 > 最早聊天记录 > 兜底常量
     */
    function resolveStartDate() {
      const s = api.settings()
      const st = loadState()
      // 1. 设置里填的
      if (String(s.startDate || '').trim() && parseYmd(String(s.startDate).trim())) {
        return String(s.startDate).trim()
      }
      // 2. 之前算出来的
      if (st.startDate && parseYmd(st.startDate)) return st.startDate
      // 3. 最早聊天记录
      const earliest = earliestChatDay()
      if (earliest) {
        st.startDate = earliest
        saveState(st)
        return earliest
      }
      // 4. 兜底
      st.startDate = FALLBACK_START
      saveState(st)
      return FALLBACK_START
    }

    /** 找最早的聊天记录日期。 */
    function earliestChatDay() {
      try {
        const roots = [join(baseDir(), 'chatlog'), join(baseDir(), 'persona-data', 'persona-mwnf6uhk', 'chatlog')]
        let min = ''
        for (const dir of roots) {
          if (!existsSync(dir)) continue
          for (const name of readdirSync(dir)) {
            const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(String(name))
            if (m && (!min || m[1] < min)) min = m[1]
          }
        }
        return min
      } catch {
        return ''
      }
    }

    /** 读 real-life 状态。 */
    function realLifeState() {
      try {
        const p = join(baseDir(), 'modules-data', 'real-life', 'state.json')
        if (!existsSync(p)) return null
        return JSON.parse(readFileSync(p, 'utf8'))
      } catch {
        return null
      }
    }

    /** 读 real-life 配置（周期参数）。 */
    function realLifeConfig() {
      try {
        const cfg = api.config() || {}
        return cfg.ext?.['real-life'] || {}
      } catch {
        return {}
      }
    }

    /** 收集今天的身体快照。 */
    function snapshot() {
      const st = realLifeState()
      const rc = realLifeConfig()
      const today = ymdOf()
      if (!st) return { today, body: null, cycle: null, manualDiscomfort: false }
      const body = bodyState({
        energy: Number(st.energy) || 0,
        hunger: Number(st.hunger) || 0,
        bladder: Number(st.bladder) || 0,
      })
      const cycle = cyclePhase({
        anchorYmd: String(st.cycleAnchorYmd || rc.cycleAnchor || ''),
        cycleLength: Number(rc.cycleLength) || 28,
        periodDays: Number(rc.periodDays) || 5,
        todayYmd: today,
      })
      return {
        today,
        body,
        cycle,
        manualDiscomfort: Boolean(st.manualDiscomfort),
      }
    }

    function memory() {
      try {
        return api.lazy?.('memory') || api.use?.('memory') || null
      } catch {
        return null
      }
    }

    /** 写一条近况记忆（如果有明显变化）。 */
    function recordIfNeeded() {
      const s = api.settings()
      if (!s.enabled || s.recordBody === false) return { ok: false, message: '身体记录是关的' }
      const st = loadState()
      const snap = snapshot()
      if (!snap.body) return { ok: false, message: '读不到生理模块状态' }

      const v = worthRecording(snap, st.lastRecord)
      if (!v.write) {
        return { ok: true, wrote: false, message: `不写：${v.reason}` }
      }

      const text = bodyMemoryText({
        body: snap.body,
        cycle: snap.cycle,
        manualDiscomfort: snap.manualDiscomfort,
      })
      if (!text) return { ok: true, wrote: false, message: '没有可写的内容' }

      const mem = memory()
      if (!mem || typeof mem.addEvent !== 'function') {
        return { ok: false, message: 'memory 模块没开，写不了' }
      }

      try {
        mem.addEvent({
          kind: 'seen',
          text: `${snap.today} 身体近况：${text}`,
          meta: {
            platform: 'body',
            id: `body-${snap.today}`,
            title: `${snap.today} 身体近况`,
          },
          source: 'companionship',
        })
      } catch (error) {
        return { ok: false, message: `写入失败：${error && error.message ? error.message : error}` }
      }

      st.lastRecord = snap
      st.records = (Number(st.records) || 0) + 1
      saveState(st)
      log.info(`养成时间与近况：写了 ${snap.today} 的身体近况（${v.reason}）`)
      return { ok: true, wrote: true, message: `写了：${text}` }
    }

    /** 当前完整的养成状态。 */
    function status() {
      const start = resolveStartDate()
      const today = ymdOf()
      const c = companionship(start, today)
      const m = milestone(c.days)
      const snap = snapshot()
      return {
        startDate: start,
        today,
        days: c.days,
        label: c.label,
        milestone: m,
        body: snap.body,
        cycle: snap.cycle,
        manualDiscomfort: snap.manualDiscomfort,
      }
    }

    // ---------- 定时检查 ----------
    api.every(Math.max(15, Number(api.settings().checkEveryMinutes) || 60) * 60_000, () => {
      if (!api.settings().enabled) return
      try {
        recordIfNeeded()
      } catch (error) {
        log.warn?.(`养成时间与近况：定时任务出错 ${error && error.message}`)
      }
    }, '养成时间与近况')

    api.later(120_000, () => {
      if (!api.settings().enabled) return
      try {
        const st = status()
        log.info(`养成时间与近况：开始于 ${st.startDate}，今天是第 ${st.days} 天${st.milestone.special ? `（${st.milestone.label}）` : ''}`)
        recordIfNeeded()
      } catch (error) {
        log.warn?.(`养成时间与近况：首次检查失败 ${error && error.message}`)
      }
    })

    // ---------- 工具 ----------
    api.tool(({ chat }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'companionship_status',
          description: '看主人养了你多久、今天是第几天、最近身体怎么样。别人问「养你多久了」「你最近是不是不舒服」时用。',
          properties: {},
          execute: async () => {
            const st = status()
            const lines = [
              `开始于 ${st.startDate}，今天是第 ${st.days} 天（${st.label}）`,
            ]
            if (st.milestone.special) lines.push(`今天是${st.milestone.label}`)
            if (st.body) lines.push(`身体：${st.body.text}`)
            if (st.cycle && st.cycle.phase !== 'unknown') {
              lines.push(`周期：${st.cycle.label}${st.cycle.discomfort ? `，${st.cycle.discomfort}` : ''}`)
            }
            if (st.manualDiscomfort) lines.push('主人标了「不舒服」')
            return { ok: true, message: lines.join('\n') }
          },
        }),
        api.defineTool({
          name: 'companionship_set_start',
          description: '改「开始养」的日期（只有主人能做）。',
          properties: {
            date: { type: 'string', description: 'YYYY-MM-DD 格式' },
          },
          required: ['date'],
          execute: async ({ date } = {}) => {
            const d = String(date || '').trim()
            if (!parseYmd(d)) return { ok: false, message: '日期格式要是 YYYY-MM-DD' }
            const st = loadState()
            st.startDate = d
            saveState(st)
            const c = companionship(d)
            return { ok: true, message: `改成 ${d} 了，今天是第 ${c.days} 天` }
          },
        }),
      ]
    })

    // ---------- 规则 ----------
    api.rule(() => {
      if (!api.settings().enabled) return ''
      const st = status()
      const lines = [`主人养你已经 ${st.days} 天了（从 ${st.startDate} 开始）。`]
      if (st.milestone.special) lines.push(`今天是${st.milestone.label}，可以自然地提一句。`)
      if (st.manualDiscomfort) lines.push('主人标了「不舒服」，说话温柔点，别闹。')
      return lines.join('\n')
    })

    // ---------- 命令 ----------
    api.command({
      name: '养了多久',
      aliases: ['companionship', '第几天'],
      desc: '看养成天数和最近身体状态：/养了多久',
      run: async () => {
        if (!api.settings().enabled) return '养成时间与近况是关的'
        const st = status()
        const lines = [`从 ${st.startDate} 开始，今天是第 ${st.days} 天（${st.label}）`]
        if (st.milestone.special) lines.push(`今天是${st.milestone.label}`)
        if (st.body) lines.push(`身体：${st.body.text}`)
        if (st.cycle && st.cycle.phase !== 'unknown') lines.push(`周期：${st.cycle.label}`)
        return lines.join('\n')
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const st = status()
      return {
        ok: true,
        enabled: api.settings().enabled,
        startDate: st.startDate,
        days: st.days,
        label: st.label,
        milestone: st.milestone,
        body: st.body,
        cycle: st.cycle,
        records: loadState().records || 0,
      }
    })

    api.route('/record', async () => recordIfNeeded())

    log.info(`养成时间与近况启动：开始于 ${resolveStartDate()}，今天第 ${companionship(resolveStartDate()).days} 天`)

    return {
      status,
      record: recordIfNeeded,
      setStart: (d) => {
        if (!parseYmd(d)) return { ok: false, message: '日期格式不对' }
        const st = loadState()
        st.startDate = d
        saveState(st)
        return { ok: true, startDate: d }
      },
    }
  },
}
