// ps.mjs —— 跑 PowerShell 脚本的底座
//
// 只做一件事：把 lib/ 里的 .ps1 交给 powershell.exe 执行。
// 为什么用 -File 而不是 -Command：录制的秒数、停止键、文件路径这些参数直接作为
// argv 传进去（Node 的 spawn 不经过 shell），不存在引号/分号注入的问题。
//
// 不同机器上 powershell.exe 的位置可能被 PATH 裁剪，所以默认取 System32 的绝对路径。

import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'

/** 是不是 Windows（这个模块只在 Windows 上有意义）。 */
export function isWindows() {
  return process.platform === 'win32'
}

/** powershell.exe 的绝对路径（找不到就让系统按 PATH 找）。 */
export function powershellPath() {
  if (!isWindows()) return 'powershell.exe'
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function fileArgs(scriptFile, args) {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, ...args.map((a) => String(a))]
}

/**
 * 跑一个 .ps1 并等它结束。
 * @returns {Promise<{ok: boolean, stdout: string, stderr: string, message: string}>}
 */
export function runPsFile(scriptFile, args = [], { timeoutMs = 20_000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      powershellPath(),
      fileArgs(scriptFile, args),
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const out = String(stdout || '').trim()
        const err = String(stderr || '').trim()
        if (error) {
          resolve({ ok: false, stdout: out, stderr: err, message: err.slice(0, 300) || error.message.slice(0, 300) })
          return
        }
        resolve({ ok: true, stdout: out, stderr: err, message: '' })
      },
    )
  })
}

/**
 * 起一个 .ps1 但不等它（录制要跑十几秒，期间主人还要操作电脑）。
 * 返回 { child, done, stop }：done 是「进程结束」的 Promise，stop 会温和地结束它。
 */
export function spawnPsFile(scriptFile, args = []) {
  const child = spawn(powershellPath(), fileArgs(scriptFile, args), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (buf) => {
    if (stderr.length < 4000) stderr += buf.toString('utf8')
  })
  const done = new Promise((resolve) => {
    child.on('close', (code) => resolve({ code, stderr: stderr.trim() }))
    child.on('error', (error) => resolve({ code: -1, stderr: String(error && error.message ? error.message : error) }))
  })
  const stop = () => {
    try {
      child.kill()
    } catch {
      /* 已经退了就算了 */
    }
  }
  return { child, done, stop }
}
