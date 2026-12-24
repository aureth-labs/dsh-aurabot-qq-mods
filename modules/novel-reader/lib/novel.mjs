/**
 * lib/novel.mjs —— 读小说用的小工具（纯文件操作，不联网）。
 * 书的形态两种：
 *   1) 文件夹：<root>/<书名>/00_序章.txt, 01_第一幕.txt …（一个文件一章，另有 摘要.md）
 *   2) 单个 .txt：<root>/<书名>.txt（按行首的 序章/第X幕/第X章/尾声 这类标题切）
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'

const HEAD_RE = /^(序\s*章|楔\s*子|尾\s*声|后\s*记|第[0-9零一二三四五六七八九十百千]+[幕章回节卷])(?:[\s　·:：\-—]+(.*))?$/
const SKIP = new Set(['摘要.md', 'README.md'])

const isTxt = (f) => /\.txt$/i.test(f)

/** 小说根目录下有哪些书（文件夹或单个 txt） */
export function listBooks(root) {
  const out = []
  let ents = []
  try { ents = readdirSync(root, { withFileTypes: true }) } catch { return out }
  for (const e of ents) {
    const p = join(root, e.name)
    if (e.isDirectory()) {
      let files = []
      try { files = readdirSync(p).filter(isTxt).sort() } catch {}
      if (files.length) out.push({ name: e.name, kind: 'dir', chapters: files.length })
    } else if (isTxt(e.name)) {
      const t = readTxt(p)
      out.push({ name: e.name.replace(/\.txt$/i, ''), kind: 'txt', chapters: splitChapters(t).length })
    }
  }
  return out
}

function readTxt(p) {
  try { return readFileSync(p, 'utf8') } catch { return '' }
}

/** 把一个大 txt 按标题行切成 [{title, text}] */
export function splitChapters(text) {
  const lines = String(text || '').split(/\r?\n/)
  const marks = []
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim()
    if (!s || s.length > 30) continue
    if (HEAD_RE.test(s)) marks.push(i)
  }
  if (!marks.length) return [{ title: '全文', text: text.trim() }]
  const out = []
  for (let k = 0; k < marks.length; k++) {
    const start = marks[k]
    const end = k + 1 < marks.length ? marks[k + 1] : lines.length
    const title = lines[start].trim().replace(/\s+/g, ' ')
    out.push({ title, text: lines.slice(start, end).join('\n').trim() })
  }
  return out
}

/** 这本书的章节列表 [{index(1起), name, file?}] */
export function chaptersOf(root, book) {
  let p = join(root, book)
  if (!existsSync(p) && existsSync(p + '.txt')) p = p + '.txt'   // 单文件书：书名就是文件名
  if (!existsSync(p)) return []
  if (statSync(p).isDirectory()) {
    return readdirSync(p).filter(isTxt).sort().map((f, i) => ({ index: i + 1, name: f.replace(/\.txt$/i, ''), file: join(p, f) }))
  }
  const chs = splitChapters(readTxt(p))
  return chs.map((c, i) => ({ index: i + 1, name: c.title, text: c.text }))
}

/** 取第 index 章（1 起）的正文 */
export function readChapter(root, book, index) {
  const chs = chaptersOf(root, book)
  if (!chs.length) throw new Error(`没找到这本书：${book}`)
  const idx = Math.max(1, Math.min(chs.length, Number(index) || 1))
  const c = chs[idx - 1]
  const text = c.text != null ? c.text : readTxt(c.file)
  return { index: idx, total: chs.length, name: c.name, text }
}

/** 在书里搜关键词，返回 [{index, name, snippet}]（最多 limit 条） */
export function searchBook(root, book, query, limit = 8) {
  const q = String(query || '').trim()
  if (!q) throw new Error('要给搜索词')
  const chs = chaptersOf(root, book)
  const out = []
  for (const c of chs) {
    const text = c.text != null ? c.text : readTxt(c.file)
    let at = text.indexOf(q)
    while (at >= 0 && out.length < limit) {
      const a = Math.max(0, at - 40), b = Math.min(text.length, at + q.length + 40)
      out.push({ index: c.index, name: c.name, snippet: text.slice(a, b).replace(/\s+/g, ' ') })
      at = text.indexOf(q, at + q.length)
    }
    if (out.length >= limit) break
  }
  return out
}

export { SKIP, isTxt, HEAD_RE }
