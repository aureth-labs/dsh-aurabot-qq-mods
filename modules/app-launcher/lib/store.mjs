// store.mjs —— 模块自己的落地状态：按天分的日志 + 「哪个别名上次起了哪个 pid」。
// 全放在 api.dataDir() 下面，卸载模块时由用户决定要不要一起删。

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const pad = (n) => String(n).padStart(2, '0')
const dayText = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

export function createStore(dataDir) {
  const root = String(dataDir || '')
  const logDir = join(root, 'logs')
  const stateFile = join(root, 'state.json')
  let state = {}
  try { state = JSON.parse(readFileSync(stateFile, 'utf8')) || {} } catch { state = {} }

  function save() {
    try {
      mkdirSync(root, { recursive: true })
      writeFileSync(stateFile, JSON.stringify(state, null, 2))
    } catch { /* 状态文件只用来显示，写不进去不影响功能 */ }
  }

  return {
    /** 写一行日志。任何失败都吞掉：日志坏了不能把功能带崩。 */
    log(level, message) {
      const now = new Date()
      const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
      try {
        mkdirSync(logDir, { recursive: true })
        appendFileSync(join(logDir, `${dayText(now)}.log`), `[${time}] ${level} ${String(message).replace(/\s+/g, ' ').slice(0, 500)}\n`)
      } catch { /* 不抛 */ }
    },
    remember(alias, pid, via = '') {
      state[alias] = { pid, via, at: new Date().toISOString() }
      save()
    },
    forget(alias) {
      if (!(alias in state)) return
      delete state[alias]
      save()
    },
    lastStart(alias) { return state[alias] || null },
    /** 读最近几天的日志（排查用）。 */
    tail(days = 2, limit = 40) {
      const out = []
      for (let i = 0; i < days; i++) {
        const d = new Date(Date.now() - i * 86400000)
        const file = join(logDir, `${dayText(d)}.log`)
        if (!existsSync(file)) continue
        try {
          const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean)
          for (const line of lines.slice(-limit)) out.push(`${dayText(d)} ${line}`)
        } catch { /* 读不了就跳过 */ }
      }
      return out.slice(-limit)
    },
  }
}
