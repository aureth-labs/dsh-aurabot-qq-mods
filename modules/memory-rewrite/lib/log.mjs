// 改写留底。改坏了要能翻回去看原来长什么样。
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'rewrites.jsonl'

function path(api) {
  return join(api.dataDir(), FILE)
}

export function logRewrite(api, item) {
  try {
    const dir = api.dataDir()
    mkdirSync(dir, { recursive: true })
    const line = JSON.stringify({
      at: new Date().toISOString(),
      id: item.id,
      before: item.before,
      after: item.after,
    })
    appendFileSync(path(api), line + '\n', 'utf8')
  } catch (error) {
    api.log?.warn?.(`[memory-rewrite] 留底没写进去：${error.message}`)
  }
}

export function recentRewrites(api, limit = 5) {
  try {
    const file = path(api)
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

export function describeRewrite(item) {
  const at = String(item.at || '').slice(0, 16).replace('T', ' ')
  return `${at}｜改前：${item.before}\n　　　改后：${item.after}`
}
