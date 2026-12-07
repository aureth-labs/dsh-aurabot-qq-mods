// 转写这一步不绑死某个模型：面板里填一条命令，{audio} 会换成音频路径、
// {out} 会换成一个临时文本路径。命令把字打在标准输出上，或者写进 {out}，都行。
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_TIMEOUT_MS = 120000

/** 路径里可能有空格和中文，统一加引号 */
function quote(path) {
  return '"' + String(path).replace(/"/g, '\\"') + '"'
}

/** 命令模板里必须有 {audio}，否则等于没告诉程序转写哪个文件 */
export function templateReady(template) {
  return /{audio}/.test(String(template ?? ''))
}

export function describeMissing(settings = {}) {
  if (!templateReady(settings.command)) {
    return '还没填转写命令：面板「语音自检」里写一条，命令里用 {audio} 指音频文件'
  }
  return ''
}

/** 跑一次外部命令，把标准输出收回来 */
export function runCommand(command, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    let settled = false
    const child = spawn(command, {
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        // 已经退出了就没什么好杀的
      }
      reject(new Error(`转写超时，${Math.round(timeoutMs / 1000)} 秒还没出结果`))
    }, timeoutMs)

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error('转写命令起不来：' + error.message))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        const reason = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300)
        reject(new Error(`转写程序退出码 ${code}${reason ? '：' + reason : ''}`))
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

/**
 * 转写一个音频文件，返回文字。
 * 外部命令没把字打在标准输出上时，退回去读 {out} 那个临时文件。
 */
export async function transcribe(settings = {}, audioPath, options = {}) {
  const missing = describeMissing(settings)
  if (missing) throw new Error(missing)
  if (!audioPath) throw new Error('没给音频文件路径')

  const workDir = mkdtempSync(join(tmpdir(), 'voice-precheck-'))
  const outPath = join(workDir, 'transcript.txt')
  const command = String(settings.command)
    .replaceAll('{audio}', quote(audioPath))
    .replaceAll('{out}', quote(outPath))
    .replaceAll('{lang}', String(settings.language || 'zh'))
    .replaceAll('{model}', String(settings.model || ''))

  try {
    const { stdout } = await runCommand(command, { timeoutMs: options.timeoutMs ?? settings.timeoutMs })
    let text = stdout.trim()
    if (!text && existsSync(outPath)) text = readFileSync(outPath, 'utf8').trim()
    return { text, command }
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true })
    } catch {
      // 临时目录清不掉不是大事，下一次系统自己会扫
    }
  }
}
