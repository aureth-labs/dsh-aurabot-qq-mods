// 读到哪儿、想起什么：一个小 JSON 状态文件，写在 api.dataDir() 里。
// 只记进度和读书笔记，不缓存正文（正文始终以书架里的文件为准）。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const EMPTY = { books: {}, last: '' }

export function createState(file, { maxBooks = 50 } = {}) {
  let data = null

  function load() {
    if (data) return data
    try {
      data = JSON.parse(readFileSync(file, 'utf8'))
      if (!data || typeof data !== 'object' || !data.books || typeof data.books !== 'object') data = { ...EMPTY, books: {} }
    } catch {
      data = { ...EMPTY, books: {} }
    }
    return data
  }

  function save() {
    const body = JSON.stringify(load(), null, 2)
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, body)
      renameSync(tmp, file) // 先写临时文件再改名，断电不会留半个 JSON
    } catch {
      // 写不进去也不能让聊天报错，进度丢了顶多重读一遍
    }
  }

  const keyOf = (title) => String(title ?? '').trim()

  return {
    /** 全部进度（只读快照）。 */
    all() {
      return load().books
    },

    get(title) {
      return load().books[keyOf(title)] || null
    },

    /** 记进度：chunk 是块序号，percent 是粗读的百分比，note 是她自己想留下的那句。 */
    setProgress({ title, chunk = 0, total = 0, percent = null, note = '', at = Date.now() }) {
      const key = keyOf(title)
      if (!key) return null
      const books = load().books
      const prev = books[key] || {}
      const pct = Number.isFinite(Number(percent)) ? Math.max(0, Math.min(100, Math.round(Number(percent)))) : prev.percent ?? null
      books[key] = {
        title: key,
        chunk: Math.max(0, Math.trunc(Number(chunk) || 0)),
        total: Math.max(0, Math.trunc(Number(total) || 0)),
        percent: pct,
        note: String(note || prev.note || '').slice(0, 500),
        updatedAt: at,
      }
      data.last = key
      // 书架再大也只留最近的若干本，别让状态文件无限长
      const keys = Object.keys(books)
      if (keys.length > maxBooks) {
        keys
          .sort((a, b) => (books[b]?.updatedAt || 0) - (books[a]?.updatedAt || 0))
          .slice(maxBooks)
          .forEach((k) => { delete books[k] })
      }
      save()
      return books[key]
    },

    /** 最近在读的那本。 */
    lastBook() {
      const d = load()
      return (d.last && d.books[d.last]) || null
    },

    /** 最近读过的 n 本，新的在前。 */
    recent(n = 3) {
      const books = Object.values(load().books)
      return books
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, Math.max(0, Number(n) || 0))
    },

    file() {
      return file
    },

    exists() {
      return existsSync(file)
    },
  }
}
