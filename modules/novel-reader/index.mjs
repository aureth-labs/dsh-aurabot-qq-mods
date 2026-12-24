/**
 * novel-reader —— 长篇小说 TXT 阅读
 * 做什么：把 TXT 长篇小说按章切好；记阅读进度；读下一章；写摘要；按关键词搜角色/剧情。
 *   书放在设置里的「小说目录」下（默认 /root/Aurabot/我的日子/小说）。
 * 用到的接口：api.settings（设置）、api.tool/defineTool（工具）、api.command（/书）、api.rule（告诉她有这个工具）。
 * 外网：不联网。文件：只在「小说目录」里读写（另加 api.dataDir 里的进度文件）。
 * 契约：扩展接口 v1（api: 1）；capabilities: filesystem。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listBooks, chaptersOf, readChapter, searchBook } from './lib/novel.mjs'

export const DEFAULTS = {
  enabled: true,
  dir: '/root/Aurabot/我的日子/小说',
  maxChars: 12000,
}

export const SETTINGS = [
  { key: 'enabled', label: '启用', type: 'switch', hint: '关了就不给工具' },
  { key: 'dir', label: '小说目录', type: 'text', hint: '书的文件夹放在这里（文件夹=一章一个 txt，或者单个 txt 也行）' },
  { key: 'maxChars', label: '每次最多读多少字', type: 'number', min: 2000, max: 30000, step: 1000 },
]

export function normalize(raw = {}) {
  const n = Number(raw.maxChars)
  return {
    enabled: raw.enabled !== false,
    dir: String(raw.dir || DEFAULTS.dir).trim() || DEFAULTS.dir,
    maxChars: Number.isFinite(n) ? Math.max(2000, Math.min(30000, n)) : DEFAULTS.maxChars,
  }
}

const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n) + `\n……（太长，只读了前 ${n} 字）` : String(s))

export default {
  id: 'novel-reader',
  name: '长篇小说阅读',
  version: '1.0.0',
  api: 1,
  description: '把 TXT 长篇小说按章切好，记阅读进度、读下一章、写摘要、搜角色和剧情',
  defaults: DEFAULTS,
  settings: SETTINGS,

  setup(api) {
    const cfg = () => normalize(api.settings() || {})
    const fileProg = () => join(api.dataDir(), 'progress.json')
    const loadProg = () => { try { return JSON.parse(readFileSync(fileProg(), 'utf8')) || {} } catch { return {} } }
    const saveProg = (p) => { try { mkdirSync(api.dataDir(), { recursive: true }); writeFileSync(fileProg(), JSON.stringify(p, null, 1)) } catch {} }

    const pickBook = (prog, name) => {
      const books = listBooks(cfg().dir)
      if (!books.length) throw new Error(`小说目录里没有书：${cfg().dir}`)
      if (name) {
        const hit = books.find((b) => b.name === name || b.name.includes(name))
        if (!hit) throw new Error(`没找到这本书：${name}（有：${books.map((b) => b.name).join('、')}）`)
        return hit.name
      }
      if (prog.last) return prog.last
      return books[0].name
    }

    api.rule(() => {
      if (!cfg().enabled) return ''
      return '你有小说工具：novel_books 看书和进度、novel_read 读下一章、novel_summary 写摘要、novel_search 搜角色和剧情（读主人放的小说时用）。'
    })

    api.tool(({ level }) => {
      if (!cfg().enabled) return []
      if (level !== 'full') return []
      return [
        api.defineTool({
          name: 'novel_books',
          description: '列出小说目录里的书、有几章、读到第几章了。',
          properties: {},
          execute: async () => {
            try {
              const books = listBooks(cfg().dir)
              if (!books.length) return { ok: false, message: `小说目录里没有书：${cfg().dir}` }
              const prog = loadProg()
              const lines = books.map((b) => `${b.name}（${b.chapters} 章）${prog[b.name] ? `，已读到第 ${prog[b.name].chapter || 0} 章` : ''}`)
              return { ok: true, message: lines.join('\n') }
            } catch (e) { return { ok: false, message: String(e.message || e) } }
          },
        }),
        api.defineTool({
          name: 'novel_read',
          description: '读小说的一章。不给 chapter 就读下一章（接着上次进度）。',
          properties: {
            book: { type: 'string', description: '书名，可不填' },
            chapter: { type: 'number', description: '第几章（1 起）；不填读下一章' },
          },
          execute: async ({ book, chapter }) => {
            try {
              const c = cfg()
              const prog = loadProg()
              const bk = pickBook(prog, book)
              const cur = prog[bk]?.chapter || 0
              const ch = readChapter(c.dir, bk, chapter || cur + 1)
              const note = `《${bk}》第 ${ch.index}/${ch.total} 章 · ${ch.name}\n${clip(ch.text, c.maxChars)}`
              return { ok: true, message: note }
            } catch (e) { return { ok: false, message: String(e.message || e) } }
          },
        }),
        api.defineTool({
          name: 'novel_summary',
          description: '把这一章的摘要写进这本书的摘要.md，并把进度推到这一章。',
          properties: {
            book: { type: 'string', description: '书名，可不填' },
            chapter: { type: 'number', description: '第几章（1 起），可不填' },
            text: { type: 'string', description: '摘要正文' },
          },
          required: ['text'],
          execute: async ({ book, chapter, text }) => {
            try {
              const c = cfg()
              const prog = loadProg()
              const bk = pickBook(prog, book)
              const chs = chaptersOf(c.dir, bk)
              if (!chs.length) throw new Error(`没找到这本书：${bk}`)
              const idx = Math.max(1, Math.min(chs.length, Number(chapter) || (prog[bk]?.chapter || 0) + 1))
              const name = chs[idx - 1].name
              const dir = join(c.dir, bk)
              const md = existsSync(dir) ? join(dir, '摘要.md') : join(c.dir, bk + '.摘要.md')
              const line = `\n## ${String(idx).padStart(2, '0')} ${name}\n${String(text || '').trim()}\n`
              writeFileSync(md, (existsSync(md) ? readFileSync(md, 'utf8') : `# 《${bk}》读书笔记\n`) + line)
              prog[bk] = { chapter: idx, updatedAt: Date.now() }
              prog.last = bk
              saveProg(prog)
              return { ok: true, message: `《${bk}》第 ${idx} 章摘要写好了，进度推到第 ${idx}/${chs.length} 章` }
            } catch (e) { return { ok: false, message: String(e.message || e) } }
          },
        }),
        api.defineTool({
          name: 'novel_search',
          description: '在一本小说里搜关键词（人名、地名、台词），返回章号和上下文。',
          properties: {
            query: { type: 'string', description: '搜索词' },
            book: { type: 'string', description: '书名，可不填' },
          },
          required: ['query'],
          execute: async ({ query, book }) => {
            try {
              const prog = loadProg()
              const bk = pickBook(prog, book)
              const hits = searchBook(cfg().dir, bk, query, 8)
              if (!hits.length) return { ok: true, message: `《${bk}》里没搜到「${query}」` }
              return { ok: true, message: hits.map((h) => `第 ${h.index} 章「${h.name}」：…${h.snippet}…`).join('\n').slice(0, 4000) }
            } catch (e) { return { ok: false, message: String(e.message || e) } }
          },
        }),
      ]
    })

    api.command({
      name: '书',
      aliases: ['novel'],
      desc: '/书 —— 看小说目录和读到第几章了',
      run: () => {
        try {
          const books = listBooks(cfg().dir)
          if (!books.length) return `小说目录里没有书：${cfg().dir}`
          const prog = loadProg()
          return books.map((b) => {
            const p = prog[b.name]
            return `${b.name}（${b.chapters} 章）${p ? ` 已读到第 ${p.chapter || 0} 章` : ' 还没读'}`
          }).join('\n')
        } catch (e) { return `看不了：${e.message}` }
      },
    })
  },
}
