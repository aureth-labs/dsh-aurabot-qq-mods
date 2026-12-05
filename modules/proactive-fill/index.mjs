// 主动补一句（proactive-fill）—— 目的引擎判了沉默，她再自己判断一次要不要说。
//
// 起因（主人的原话）：
//   「不会主动按照意思发消息，只有被叫到才回，像个被动应答的机器人。」
//
// 查了 purpose 引擎的状态，连续三天 lastOutcome = silent。根因在它的提示词里：
//   「如果翻完这些真的没有想说的，不要硬发：写【目的】无、【状态】跳过，然后结束回合。」
// 模型很听话，天天跳过。
//
// 所以这个模块不重写引擎，而是在它沉默之后补一句：
//   · purpose 问「有没有一个明确目的」→ 门槛高
//   · 这个模块问「有没有话可说」→ 门槛低
//
// 它自己算什么时候能补（冷场多久、两条间隔、每日上限、安静时段），
// 然后让她从「接上次的话 / 最近在看的 / 想起的 / 在干什么 / 突然想到的问题」里挑一个说。
//
// 纯逻辑在 lib/judge.mjs，是纯函数，可单测。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_DAILY,
  DEFAULT_IDLE_MS,
  MIN_GAP_MS,
  dayKey,
  fmtDur,
  gapForSend,
  looksProactive,
  parseSpeak,
  shouldSpeak,
  speakPrompt,
  splitForSend,
} from './lib/judge.mjs'

