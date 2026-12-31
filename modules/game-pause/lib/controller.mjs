// 暂停/恢复状态机和消息文案。命令执行器可注入，测试不启动真进程。

import { DEFAULTS } from './defaults.mjs'
import { parseCommandLine, runParsedCommand } from './command.mjs'
import { matchTrigger, parseWordList } from './triggers.mjs'

const RULE_TEXT = '【游戏操控暂停中】主人已经暂停了游戏操控。现在不要调用任何游戏操控、按键、手柄或模拟器工具，不要继续操作游戏角色，也不要尝试自行恢复或绕过暂停；等主人明确恢复（例如发送 /游戏继续）后再继续。正常聊天不受影响。'

function errorText(error) {
  return String((error && error.message) || error || '未知错误').slice(0, 300)
}

function normalizeTimeout(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 10000
  return Math.min(30000, Math.max(1000, Math.round(n)))
}

export function createGamePauseController(api, options = {}) {
  const run = typeof options.runCommand === 'function' ? options.runCommand : runParsedCommand
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const log = api.log || {}

  const initial = api.settings() || {}
  let paused = initial.paused === true
  let pausedAt = Number(initial.pausedAt) || 0
  let lastAction = null
  let tail = Promise.resolve()

  function note(message, level = 'info') {
    try {
      const logger = level === 'warn' ? log.warn : level === 'error' ? log.error : log.info
      if (typeof logger === 'function') logger.call(log, message)
    } catch {
      // 日志失败不能影响开关
    }
  }

  function settings() {
    const merged = { ...DEFAULTS, ...(api.settings() || {}) }
    return {
      ...merged,
      pauseCommand: String(merged.pauseCommand ?? '').trim(),
      resumeCommand: String(merged.resumeCommand ?? '').trim(),
      pauseWords: String(merged.pauseWords ?? ''),
      resumeWords: String(merged.resumeWords ?? ''),
      commandCwd: String(merged.commandCwd ?? '').trim(),
      commandTimeoutMs: normalizeTimeout(merged.commandTimeoutMs),
    }
  }

  async function persistState(nextPaused) {
    paused = Boolean(nextPaused)
    pausedAt = paused ? now() : 0
    try {
      await api.saveSettings({ paused, pausedAt })
    } catch (error) {
      note(`游戏操控紧急暂停：保存暂停状态失败：${errorText(error)}`, 'warn')
    }
  }

  function enqueue(task) {
    const queued = tail.then(task, task)
    tail = queued.then(() => undefined, () => undefined)
    return queued
  }

  async function runConfiguredCommand(kind, command, s) {
    const parsed = parseCommandLine(command)
    if (!parsed.ok) return { ok: false, detail: parsed.error }

    let result
    try {
      result = await run(parsed, {
        timeoutMs: s.commandTimeoutMs,
        cwd: s.commandCwd || undefined,
      })
    } catch (error) {
      const detail = errorText(error)
      note(`游戏操控紧急暂停：${kind}命令执行异常：${detail}`, 'warn')
      return { ok: false, detail }
    }

    if (result && result.ok) return { ok: true }

    let detail = '命令执行失败'
    if (result && result.timedOut) detail = `命令超过 ${s.commandTimeoutMs}ms 没有结束`
    else if (result && result.code === 'ENOENT') detail = '找不到命令对应的程序'
    else if (result && typeof result.code === 'number') detail = `退出码 ${result.code}`
    else if (result && typeof result.code === 'string' && result.code) detail = `启动失败（${result.code}）`
    else if (result && result.signal) detail = `被信号 ${result.signal} 终止`

    const stderr = String((result && result.stderr) || '').trim().slice(0, 300)
    note(`游戏操控紧急暂停：${kind}命令失败：${detail}${stderr ? `（${stderr}）` : ''}`, 'warn')
    return { ok: false, detail }
  }

  async function doPause() {
    const s = settings()
    await persistState(true)
    const at = now()

    if (!s.pauseCommand) {
      lastAction = { action: 'pause', ok: false, at, detail: '未配置暂停命令' }
      note('游戏操控紧急暂停：进入暂停状态，但没有配置暂停命令', 'warn')
      return {
        ok: false,
        paused: true,
        soft: true,
        message: '⏸️ 已进入暂停状态，但还没有配置「暂停命令」，只能先靠规则约束她，无法强制关掉你那边的手柄/输入。\n请到本模块设置页配置暂停命令；配置好后再发一句「停手」或 /游戏暂停。',
      }
    }

    const outcome = await runConfiguredCommand('暂停', s.pauseCommand, s)
    if (outcome.ok) {
      lastAction = { action: 'pause', ok: true, at }
      note('游戏操控紧急暂停：已暂停')
      return {
        ok: true,
        paused: true,
        message: '⏸️ 游戏操控已暂停。她那边通过你配置的方式控制的游戏输入已经停住；需要恢复时发 /游戏继续 或设置里的恢复触发词。',
      }
    }

    lastAction = { action: 'pause', ok: false, at, detail: outcome.detail }
    return {
      ok: false,
      paused: true,
      message: `⚠️ 已记下暂停状态，但暂停命令执行失败：${outcome.detail}。\n她可能还会继续操作；请检查设置页里的暂停命令，修正后再发 /游戏暂停。`,
    }
  }

  async function doResume() {
    if (!paused) {
      return { ok: false, paused: false, noop: true, message: '现在没有暂停游戏操控。' }
    }

    const s = settings()
    const at = now()

    if (!s.resumeCommand) {
      await persistState(false)
      lastAction = { action: 'resume', ok: true, at, detail: '未配置恢复命令' }
      note('游戏操控紧急暂停：已解除暂停（未配置恢复命令）', 'warn')
      return {
        ok: true,
        paused: false,
        message: '▶️ 已解除暂停状态。\n没有配置「恢复命令」；如果她那边的手柄/输入程序被暂停命令关掉了，需要你手动恢复。',
      }
    }

    const outcome = await runConfiguredCommand('恢复', s.resumeCommand, s)
    if (!outcome.ok) {
      lastAction = { action: 'resume', ok: false, at, detail: outcome.detail }
      return {
        ok: false,
        paused: true,
        message: `⚠️ 恢复命令执行失败：${outcome.detail}。\n保持暂停状态；修正设置后可以再发 /游戏继续。`,
      }
    }

    await persistState(false)
    lastAction = { action: 'resume', ok: true, at }
    note('游戏操控紧急暂停：已恢复')
    return { ok: true, paused: false, message: '▶️ 游戏操控已恢复。' }
  }

  async function pause() {
    return enqueue(doPause)
  }

  async function resume() {
    return enqueue(doResume)
  }

  function actionForMessage(text) {
    const s = settings()
    return matchTrigger(text, parseWordList(s.pauseWords), parseWordList(s.resumeWords))
  }

  function status() {
    const s = settings()
    const lines = [`游戏操控：${paused ? '已暂停' : '正常'}`]
    if (paused && pausedAt > 0) {
      try {
        lines.push(`暂停于：${new Date(pausedAt).toLocaleString('zh-CN', { hour12: false })}`)
      } catch {
        // 时间格式化失败不影响状态
      }
    }
    lines.push(`暂停命令：${s.pauseCommand ? '已配置' : '未配置（只能软暂停）'}`)
    lines.push(`恢复命令：${s.resumeCommand ? '已配置' : '未配置（恢复时需手动处理被关掉的程序）'}`)
    if (lastAction) {
      const actionName = lastAction.action === 'pause' ? '暂停' : '恢复'
      const outcome = lastAction.ok
        ? '成功'
        : `失败${lastAction.detail ? `（${lastAction.detail}）` : ''}`
      lines.push(`最近一次：${actionName}${outcome}`)
    }
    return { ok: true, paused, message: lines.join('\n') }
  }

  return {
    isPaused: () => paused,
    pause,
    resume,
    status,
    actionForMessage,
    ruleText: () => (paused ? RULE_TEXT : ''),
  }
}
