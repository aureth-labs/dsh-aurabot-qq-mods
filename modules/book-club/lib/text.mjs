// 纯文本处理：规范化、切章、切块、分词。这里不碰文件系统，方便单测。

/** 常见虚词组成的二字词，检索时忽略，避免「我们」「这个」把整本书都命中。 */
const STOP_BIGRAMS = new Set([
  '我们', '你们', '他们', '她们', '它们', '这个', '那个', '这些', '那些', '什么', '怎么', '因为', '所以',
  '但是', '可是', '如果', '就是', '不是', '没有', '已经', '可以', '自己', '一个', '一样', '这样', '那样',
  '时候', '现在', '还是', '或者', '然后', '于是', '而且', '虽然', '不过', '只是', '这样', '那样',
])

/** 统一换行、去 BOM、压掉多余空行；不裁剪正文内容。 */
export function normalizeText(raw) {
  let s = String(raw ?? '')
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
  s = s.replace(/\r\n?/g, '\n')
  s = s.replace(/[ \t]+$/gm, '')
  s = s.replace(/\n{3,}/g, '\n\n')
  return s
}

/**
 * 解码字节：先按 UTF-8 解，替换符太多就当是 GB18030（中文 txt 常见），再不行退回 latin1。
 * 只处理文本，不猜二进制格式——epub/pdf 请主人先转成 txt。
 */
export function decodeText(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? '')
  const utf8 = new TextDecoder('utf-8').decode(buf)
  const bad = (utf8.match(/\ufffd/g) || []).length
  if (bad <= Math.max(2, buf.length / 1000)) return utf8
  try {
    const gb = new TextDecoder('gb18030').decode(buf)
    if ((gb.match(/\ufffd/g) || []).length < bad) return gb
  } catch {
    // 运行环境没带 gb18030，忽略
  }
  return new TextDecoder('latin1').decode(buf)
}

export function clip(text, max) {
  const s = String(text ?? '')
  const n = Number(max) || 0
  if (n <= 0 || s.length <= n) return s
  return `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…`
}

// 章节标题：中文章回 / 卷 / 序章 / 楔子 / 尾声 / 英文章节 / Markdown 标题。
const CHAPTER_RE = /^[ \t]*(?:(第[零〇一二三四五六七八九十百千万两0-9]{1,8}[章回节卷幕部篇][^\n]{0,40})|(卷[零〇一二三四五六七八九十百千万两0-9]{1,4}[^\n]{0,40})|(序章[^\n]{0,40})|(楔子[^\n]{0,40})|(尾声[^\n]{0,40})|(后记[^\n]{0,40})|(Chapter\s+\d+[^\n]{0,40})|(#{1,6}\s+[^\n]{1,40}))[ \t]*$/gim

/** 切章：认得出章节标题就按标题切，认不出（或只有一段）就当作单章「正文」。 */
export function splitChapters(text) {
  const s = normalizeText(text)
  const marks = []
  CHAPTER_RE.lastIndex = 0
  let m
  while ((m = CHAPTER_RE.exec(s))) marks.push({ title: m[0].trim(), at: m.index })
  if (marks.length < 2) return [{ title: '正文', start: 0, end: s.length }]
  // 第一个标题之前通常还有书名、作者、简介，归进「前言」。
  const out = []
  if (marks[0].at > 0) {
    const head = s.slice(0, marks[0].at).trim()
    if (head) out.push({ title: '前言', start: 0, end: marks[0].at })
  }
  for (let i = 0; i < marks.length; i++) {
    out.push({ title: clip(marks[i].title, 40), start: marks[i].at, end: i + 1 < marks.length ? marks[i + 1].at : s.length })
  }
  return out
}

/**
 * 切块：按段落（换行）拼接，每块约 size 个字；单段超长时硬切。
 * 块是检索和「读一段原文」的最小单位，offsets 指向原文，方便回查。
 */
export function chunkText(text, { size = 700 } = {}) {
  const s = normalizeText(text)
  const limit = Math.max(120, Number(size) || 700)
  const chunks = []
  let buf = ''
  let start = 0
  let cursor = 0
  const flush = (end) => {
    const body = buf.trim()
    if (body) chunks.push({ i: chunks.length, text: body, start, end })
    buf = ''
  }
  for (const line of s.split('\n')) {
    const lineStart = cursor
    cursor += line.length + 1
    if (buf && buf.length + line.length > limit) {
      flush(lineStart)
      start = lineStart
    }
    if (!buf) start = lineStart
    if (line.length > limit) {
      // 超长段落（有些 txt 整章只有一段）按 limit 硬切。
      let rest = line
      let restStart = lineStart
      while (rest.length > limit) {
        chunks.push({ i: chunks.length, text: rest.slice(0, limit), start: restStart, end: restStart + limit })
        rest = rest.slice(limit)
        restStart += limit
      }
      buf = rest
      start = restStart
      continue
    }
    buf = buf ? `${buf}\n${line}` : line
  }
  flush(cursor)
  return chunks
}

/** 分词：中文按二元组，英文数字按单词；虚词二元组丢掉。 */
export function tokenize(input) {
  const s = String(input ?? '').toLowerCase()
  const out = []
  const re = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+|[a-z0-9]+/g
  let m
  while ((m = re.exec(s))) {
    const run = m[0]
    if (/^[a-z0-9]+$/.test(run)) {
      if (run.length >= 2) out.push(run)
      continue
    }
    if (run.length === 1) {
      out.push(run)
      continue
    }
    for (let i = 0; i + 1 < run.length; i++) {
      const gram = run.slice(i, i + 2)
      if (!STOP_BIGRAMS.has(gram)) out.push(gram)
    }
  }
  return out
}

/** 书名归一化：去扩展名、下划线、多余空格和书名号，用于匹配主人说的是哪一本。 */
export function bookTitleOf(fileName) {
  const base = String(fileName ?? '').replace(/^.*[\\/]/, '').replace(/\.(txt|md|markdown)$/i, '')
  return base
    .replace(/[《》「」【】]/g, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || '未命名'
}

/** 一段文字里是否提到了某本书（书名至少两个字，防止「书」这种单字误命中）。 */
export function mentionsTitle(text, title) {
  const t = String(title || '').replace(/\s+/g, '').trim()
  if (t.length < 2) return false
  const s = String(text || '').replace(/\s+/g, '')
  return s.includes(t)
}

/** 从「《书名》」或直接书名里挑出主人问的是哪本；都没有返回 ''。 */
export function pickBookByText(text, books) {
  const list = Array.isArray(books) ? books : []
  const quoted = /[《「【]([^》」】]{1,40})[》」】]/.exec(String(text || ''))
  if (quoted) {
    const hit = list.find((b) => mentionsTitle(quoted[1], b.title) || mentionsTitle(b.title, quoted[1]))
    if (hit) return hit.title
  }
  const hit = list.find((b) => mentionsTitle(text, b.title))
  return hit ? hit.title : ''
}
