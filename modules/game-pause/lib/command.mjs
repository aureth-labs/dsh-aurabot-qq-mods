// 不经过 shell 的命令行解析与执行。命令和参数只来自主人设置，聊天消息不能拼命令。

import { execFile } from 'node:child_process'

const MAX_OUTPUT = 1024 * 1024

export function parseCommandLine(line) {
  if (typeof line !== 'string') return { ok: false, error: '命令必须是文字' }
  const raw = line.trim()
  if (!raw) return { ok: false, error: '命令为空' }
  if (/[\r\n\u0000]/.test(raw)) return { ok: false, error: '命令只能写一行；复杂操作请写成脚本再调用' }

  const tokens = []
  let token = ''
  let quote = ''
  let hasToken = false

  for (const ch of raw) {
    if (quote) {
      if (ch === quote) quote = ''
      else token += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(token)
        token = ''
        hasToken = false
      }
      continue
    }
    token += ch
    hasToken = true
  }

  if (quote) return { ok: false, error: '命令里的引号没有闭合' }
  if (hasToken) tokens.push(token)
  if (!tokens.length || !tokens[0]) return { ok: false, error: '命令缺少可执行程序' }
  return { ok: true, file: tokens[0], args: tokens.slice(1) }
}

export function runParsedCommand(parsed, options = {}) {
  const rawTimeout = Number(options.timeoutMs)
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(60000, Math.max(100, rawTimeout))
    : 10000
  const cwd = options.cwd ? String(options.cwd) : undefined

  return new Promise((resolve) => {
    execFile(
      parsed.file,
      parsed.args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
        encoding: 'utf8',
        shell: false,
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? '')
        const err = String(stderr ?? '')
        if (!error) {
          resolve({ ok: true, code: 0, stdout: out, stderr: err, timedOut: false })
          return
        }
        resolve({
          ok: false,
          code: typeof error.code === 'number' || typeof error.code === 'string' ? error.code : null,
          signal: error.signal || null,
          timedOut: error.killed === true || error.code === 'ETIMEDOUT',
          killed: error.killed === true,
          stdout: out,
          stderr: err,
          error: String(error.message || error),
        })
      },
    )
  })
}
