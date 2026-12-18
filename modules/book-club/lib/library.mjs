// 书架：扫目录、解码文本、切章切块、建索引，并按文件改动自动失效。

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { buildIndex, search } from './search.mjs'
import { bookTitleOf, chunkText, decodeText, splitChapters } from './text.mjs'

export const BOOK_EXTS = ['.txt', '.md', '.markdown']
export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

/** 读一本书的正文；超过上限的书不读，返回原因而不是截断（截断会让她「读半本」。 */
export function readBookFile(file, { maxBytes = DEFAULT_MAX_BYTES } = {}) {
  try {
    const st = statSync(file)
    if (!st.isFile()) return { ok: false, error: '不是文件' }
    if (st.size > maxBytes) return { ok: false, error: `文件 ${Math.round(st.size / 1024)} KB，超过上限 ${Math.round(maxBytes / 1024)} KB` }
    const text = decodeText(readFileSync(file))
    if (!text.trim()) return { ok: false, error: '文件是空的' }
    return { ok: true, text, bytes: st.size, mtime: st.mtimeMs }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}

/** 把正文加工成可检索的一本书：章节 → 块 → 索引。 */
export function buildBook({ file, title, text, bytes, mtime, chunkSize = 700 }) {
  const chapters = splitChapters(text)
  const chunks = chunkText(text, { size: chunkSize })
  const at = (offset) => chapters.find((c) => offset >= c.start && offset < c.end) || chapters[chapters.length - 1]
  for (const chunk of chunks) chunk.chapter = at(chunk.start).title
  return {
    file,
    title: title || bookTitleOf(file),
    bytes: bytes || 0,
    mtime: mtime || 0,
    chars: text.length,
    chapters,
    chunks,
    index: buildIndex(chunks),
  }
}

/** 书架：一个目录 + 内存缓存。文件 mtime/size 变了就重建，别让主人改完书还读旧的。 */
export class Library {
  constructor({ dir, maxBytes = DEFAULT_MAX_BYTES, chunkSize = 700 } = {}) {
    this.dir = dir
    this.maxBytes = maxBytes
    this.chunkSize = chunkSize
    this.cache = new Map()
  }

  /** 目录不存在就建一个空书架，省得主人在面板里手建。 */
  ensureDir() {
    if (!this.dir) throw new Error('书架目录没配置')
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true })
    return this.dir
  }

  /** 列书架：只认 txt/md，按书名排序。 */
  list() {
    this.ensureDir()
    const out = []
    for (const name of readdirSync(this.dir)) {
      if (!BOOK_EXTS.includes(extname(name).toLowerCase())) continue
      const file = join(this.dir, name)
      let st
      try { st = statSync(file) } catch { continue }
      if (!st.isFile()) continue
      out.push({
        file,
        name,
        title: bookTitleOf(name),
        bytes: st.size,
        mtime: st.mtimeMs,
        available: st.size <= this.maxBytes,
      })
    }
    return out.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
  }

  /** 按书名或文件名找一本；找不到给候选。 */
  resolve(needle) {
    const want = String(needle ?? '').replace(/[《》「」【】\s]/g, '').toLowerCase()
    if (!want) return { ok: false, error: '要给书名' }
    const books = this.list()
    const exact = books.find((b) => b.title.replace(/\s/g, '').toLowerCase() === want)
    if (exact) return { ok: true, book: exact }
    const fuzzy = books.filter((b) => {
      const key = b.title.replace(/\s/g, '').toLowerCase()
      return key.includes(want) || want.includes(key) || b.name.toLowerCase().includes(want)
    })
    if (fuzzy.length === 1) return { ok: true, book: fuzzy[0] }
    if (fuzzy.length > 1) return { ok: false, error: `有 ${fuzzy.length} 本对得上：${fuzzy.slice(0, 5).map((b) => b.title).join('、')}`, candidates: fuzzy.map((b) => b.title) }
    return { ok: false, error: `书架上没有「${needle}」，现有：${books.map((b) => b.title).join('、') || '（空）'}` }
  }

  /** 拿到加工好的书；缓存命中且没改动就直接用。 */
  load(entry) {
    const hit = this.cache.get(entry.file)
    if (hit && hit.mtime === entry.mtime && hit.bytes === entry.bytes) return { ok: true, book: hit }
    const got = readBookFile(entry.file, { maxBytes: this.maxBytes })
    if (!got.ok) return got
    const book = buildBook({ file: entry.file, title: entry.title, text: got.text, bytes: got.bytes, mtime: got.mtime, chunkSize: this.chunkSize })
    this.cache.set(entry.file, book)
    return { ok: true, book }
  }

  /** 全书检索：不指定书名就搜整个书架。 */
  search(query, { limit = 5, bookTitle = '', minScore = 0 } = {}) {
    const targets = []
    if (bookTitle) {
      const found = this.resolve(bookTitle)
      if (!found.ok) return { ok: false, error: found.error }
      targets.push(found.book)
    } else {
      targets.push(...this.list().filter((b) => b.available))
    }
    const hits = []
    for (const entry of targets) {
      const got = this.load(entry)
      if (!got.ok) continue
      for (const row of search(got.book.index, query, { limit, minScore })) {
        hits.push({ title: got.book.title, chunk: got.book.chunks[row.at], score: row.score })
      }
    }
    hits.sort((a, b) => b.score - a.score)
    return { ok: true, hits: hits.slice(0, Math.max(1, Number(limit) || 5)) }
  }

  /** 取第 n 块（从 0 起）；超出范围就夹到边界，别让她读到 undefined 还当成没内容。 */
  chunkAt(book, at) {
    const list = book.chunks
    if (!list.length) return null
    const i = Math.max(0, Math.min(list.length - 1, Math.trunc(Number(at) || 0)))
    return { index: i, total: list.length, chunk: list[i] }
  }

  /** 按百分比定位（0~100）。 */
  percentAt(book, percent) {
    const p = Math.max(0, Math.min(100, Number(percent) || 0))
    const i = Math.floor((book.chunks.length - 1) * (p / 100))
    return this.chunkAt(book, i)
  }
}
