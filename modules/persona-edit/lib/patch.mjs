// 人格自修改的纯逻辑：解析人格结构、校验修改、合并改动、生成备份名。
//
// 全部是纯函数，不碰 api、不读写文件，方便单测。
//
// 起因（主人的原话）：
//   「用户以为她能自行修改人格，但实际人格被写死，既改不动也无法持久保存。」
//
// 根因：
//   · 插件暴露给模块的 api.core.personas 只有 list / read / current —— 全只读
//   · savePersona() 存在但没暴露
//   · persona 事件能改，但只影响当轮注入，下一轮回到文件内容
//
// 这个模块用「append-only 补丁文件」解决持久化：
//   不改原人格文件（改坏了没救），而是把人设调整写进自己的 overlays.json，
//   每轮通过 persona 事件把补丁追加到人格正文后面。
//   这样：原人格永远可回滚，补丁可增删，重启不丢。

/** 人格文件的 frontmatter 格式。 */
const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

/**
 * 拆人格：frontmatter + 正文。
 * @returns {{ meta: object, body: string }}
 */
export function parsePersonaFile(raw) {
  const text = String(raw || '').replace(/^﻿/, '')
  const m = FM_RE.exec(text)
  const meta = { name: '', tags: [] }
  let body = text
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^(\w+):\s*(.*)$/.exec(line)
      if (!kv) continue
      if (kv[1] === 'name') meta.name = kv[2].trim()
      if (kv[1] === 'tags') meta.tags = kv[2].replace(/^\[|\]$/g, '').split(/[,，]/).map((s) => s.trim()).filter(Boolean)
    }
    body = text.slice(m[0].length)
  }
  return { meta, body: body.trim() }
}

/** 拼回人格文件。 */
export function buildPersonaFile(meta = {}, body = '') {
  const name = String(meta.name || '').replace(/\n/g, ' ').trim()
  const tags = Array.isArray(meta.tags) ? meta.tags : []
  const head = `---\nname: ${name}\ntags: [${tags.join(', ')}]\n---\n\n`
  return head + String(body || '').trim() + '\n'
}

/** 正文按【标题】切段。 */
export function splitSections(body) {
  const s = String(body || '')
  const out = []
  let cur = { title: '', lines: [] }
  for (const line of s.split(/\r?\n/)) {
    const m = /^【([^】]+)】/.exec(line.trim())
    if (m) {
      if (cur.title || cur.lines.length) out.push(cur)
      cur = { title: m[1].trim(), lines: [line] }
    } else {
      cur.lines.push(line)
    }
  }
  if (cur.title || cur.lines.length) out.push(cur)
  return out.map((x) => ({ title: x.title, text: x.lines.join('\n').trim() }))
}

/**
 * 应用补丁到人格正文。
 *
 * 支持三种操作：
 *   append    —— 在正文末尾加一段
 *   section   —— 追加到某个【段】的末尾（段不存在就新建）
 *   replace   —— 替换某个【段】的整段内容
 *
 * @param {string} body 原正文
 * @param {Array} patches 补丁列表
 * @returns {{ body: string, applied: Array, skipped: Array }}
 */
export function applyPatches(body, patches) {
  let cur = String(body || '')
  const applied = []
  const skipped = []

  for (const p of Array.isArray(patches) ? patches : []) {
    if (!p || !p.id) { skipped.push({ patch: p, reason: '补丁没有 id' }); continue }
    const kind = String(p.kind || 'append')
    const text = String(p.text || '').trim()
    if (!text) { skipped.push({ patch: p, reason: '补丁内容是空的' }); continue }

    if (kind === 'append') {
      cur = cur + '\n\n' + text
      applied.push(p)
      continue
    }

    if (kind === 'section') {
      const title = String(p.section || '').trim()
      if (!title) { skipped.push({ patch: p, reason: 'section 类型缺 section 名' }); continue }
      const sections = splitSections(cur)
      const hit = sections.find((s) => s.title === title)
      if (hit) {
        // 追加到该段末尾
        cur = cur.replace(hit.text, hit.text + '\n' + text)
      } else {
        cur = cur + `\n\n【${title}】\n` + text
      }
      applied.push(p)
      continue
    }

    if (kind === 'replace') {
      const title = String(p.section || '').trim()
      if (!title) { skipped.push({ patch: p, reason: 'replace 类型缺 section 名' }); continue }
      const sections = splitSections(cur)
      const hit = sections.find((s) => s.title === title)
      if (hit) {
        cur = cur.replace(hit.text, `【${title}】\n` + text)
        applied.push(p)
      } else {
        cur = cur + `\n\n【${title}】\n` + text
        applied.push(p)
      }
      continue
    }

    skipped.push({ patch: p, reason: `不认识的 kind：${kind}` })
  }

  return { body: cur.trim(), applied, skipped }
}

/**
 * 校验一条补丁。
 * @returns {{ ok: boolean, error?: string }}
 */
export function validatePatch(p) {
  if (!p || typeof p !== 'object') return { ok: false, error: '补丁得是一个对象' }
  if (!p.id || typeof p.id !== 'string') return { ok: false, error: '缺 id' }
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(p.id)) return { ok: false, error: 'id 只能用小写字母、数字和 -' }
  const kind = String(p.kind || 'append')
  if (!['append', 'section', 'replace'].includes(kind)) return { ok: false, error: `kind 只能是 append / section / replace` }
  const text = String(p.text || '').trim()
  if (!text) return { ok: false, error: '内容不能是空的' }
  if (text.length > 2000) return { ok: false, error: '单条补丁不超过 2000 字' }
  if (kind !== 'append' && !String(p.section || '').trim()) {
    return { ok: false, error: `${kind} 类型必须给 section（段名）` }
  }
  return { ok: true }
}

/**
 * 检查补丁会不会让人格自相矛盾（同一条规则说了两次相反的话）。
 *
 * 只做粗检查：同一条【段】里出现「不许 X」和「可以 X」这种对立。
 */
export function findContradictions(body) {
  const sections = splitSections(body)
  const out = []
  for (const s of sections) {
    const text = s.text
    // 找「不许/不要/别」和「可以/允许/尽管」后面跟同一个关键词的情况
    const negs = [...text.matchAll(/(?:不许|不要|别|禁止|不能)([\u4e00-\u9fa5]{2,8})/g)].map((m) => m[1])
    const poss = [...text.matchAll(/(?:可以|允许|尽管|随意)([\u4e00-\u9fa5]{2,8})/g)].map((m) => m[1])
    for (const n of negs) {
      for (const p of poss) {
        if (n === p) out.push({ section: s.title || '（正文）', word: n })
      }
    }
  }
  return out
}

/** 备份文件名：人格id + 时间戳。 */
export function backupName(id, at = Date.now()) {
  const d = new Date(at)
  const p = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  return `${String(id || 'persona')}.${stamp}.bak.md`
}

/** 把补丁渲染成人格注入用的文本。 */
export function renderOverlay(patches, { header = '【我的调整（我自己改的）】' } = {}) {
  const list = (Array.isArray(patches) ? patches : []).filter((p) => p && String(p.text || '').trim())
  if (!list.length) return ''
  return [header, ...list.map((p) => String(p.text).trim())].join('\n')
}

/** 当天日期键。 */
export function dayKey(at = Date.now()) {
  const d = new Date(at)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
