// 人格卡文本的纯逻辑：解析 Markdown、保护指定段落、生成并校验修改。
// 不读写文件、不依赖 Aurabot 接口，便于离线测试。
//
// 只编辑 frontmatter 之后的正文；frontmatter（name/tags 等）原样保留。
// 标题包含受保护关键词的整段（【绝对禁止】等）默认不允许被改、删、移或新增同名段。

export const DEFAULT_PROTECT_HEADINGS = '绝对禁止'
export const MIN_BODY_CHARS = 80
export const MAX_BODY_CHARS = 30000

export class PersonaTextError extends Error {}

const normalize = (text) => String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

/** 把设置里的保护标题关键词拆成数组；空串表示不保护。 */
export function parseProtectedKeywords(value = DEFAULT_PROTECT_HEADINGS) {
  const raw = Array.isArray(value) ? value.join(',') : String(value ?? '')
  return [...new Set(raw.split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, 40)))]
}

function headingOf(line) {
  const t = String(line || '').trim()
  if (/^【[^】]+】\s*$/.test(t)) return t.replace(/^【|】$/g, '').trim()
  if (/^#{1,6}\s+\S/.test(t)) return t.replace(/^#{1,6}\s+/, '').trim()
  return ''
}

/**
 * 拆出 frontmatter 头和正文。header 保持原 frontmatter 各行内容，统一成 LF 并留一个空行。
 * 不修改 name/tags；即使 frontmatter 有别的字段也原样留住。
 */
export function parseCard(raw) {
  const text = normalize(raw)
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)
  let header = ''
  let body = text
  const meta = { name: '', tags: [] }
  if (m) {
    header = m[0].replace(/\n*$/, '\n') + '\n'
    body = text.slice(m[0].length)
    for (const line of m[1].split('\n')) {
      const kv = /^(\w+):\s*(.*)$/.exec(line)
      if (!kv) continue
      if (kv[1] === 'name') meta.name = kv[2].trim()
      if (kv[1] === 'tags') meta.tags = kv[2].replace(/^\[|\]$/g, '').split(/[,，]/).map((s) => s.trim()).filter(Boolean)
    }
  }
  return { header, body: body.trim(), meta, hasFrontmatter: Boolean(m), raw: text }
}

/** 拼回完整卡。frontmatter 原样，正文统一 LF。 */
export function buildCard(parsed, body) {
  const core = String(body ?? '').trim()
  return `${parsed.header || ''}${core}\n`
}

/**
 * 找出所有受保护的标题段。返回的 text 是从标题行到下一个标题前的原文（去掉末尾空行），
 * 用于修改前后逐字比较。
 */
export function protectedBlocks(body, keywords = DEFAULT_PROTECT_HEADINGS) {
  const kws = parseProtectedKeywords(keywords)
  if (!kws.length) return []
  const lower = kws.map((k) => k.toLowerCase())
  const lines = normalize(body).split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const title = headingOf(lines[i])
    if (!title || !lower.some((k) => title.toLowerCase().includes(k))) continue
    let j = i + 1
    while (j < lines.length && !headingOf(lines[j])) j++
    let k = j
    while (k > i + 1 && lines[k - 1].trim() === '') k--
    out.push({ heading: lines[i].trim(), text: lines.slice(i, k).join('\n') })
    i = j - 1
  }
  return out
}

export function sameProtected(a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i].text !== b[i].text) return false
  return true
}

function replaceExactlyOnce(body, oldText, newText) {
  let count = 0
  let at = -1
  for (let pos = 0; ;) {
    const i = body.indexOf(oldText, pos)
    if (i < 0) break
    count++
    at = i
    pos = i + Math.max(1, oldText.length)
  }
  if (count === 0) throw new PersonaTextError('oldText 在当前正文里找不到；必须逐字一致，并带足够上下文')
  if (count > 1) throw new PersonaTextError(`oldText 在当前正文里出现了 ${count} 次；请带上更多前后文，使它只出现一次`)
  return body.slice(0, at) + newText + body.slice(at + oldText.length)
}

/**
 * 对当前卡执行一次修改。
 * @param {string} raw 当前完整卡（含 frontmatter）
 * @param {{action:'patch'|'replace'|'append', oldText?:string, newText?:string, body?:string, text?:string}} input
 * @param {{protectedKeywords?:string|string[], minBodyChars?:number, maxBodyChars?:number}} [options]
 */
export function applyCardEdit(raw, input = {}, options = {}) {
  const action = String(input.action || '').trim().toLowerCase()
  if (!['patch', 'replace', 'append'].includes(action)) {
    throw new PersonaTextError('action 只能是 patch / replace / append；读用 parseCard')
  }
  const keywords = options.protectedKeywords ?? DEFAULT_PROTECT_HEADINGS
  const min = Number.isFinite(Number(options.minBodyChars)) ? Number(options.minBodyChars) : MIN_BODY_CHARS
  const max = Number.isFinite(Number(options.maxBodyChars)) ? Number(options.maxBodyChars) : MAX_BODY_CHARS
  const parsed = parseCard(raw)
  const before = parsed.body
  const originalBlocks = protectedBlocks(before, keywords)
  let next = ''
  let repaired = false

  if (action === 'patch') {
    const oldText = normalize(input.oldText)
    if (!oldText.trim()) throw new PersonaTextError('patch 需要 oldText（原文）')
    if (typeof input.newText !== 'string') throw new PersonaTextError('patch 的 newText 必须是字符串（可以为空串表示删除）')
    next = replaceExactlyOnce(before, oldText, normalize(input.newText))
  } else if (action === 'append') {
    const text = normalize(input.text).trim()
    if (!text) throw new PersonaTextError('append 需要 text（追加到正文末尾的文字）')
    next = `${before.replace(/\s+$/, '')}\n\n${text}`
  } else {
    next = normalize(input.body).trim()
    if (!next) throw new PersonaTextError('replace 需要 body（新的正文）')
    if (/^---\s*\n/.test(next)) throw new PersonaTextError('body 只写正文，不要带 frontmatter；卡名和标签由系统保留')
  }

  next = next.trim()

  // 整卡重写如果完全没带受保护段落，保存前原样补回；如果带了但被改了就拒绝。
  let nextBlocks = protectedBlocks(next, keywords)
  if (action === 'replace' && nextBlocks.length === 0 && originalBlocks.length > 0) {
    next = `${next.replace(/\s+$/, '')}\n\n${originalBlocks.map((b) => b.text).join('\n\n')}`
    nextBlocks = protectedBlocks(next, keywords)
    repaired = true
  }
  if (!sameProtected(originalBlocks, nextBlocks)) {
    throw new PersonaTextError('标题含受保护关键词的整段被改动、删除、移动或新增了；请原样保留这些段落（或把设置里的保护标题清空）')
  }

  if (next === before) throw new PersonaTextError('改完和原来完全一样，没有发生实际变化')
  if (next.length < min) throw new PersonaTextError(`改完正文只有 ${next.length} 字，低于下限 ${min} 字`)
  if (next.length > max) throw new PersonaTextError(`改完正文有 ${next.length} 字，超过上限 ${max} 字`)

  return {
    action,
    raw: buildCard(parsed, next),
    beforeBody: before,
    afterBody: next,
    meta: parsed.meta,
    repaired,
    protectedBlocks: originalBlocks,
  }
}

