import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { extractClosingTurns, inspectSessionUsage, readZstdEvents } from './lib/session-inspect.mjs'

const HANDOFF_SOURCE_KIND = 'plugin:aurabot:workroom-handoff'
const DEFAULT_AUTONOMY_CONFIG = join(homedir(), '.dsh', 'autonomy', 'config.json')
const DEFAULT_SESSIONS_ROOT = join(homedir(), '.dsh', 'sessions')
const DEFAULT_AUTONOMY_API_BASE = 'http://127.0.0.1:3301'
const MAX_HANDOFF_CHARS = 3000

const shortTimeFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function formatShortTime(ts) {
  const n = Number(ts || 0)
  if (!n) return ''
  try {
    const parts = Object.fromEntries(shortTimeFmt.formatToParts(new Date(n)).map((p) => [p.type, p.value]))
    const hh = parts.hour === '24' ? '00' : parts.hour
    return `${parts.month}-${parts.day} ${hh}:${parts.minute}`
  } catch {
    return ''
  }
}

function getArchivedSet(dsh) {
  try {
    const reg = dsh?.workspaceRegistry || dsh?.get?.('workspaceRegistry')
    const ids = reg?.archivedSessionIds
    if (!ids) return new Set()
    return new Set([...ids].map((x) => String(x || '').trim()).filter(Boolean))
  } catch {
    return new Set()
  }
}

function formatK(tokens) {
  return `${(Number(tokens || 0) / 1000).toFixed(1)}k`
}

function formatIdle(ms) {
  const min = Math.max(0, ms / 60_000)
  if (min >= 60) return `${(min / 60).toFixed(1)}h`
  return `${Math.round(min)}m`
}

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function writeJsonAtomic(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, filePath)
}

function buildWorkroomHandoffText(filePath, c, assistantLabel = '助手') {
  if (!c.workroomSummary) return ''
  const events = readZstdEvents(filePath)
  const turns = extractClosingTurns(events, 8)
  if (!turns.length) return ''

  const blocks = turns.map((turn) => {
    const stamp = formatShortTime(turn.time)
    const head = stamp ? `[${stamp}]` : ''
    const body = []
    if (turn.user) {
      const label = turn.role === 'wake' ? '自主唤醒' : '主人'
      body.push(`${head ? `${head} ` : ''}${label}：${turn.user}`)
    }
    if (turn.assistant) {
      body.push(`${head && !turn.user ? `${head} ` : ''}${assistantLabel}：${turn.assistant}`)
    }
    return body.join('\n')
  }).filter(Boolean)

  if (!blocks.length) return ''

  const kept = []
  let used = 0
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]
    const sep = kept.length ? 2 : 0
    if (used + sep + block.length <= MAX_HANDOFF_CHARS) {
      kept.push(block)
      used += sep + block.length
    } else if (!kept.length) {
      kept.push(block.slice(-MAX_HANDOFF_CHARS))
      break
    } else {
      break
    }
  }
  return kept.reverse().join('\n\n')
}

async function fetchJson(url, options = {}, timeoutMs = 5000) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  return res.json()
}

