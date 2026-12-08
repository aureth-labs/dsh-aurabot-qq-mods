// 起一个外部命令，把标准输出收回来。跟 nvidia-smi 和加载脚本打交道都靠它。
import { spawn } from 'node:child_process'

export const DEFAULT_TIMEOUT_MS = 30000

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
        // 已经退出了
      }
      reject(new Error(`命令跑了 ${Math.round(timeoutMs / 1000)} 秒还没结束，先杀掉`))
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
      reject(new Error('命令起不来：' + error.message))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        const reason = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300)
        reject(new Error(`命令退出码 ${code}${reason ? '：' + reason : ''}`))
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

/** 把档位里的路径、端口之类塞进命令模板 */
export function fillTemplate(template, values = {}) {
  let out = String(template ?? '')
  for (const [key, value] of Object.entries(values)) {
    out = out.replaceAll(`{${key}}`, String(value ?? ''))
  }
  return out
}