export default {
  id: 'proactive-fill',
  name: '主动补一句',
  version: '1.0.0',
  api: 1,
  description: '目的引擎判沉默后，用更宽的标准再判断一次要不要主动说话；自带冷场判定、间隔、每日上限和安静时段',

  defaults: {
    enabled: true,
    daily: 3,
    idleMinutes: 120,
    minGapMinutes: 90,
    awakeFrom: -1,
    awakeTo: -1,
    useRecentTopics: true,
    useLastOwnerText: true,
  },

  settings: [
    { key: 'enabled', label: '启用主动补一句', type: 'switch', hint: '关掉后完全不主动' },
    { key: 'daily', label: '一天最多补几条', type: 'number', min: 0, max: 20, hint: '默认 3。0 = 不补' },
    { key: 'idleMinutes', label: '多久没聊算冷场（分钟）', type: 'number', min: 30, max: 1440, hint: '默认 120。正在聊天时不插嘴' },
    { key: 'minGapMinutes', label: '两条之间至少隔多久（分钟）', type: 'number', min: 10, max: 720, hint: '默认 90' },
    { key: 'awakeFrom', label: '醒着从几点开始', type: 'number', min: -1, max: 24, hint: '默认 -1 = 跟「主动搭话」页一致' },
    { key: 'awakeTo', label: '醒着到几点结束', type: 'number', min: -1, max: 24, hint: '默认 -1 = 跟「主动搭话」页一致。24 表示醒到午夜' },
    { key: 'useRecentTopics', label: '参考她最近在看的', type: 'switch', hint: '默认开。从热榜/读过的内容里挑话头' },
    { key: 'useLastOwnerText', label: '接主人上次说的话', type: 'switch', hint: '默认开。这是最自然的话头' },
  ],

  setup(api) {
    const log = api.log

    const file = () => join(api.dataDir(), 'says.jsonl')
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
        log.warn?.(`主动补一句：读取失败 ${error && error.message}`)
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
        log.warn?.(`主动补一句：写入失败 ${error && error.message}`)
      }
    }

    function record(entry) {
      const list = load()
      list.push(entry)
      if (list.length > 1000) list.splice(0, list.length - 1000)
      save(list)
    }

    function countToday() {
      const today = dayKey()
      return load().filter((r) => r.day === today && r.sent).length
    }

    function lastSentAt() {
      const list = load().filter((r) => r.sent)
      return list.length ? Number(list[list.length - 1].at) || 0 : 0
    }

    /** 醒着窗口：设置填了就用，-1 就跟主动搭话页一致。 */
    function awakeWindow() {
      const s = api.settings()
      const cfg = api.config() || {}
      const su = cfg.speakUp || {}
      const pick = (own, inherited, fallback) => {
        const n = Number(own)
        if (Number.isFinite(n) && n >= 0) return n
        const m = Number(inherited)
        return Number.isFinite(m) && m >= 0 ? m : fallback
      }
      return {
        awakeFrom: pick(s.awakeFrom, su.awakeFrom, 8),
        awakeTo: pick(s.awakeTo, su.awakeTo, 23),
      }
    }

    /** 收集话头素材。全部只读，拿不到就当没有。 */
    function gatherMaterial() {
      const s = api.settings()
      const out = { lastOwnerText: '', recentTopics: [], memories: [], idleText: '' }

      try {
        const hub = api.core?.hub
        if (hub) {
          const lastChatAt = Number(hub.lastChatAt) || 0
          if (lastChatAt) out.idleText = fmtDur(Date.now() - lastChatAt)
        }
      } catch {}

      // 主人上次说的话
      if (s.useLastOwnerText !== false) {
        try {
          const ownerQQ = String(api.config()?.ownerQQ || '')
          if (ownerQQ) {
            const hub = api.core?.hub
            const recent = typeof hub?.recentMessagesOf === 'function' ? hub.recentMessagesOf(`private:${ownerQQ}`, 8) : []
            const lastUser = [...recent].reverse().find((m) => m && (m.who === 'user' || m.who === 'owner'))
            if (lastUser && lastUser.text) out.lastOwnerText = String(lastUser.text).slice(0, 80)
          }
        } catch (error) {
          log.debug?.('主动补一句：拿不到主人上次的话', error && error.message)
        }
      }

      // 最近在看的（tophub / real-read / link-vault）
      if (s.useRecentTopics !== false) {
        try {
          const rr = api.use('real-read')
          if (rr && typeof rr.history === 'function') {
            const h = rr.history() || []
            for (const r of h.slice(0, 3)) if (r?.title) out.recentTopics.push(String(r.title).slice(0, 40))
          }
        } catch {}
        try {
          const lv = api.use('link-vault')
          if (lv && typeof lv.list === 'function') {
            const h = (lv.list() || []).slice(-3).reverse()
            for (const r of h) if (r?.title) out.recentTopics.push(String(r.title).slice(0, 40))
          }
        } catch {}
      }

      // 记忆里的事
      try {
        const mem = api.use('memory')
        if (mem && typeof mem.recentEvents === 'function') {
          const ev = mem.recentEvents(24, 2) || []
          for (const e of ev) if (e?.text) out.memories.push(String(e.text).slice(0, 50))
        }
      } catch {}

      return out
    }

    /** 核心：试一次主动说话。 */
    async function trySpeak({ force = false } = {}) {
      const s = api.settings()
      const cfg = api.config() || {}
      if (!s.enabled) return { ok: false, reason: '主动补一句是关的' }

      const hub = api.core?.hub || {}
      const ownerQQ = String(cfg.ownerQQ || '')
      if (!ownerQQ) return { ok: false, reason: '没配主人 QQ' }

      // purpose 这一轮是不是判了沉默
      let purposeSilent = false
      try {
        const p = api.use('purpose')
        const st = p && typeof p.state === 'function' ? p.state() : null
        purposeSilent = String(st?.lastOutcome || '') === 'silent'
      } catch {}

      const { awakeFrom, awakeTo } = awakeWindow()
      let muted = false
      try { muted = Boolean(api.core?.mutes?.muted?.(`private:${ownerQQ}`)) } catch {}

      const gate = shouldSpeak({
        now: Date.now(),
        lastChatAt: Number(hub.lastChatAt) || 0,
        lastOwnerChatAt: Number(hub.lastOwnerChatAt) || 0,
        lastProactiveAt: lastSentAt(),
        countToday: countToday(),
        daily: Number(s.daily) || DEFAULT_DAILY,
        idleMs: (Number(s.idleMinutes) || 120) * 60_000,
        minGapMs: (Number(s.minGapMinutes) || 90) * 60_000,
        awakeFrom,
        awakeTo,
        muted,
        enabled: cfg.enabled !== false,
        purposeSilent,
      })

      if (!gate.ok && !force) {
        return { ok: false, reason: gate.reason, nextAt: gate.nextAt || 0 }
      }

      // 生成
      const mat = gatherMaterial()
      const prompt = speakPrompt({
        ownerName: String(cfg.ownerName || '主人'),
        idleText: mat.idleText,
        lastOwnerText: mat.lastOwnerText,
        recentTopics: mat.recentTopics,
        memories: mat.memories,
        now: Date.now(),
      })

      let raw = ''
      try {
        raw = await api.think(prompt, { title: '主动补一句', timeoutMs: 90_000 })
      } catch (error) {
        log.warn?.(`主动补一句：生成失败 ${error && error.message}`)
        return { ok: false, reason: `生成失败：${error && error.message ? error.message : error}` }
      }

      const parsed = parseSpeak(raw)
      if (!parsed.speak) {
        record({ at: Date.now(), day: dayKey(), sent: false, reason: '模型选择不说', raw: String(raw || '').slice(0, 200) })
        return { ok: false, reason: '模型这次选择不说' }
      }

      const quality = looksProactive(parsed.text)
      if (!quality.ok) {
        record({ at: Date.now(), day: dayKey(), sent: false, reason: `不合格：${quality.reason}`, text: parsed.text })
        return { ok: false, reason: `生成的话不合格：${quality.reason}` }
      }

      // 发出去
      try {
        // 拆段 + 段间隔：真人不会一次甩两百字，而且 8 秒连发三条长私聊
        // 被腾讯静默风控过一次（2026-12-04 19:23，网关全返回成功但对方没收到）。
        const parts = splitForSend(parsed.text, { maxChars: 60, maxParts: 3 })
        let sentAny = false
        const sentTexts = []
        for (let i = 0; i < parts.length; i++) {
          if (i > 0) await sleep(gapForSend(i))
          const r = await hub.deliver?.(`private:${ownerQQ}`, parts[i], {
            userText: '【系统提醒，不是主人说的话】（她主动补的一句）',
          })
          const ok = Boolean(r && typeof r === 'object' && String(r.sent || '').trim())
          if (ok) { sentAny = true; sentTexts.push(parts[i]) }
        }
        record({
          at: Date.now(),
          day: dayKey(),
          sent: sentAny,
          text: parsed.text,
          parts: sentTexts,
          material: { topics: mat.recentTopics.slice(0, 2), lastOwner: mat.lastOwnerText.slice(0, 40) },
        })
        if (!sentAny) return { ok: false, reason: '投递没成功（可能被总开关或试运行拦了）' }
        log.info(`主动补一句：发了 ${sentTexts.length} 段「${parsed.text.slice(0, 30)}」`)
        return { ok: true, text: parsed.text }
      } catch (error) {
        record({ at: Date.now(), day: dayKey(), sent: false, reason: `投递失败：${error && error.message}`, text: parsed.text })
        return { ok: false, reason: `投递失败：${error && error.message ? error.message : error}` }
      }
    }

    /** 睡一会儿（拆段发送之间用）。 */
    function sleep(ms) {
      return new Promise((resolve) => {
        const t = setTimeout(resolve, Math.max(0, Number(ms) || 0))
        t.unref?.()
      })
    }

    // ---------- 定时尝试 ----------
    // 每 10 分钟看一次：条件满足就补一句。比 purpose 的节奏密，但有自己的闸门。
    api.every(10 * 60_000, async () => {
      if (!api.settings().enabled) return
      try {
        const r = await trySpeak()
        if (!r.ok && r.reason) log.debug?.(`主动补一句：跳过 —— ${r.reason}`)
      } catch (error) {
        log.warn?.(`主动补一句：定时任务出错 ${error && error.message}`)
      }
    }, '主动补一句')

    // 启动后先看一眼（不立刻发，只是让状态早点对齐）
    api.later(30_000, () => {
      if (!api.settings().enabled) return
      log.info(`主动补一句：今天已补 ${countToday()} 条，上限 ${api.settings().daily} 条`)
    })

    // ---------- 工具 ----------
    api.tool(({ chat }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'proactive_say',
          description: '现在主动说一句话（不等被叫）。想找主人说话但还没开口时用。',
          properties: {
            force: { type: 'boolean', description: '跳过冷场/间隔判定，立刻说（一般不用）' },
          },
          execute: async ({ force } = {}) => {
            const r = await trySpeak({ force: force === true })
            return { ok: r.ok, message: r.ok ? `说了：「${r.text}」` : `没说：${r.reason}` }
          },
        }),
        api.defineTool({
          name: 'proactive_status',
          description: '看今天主动说了几条、下次大概什么时候能说、现在卡在哪。',
          properties: {},
          execute: async () => {
            const s = api.settings()
            const cfg = api.config() || {}
            const hub = api.core?.hub || {}
            const { awakeFrom, awakeTo } = awakeWindow()
            const gate = shouldSpeak({
              now: Date.now(),
              lastChatAt: Number(hub.lastChatAt) || 0,
              lastOwnerChatAt: Number(hub.lastOwnerChatAt) || 0,
              lastProactiveAt: lastSentAt(),
              countToday: countToday(),
              daily: Number(s.daily) || DEFAULT_DAILY,
              idleMs: (Number(s.idleMinutes) || 120) * 60_000,
              minGapMs: (Number(s.minGapMinutes) || 90) * 60_000,
              awakeFrom,
              awakeTo,
              muted: false,
              enabled: cfg.enabled !== false,
              purposeSilent: false,
            })
            const lines = [
              `今天主动说了 ${countToday()} 条（上限 ${s.daily} 条）`,
              gate.ok ? '现在可以说了' : `现在说不了：${gate.reason}`,
            ]
            if (gate.nextAt) {
              const mins = Math.max(1, Math.round((gate.nextAt - Date.now()) / 60_000))
              lines.push(`大概 ${fmtDur(mins * 60_000)}后可以`)
            }
            return { ok: true, message: lines.join('\n') }
          },
        }),
      ]
    })

    // ---------- 规则 ----------
    api.rule(() => {
      if (!api.settings().enabled) return ''
      return [
        '你可以主动找主人说话，不用等他先开口。',
        '想说什么就说什么：接着他上次的话、你最近在看的、你正在干的事、突然想到的问题。',
        '别说「在吗」「忙吗」「打扰一下」这种开场，直接说事。',
        '不用每次都找一个「值得说的目的」——有点话就可以说。',
      ].join('\n')
    })

    // ---------- 命令 ----------
    api.command({
      name: '说',
      aliases: ['say', '主动'],
      desc: '现在主动说一句：/说；/说 状态 看今天说了几条',
      run: async (arg) => {
        if (!api.settings().enabled) return '主动补一句是关的'
        const raw = String(arg || '').trim()
        if (raw === '状态' || raw === 'status') {
          const s = api.settings()
          const hub = api.core?.hub || {}
          const { awakeFrom, awakeTo } = awakeWindow()
          const gate = shouldSpeak({
            now: Date.now(),
            lastChatAt: Number(hub.lastChatAt) || 0,
            lastOwnerChatAt: Number(hub.lastOwnerChatAt) || 0,
            lastProactiveAt: lastSentAt(),
            countToday: countToday(),
            daily: Number(s.daily) || DEFAULT_DAILY,
            idleMs: (Number(s.idleMinutes) || 120) * 60_000,
            minGapMs: (Number(s.minGapMinutes) || 90) * 60_000,
            awakeFrom,
            awakeTo,
            muted: false,
            enabled: (api.config() || {}).enabled !== false,
            purposeSilent: false,
          })
          return [
            `今天主动说了 ${countToday()} 条（上限 ${s.daily} 条）`,
            gate.ok ? '现在可以说了' : `现在说不了：${gate.reason}`,
          ].join('\n')
        }
        const r = await trySpeak({ force: raw === '现在' })
        return r.ok ? `说了：「${r.text}」` : `没说：${r.reason}`
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const s = api.settings()
      const hub = api.core?.hub || {}
      const { awakeFrom, awakeTo } = awakeWindow()
      const gate = shouldSpeak({
        now: Date.now(),
        lastChatAt: Number(hub.lastChatAt) || 0,
        lastOwnerChatAt: Number(hub.lastOwnerChatAt) || 0,
        lastProactiveAt: lastSentAt(),
        countToday: countToday(),
        daily: Number(s.daily) || DEFAULT_DAILY,
        idleMs: (Number(s.idleMinutes) || 120) * 60_000,
        minGapMs: (Number(s.minGapMinutes) || 90) * 60_000,
        awakeFrom,
        awakeTo,
        muted: false,
        enabled: (api.config() || {}).enabled !== false,
        purposeSilent: false,
      })
      return {
        ok: true,
        enabled: s.enabled,
        todayCount: countToday(),
        daily: Number(s.daily) || DEFAULT_DAILY,
        canSpeak: gate.ok,
        reason: gate.reason,
        nextAt: gate.nextAt || 0,
        lastSentAt: lastSentAt(),
      }
    })

    api.route('/history', async (req) => {
      const url = String(req?.url || '')
      const n = Number(new URLSearchParams(url.split('?')[1] || '').get('n')) || 20
      return { ok: true, list: [...load()].reverse().slice(0, n) }
    })

    api.route('/say', async () => {
      const r = await trySpeak({ force: true })
      return { ok: r.ok, message: r.ok ? r.text : r.reason }
    })

    log.info(`主动补一句启动：每天最多 ${api.settings().daily} 条，冷场 ${api.settings().idleMinutes} 分钟，间隔 ${api.settings().minGapMinutes} 分钟`)

    return {
      trySpeak,
      status: () => ({ todayCount: countToday(), daily: Number(api.settings().daily) || DEFAULT_DAILY }),
      history: () => [...load()].reverse(),
    }
  },
}