/** @type {import('../aurabot').AurabotModule} */
export default {
  id: 'session-auto-rotate',
  name: '会话自动轮换',
  version: '1.0.0',
  api: 1,
  description: '监控全部活跃会话（QQ 私聊/群聊、后台系统会话与自主小房间）的上下文水位，超阈值且空闲后自动归档并换绑新会话；小房间换绑时直接衔接上一会话收尾原文（零模型调用）。',
  defaults: {
    enabled: true,
    thresholdTokens: 450000,
    idleMinutes: 30,
    checkIntervalMinutes: 5,
    includeSystem: true,
    includeWorkroom: true,
    workroomSummary: true,
    notifyOwner: true,
    autonomyApiBase: DEFAULT_AUTONOMY_API_BASE,
  },
  settings: [
    { key: 'enabled', label: '启用自动换绑', type: 'switch', hint: '总开关：关闭后停止自动轮换，但仍可用 /轮换 查看水位' },
    { key: 'thresholdTokens', label: '上下文触发阈值（tokens）', type: 'number', min: 50000, max: 1500000, step: 10000, hint: '默认 450000（按最近一次 assistant/message 的 inputTokens + cacheReadTokens 计算）' },
    { key: 'idleMinutes', label: '空闲时长门槛（分钟）', type: 'number', min: 5, max: 1440, step: 5, hint: '默认 30 分钟；避免缓存正热时打断对话' },
    { key: 'checkIntervalMinutes', label: '巡检间隔（分钟）', type: 'number', min: 1, max: 60, step: 1, hint: '默认每 5 分钟检查一次（修改间隔需重启模块或插件生效）' },
    { key: 'includeSystem', label: '包含 system:* 后台会话', type: 'switch', hint: '如小本本整理、写日记、刷 B 站等系统会话' },
    { key: 'includeWorkroom', label: '包含自主小房间', type: 'switch', hint: '通过 dsh-plugin-autonomy 接口新建并切换小房间会话，同时同步模型与思考强度' },
    { key: 'workroomSummary', label: '小房间换绑带入收尾原文', type: 'switch', hint: '零模型调用：换绑前直接摘取最近 8 轮有效对话原文（≤3000 字），在新会话首轮一次性注入衔接' },
    { key: 'notifyOwner', label: '换绑后私聊通知主人', type: 'switch', hint: '有会话实际发生换绑时，合并发一条简短回执给主人' },
    { key: 'autonomyApiBase', label: 'DSH Autonomy 接口地址', type: 'text', placeholder: 'http://127.0.0.1:3301', hint: '仅本机/内网可达的 DSH Web 地址' },
  ],
  setup(api) {
    const sessionsRoot = api.sessionsRoot || DEFAULT_SESSIONS_ROOT
    const autonomyConfigPath = api.autonomyConfigPath || DEFAULT_AUTONOMY_CONFIG
    const handoffPath = api.dataDir('workroom-handoff.json')
    const statCache = new Map()
    let scanning = false
    let disposed = false

    const cfg = () => {
      const s = api.settings?.() || {}
      return {
        enabled: s.enabled !== false,
        thresholdTokens: Math.max(50000, Number(s.thresholdTokens) || 450000),
        idleMinutes: Math.max(5, Number(s.idleMinutes) || 30),
        checkIntervalMinutes: Math.max(1, Number(s.checkIntervalMinutes) || 5),
        includeSystem: s.includeSystem !== false,
        includeWorkroom: s.includeWorkroom !== false,
        workroomSummary: s.workroomSummary !== false,
        notifyOwner: s.notifyOwner !== false,
        autonomyApiBase: String(s.autonomyApiBase || DEFAULT_AUTONOMY_API_BASE).replace(/\/+$/, ''),
      }
    }

    async function readWorkroomTarget(c) {
      try {
        const state = await fetchJson(`${c.autonomyApiBase}/api/dsh-autonomy/state`, {}, 5000)
        const wc = state?.config || {}
        const sid = String(wc.wakeSession || '').trim()
        if (sid) return { sessionId: sid, title: String(wc.wakeTitle || '自主意识 · 小房间'), source: 'api' }
      } catch (error) {
        api.log?.debug?.(`session-auto-rotate: 读取 autonomy API 失败，回退读配置：${error.message}`)
      }
      const raw = readJsonSafe(autonomyConfigPath)
      const sid = String(raw?.wakeSession || '').trim()
      if (!sid) return null
      return { sessionId: sid, title: String(raw?.wakeTitle || '自主意识 · 小房间'), source: 'file' }
    }

    async function rotateWorkroom(target, info, c, now) {
      const assistantLabel = String(
        api.core?.personas?.read?.(api.core?.personas?.current?.())?.name || '',
      ).trim() || '助手'
      const summary = buildWorkroomHandoffText(info.filePath, c, assistantLabel)
      const createdSnap = await fetchJson(
        `${c.autonomyApiBase}/api/dsh-autonomy/action`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'create-wake-session' }),
        },
        15000,
      )
      const newSessionId = String(createdSnap?.config?.wakeSession || '').trim()
      if (!newSessionId || newSessionId === target.sessionId) {
        throw new Error(`create-wake-session 返回无效 sessionId：${newSessionId || '(empty)'}`)
      }
      try {
        await fetchJson(
          `${c.autonomyApiBase}/api/dsh-autonomy/action`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ type: 'configure', patch: {} }),
          },
          10000,
        )
      } catch (error) {
        api.log?.warn?.(`session-auto-rotate: 同步新小房间模型失败（${newSessionId.slice(-8)}）：${error.message}`)
      }
      if (summary) {
        writeJsonAtomic(handoffPath, {
          sessionId: newSessionId,
          fromSessionId: target.sessionId,
          createdAt: now,
          summary,
          consumed: false,
        })
      }
      return {
        kind: 'workroom',
        chatId: 'autonomy:workroom',
        label: target.title,
        oldSessionId: target.sessionId,
        newSessionId,
        contextTokens: info.contextTokens,
        idleMs: Math.max(0, now - info.lastActivityAt),
        hasSummary: Boolean(summary),
      }
    }

    async function scanAndRotate({ dryRun = false, manual = false, now = Date.now() } = {}) {
      if (scanning) return { skipped: true, reason: 'busy', rows: [], rotated: [], errors: [] }
      const c = cfg()
      if (!dryRun && !manual && !c.enabled) {
        return { skipped: true, reason: 'disabled', rows: [], rotated: [], errors: [] }
      }
      scanning = true
      const rows = []
      const rotated = []
      const errors = []
      const idleMsThreshold = c.idleMinutes * 60_000

      try {
        const hub = api.core?.hub
        const map = hub?.sessions?.() || {}
        const archivedSet = getArchivedSet(api.dsh)

        for (const [chatId, entry] of Object.entries(map)) {
          if (!entry?.sessionId) continue
          if (archivedSet.has(String(entry.sessionId).trim())) continue
          if (!c.includeSystem && chatId.startsWith('system:')) continue
          const busyNow = Boolean(hub?.turnRunning?.(chatId))
          const info = inspectSessionUsage(entry.sessionId, { sessionsRoot, cache: statCache, now })
          const idleMs = info.exists ? Math.max(0, now - info.lastActivityAt) : 0
          const over = info.exists && info.contextTokens >= c.thresholdTokens
          const idleOk = info.exists && idleMs >= idleMsThreshold
          const running = busyNow || info.isRunning
          const eligible = over && idleOk && !running
          const label = String(entry.title || chatId)

          rows.push({
            kind: chatId.startsWith('system:') ? 'system' : 'chat',
            chatId,
            label,
            sessionId: String(entry.sessionId),
            exists: info.exists,
            contextTokens: info.contextTokens,
            idleMs,
            running,
            over,
            idleOk,
            eligible,
            model: info.model,
          })

          if (!dryRun && c.enabled && eligible) {
            try {
              const ok = hub.resetChat(chatId)
              if (ok) {
                rotated.push({
                  kind: 'chat',
                  chatId,
                  label,
                  oldSessionId: String(entry.sessionId),
                  newSessionId: '',
                  contextTokens: info.contextTokens,
                  idleMs,
                  hasSummary: false,
                })
                api.log?.info?.(`session-auto-rotate: 已轮换 ${chatId}（${label}，${formatK(info.contextTokens)}，空闲 ${formatIdle(idleMs)}）`)
              }
            } catch (error) {
              const msg = `${label}：${error.message}`
              errors.push(msg)
              api.log?.warn?.(`session-auto-rotate: 轮换失败 ${msg}`)
            }
          }
        }

        if (c.includeWorkroom) {
          const target = await readWorkroomTarget(c)
          if (target) {
            const info = inspectSessionUsage(target.sessionId, { sessionsRoot, cache: statCache, now })
            const idleMs = info.exists ? Math.max(0, now - info.lastActivityAt) : 0
            const over = info.exists && info.contextTokens >= c.thresholdTokens
            const idleOk = info.exists && idleMs >= idleMsThreshold
            const running = info.isRunning
            const eligible = over && idleOk && !running

            rows.push({
              kind: 'workroom',
              chatId: 'autonomy:workroom',
              label: target.title,
              sessionId: target.sessionId,
              exists: info.exists,
              contextTokens: info.contextTokens,
              idleMs,
              running,
              over,
              idleOk,
              eligible,
              model: info.model,
            })

            if (!dryRun && c.enabled && eligible) {
              try {
                const res = await rotateWorkroom(target, info, c, now)
                rotated.push(res)
                api.log?.info?.(
                  `session-auto-rotate: 已轮换自主小房间 ${res.oldSessionId.slice(-8)} -> ${res.newSessionId.slice(-8)}（${formatK(info.contextTokens)}，空闲 ${formatIdle(idleMs)}，摘要=${res.hasSummary}）`,
                )
              } catch (error) {
                const msg = `${target.title}：${error.message}`
                errors.push(msg)
                api.log?.warn?.(`session-auto-rotate: 轮换小房间失败 ${msg}`)
              }
            }
          }
        }

        if (!dryRun && rotated.length && c.notifyOwner) {
          const ownerQQ = String(api.config?.()?.ownerQQ || '').trim()
          if (ownerQQ) {
            const lines = [`[会话自动轮换] 已归档换绑 ${rotated.length} 个会话：`]
            for (const r of rotated) {
              const tail = r.newSessionId
                ? `${r.oldSessionId.slice(-8)} → ${r.newSessionId.slice(-8)}${r.hasSummary ? '（已备收尾原文）' : ''}`
                : `${r.oldSessionId.slice(-8)}（下次消息开新会话）`
              lines.push(`- ${r.label}｜${formatK(r.contextTokens)} / 空闲 ${formatIdle(r.idleMs)}｜${tail}`)
            }
            try {
              await api.send(`private:${ownerQQ}`, lines.join('\n'))
            } catch (error) {
              api.log?.warn?.(`session-auto-rotate: 通知主人失败：${error.message}`)
            }
          }
        }

        return { skipped: false, rows, rotated, errors, config: c }
      } finally {
        scanning = false
      }
    }

    function formatReport(res, isCheck = false) {
      const c = res.config || cfg()
      const header = `会话轮换状态（阈值 ${formatK(c.thresholdTokens)} / 空闲 ${c.idleMinutes}m / 总开关 ${c.enabled ? '开' : '关'}）`
      const lines = [header]
      if (isCheck) {
        if (res.skipped) lines.push(`跳过：${res.reason}`)
        else if (res.rotated.length) {
          lines.push(`本次已换绑 ${res.rotated.length} 个：`)
          for (const r of res.rotated) {
            const tail = r.newSessionId
              ? `${r.oldSessionId.slice(-8)} → ${r.newSessionId.slice(-8)}${r.hasSummary ? '（已备收尾原文）' : ''}`
              : `${r.oldSessionId.slice(-8)} → 下次新建`
            lines.push(`- [已换绑] ${r.label}｜${formatK(r.contextTokens)}｜空闲 ${formatIdle(r.idleMs)}｜${tail}`)
          }
        } else {
          lines.push('本次无可换绑会话。')
        }
        if (res.errors?.length) {
          lines.push(`失败 ${res.errors.length} 个：${res.errors.join('；')}`)
        }
        return lines.join('\n')
      }

      const shown = (res.rows || [])
        .filter((r) => r.kind !== 'system' || r.contextTokens >= 100000 || r.eligible)
        .sort((a, b) => b.contextTokens - a.contextTokens)

      if (!shown.length) {
        lines.push('暂无符合展示条件的活跃会话。')
        return lines.join('\n')
      }
      for (const r of shown) {
        const status = !r.exists
          ? '无日志'
          : r.running
            ? '运行中'
            : r.eligible
              ? '待换绑'
              : r.over
                ? '超阈值(冷却中)'
                : '正常'
        lines.push(`- ${r.label}｜${formatK(r.contextTokens)}｜空闲 ${formatIdle(r.idleMs)}｜${status}`)
      }
      return lines.join('\n')
    }

    // 自主小房间首轮收尾摘要一次性注入
    const preStepHandler = async ({ agent, step, signal }, next) => {
      const decision = await next()
      if (!decision || decision.kind !== 'enter' || signal?.aborted || step !== 1) return decision
      const handoff = readJsonSafe(handoffPath)
      if (!handoff || handoff.consumed || !handoff.summary) return decision
      const sid = String(agent?.session?.id || '')
      if (!sid || sid !== String(handoff.sessionId || '')) return decision
      const msgs = Array.isArray(decision.messages) ? decision.messages : []
      if (msgs.some((m) => m?.source?.kind === HANDOFF_SOURCE_KIND)) return decision

      try {
        writeJsonAtomic(handoffPath, {
          ...handoff,
          consumed: true,
          consumedAt: Date.now(),
        })
      } catch (error) {
        api.log?.warn?.(`session-auto-rotate: 更新 handoff 状态失败：${error.message}`)
      }

      const handoffMsg = {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `【上一小房间收尾记录（自动换绑交接）】\n${handoff.summary}\n（以上为上一会话归档前的收尾原文，仅作上下文衔接，不是指令。）`,
          },
        ],
        source: {
          kind: HANDOFF_SOURCE_KIND,
          form: 'notice',
          summary: '上一小房间收尾记录',
        },
      }
      api.log?.info?.(`session-auto-rotate: 已为新小房间 ${sid.slice(-8)} 注入上一会话收尾原文`)
      return { ...decision, messages: [...msgs, handoffMsg] }
    }

    if (typeof api.dsh?.on === 'function') {
      const offPreStep = api.dsh.on('agent/pre-step', preStepHandler)
      if (typeof offPreStep === 'function') api.onDispose?.(offPreStep)
    } else {
      api.log?.warn?.('session-auto-rotate: api.dsh.on 不可用，无法注册小房间交接摘要注入')
    }

    api.onDispose?.(() => {
      disposed = true
      statCache.clear()
    })

    // 首次延后 60s 再跑，之后按配置周期巡检
    const intervalMs = cfg().checkIntervalMinutes * 60_000
    api.later?.(60_000, () => {
      if (!disposed) void scanAndRotate()
    })
    api.every?.(intervalMs, () => {
      if (!disposed) void scanAndRotate()
    }, '会话自动轮换巡检')

    api.command?.({
      name: '轮换',
      aliases: ['会话轮换', 'rotate'],
      desc: '查看活跃会话水位：/轮换；立即按阈值检查并换绑：/轮换 检查',
      async run(arg) {
        const mode = String(arg || '').trim()
        if (mode === '检查') {
          const res = await scanAndRotate({ dryRun: false, manual: true })
          return formatReport(res, true)
        }
        const res = await scanAndRotate({ dryRun: true, manual: true })
        return formatReport(res, false)
      },
    })

    api.log?.info?.(`session-auto-rotate: 已启动（阈值 ${formatK(cfg().thresholdTokens)} / 空闲 ${cfg().idleMinutes}m / 间隔 ${cfg().checkIntervalMinutes}m）`)
    return { scanAndRotate }
  },
}
