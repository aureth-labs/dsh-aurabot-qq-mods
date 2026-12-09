// 每次整整理完留个账，也记一下上次是什么时候整的。
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'tidy.jsonl'
const KEY = 'memory-tidy.lastRun'

export function saveReport(api, record) {
  try {
    const dir = api.dataDir()
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, FILE), JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', 'utf8')
  } catch (error) {
    api.log?.warn?.(`[memory-tidy] 账没记上：${error.message}`)
  }
  try {
    if (typeof api.setConfig === 'function') api.setConfig({ [KEY]: new Date().toISOString() })
  } catch {
    // 配置写不进去不影响整理本身
  }
}

export function lastRun(api) {
  try {
    if (typeof api.getConfig !== 'function') return ''
    const value = api.getConfig()[KEY]
    return value ? String(value) : ''
  } catch {
    return ''
  }
}

export function recentReports(api, limit = 5) {
  try {
    const file = join(api.dataDir(), FILE)
    if (!existsSync(file)) return []
    const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    return lines.slice(-Math.max(1, limit)).map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    }).filter(Boolean)
  } catch {
    return []
  }
}
