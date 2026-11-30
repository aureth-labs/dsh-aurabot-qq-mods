/**
 * hub.js 的「后台轮次带图」补丁（inspect / heal）。
 *
 * 为什么要在文件上打补丁：插件的 api.core.hub 是冻结对象（改 runSystemTurn 会抛
 * "Cannot assign to read only property"），模块没法在运行时包装它；所以只能守在源码上，
 * 升级把 hub.js 冲掉之后自动写回去。
 *
 * 三处改动（缺一不可；任何一处锚点不是唯一就整体放弃，绝不写半成品）：
 *   1. admit() 之后插 backgroundContent() —— 把 { data, mediaType, name } 交给附件服务登记，
 *      没登记成的图丢掉（裸 base64 会让整轮请求 TRANSPORT 失败）。
 *   2. runSystemTurn 的解构参数加 images = []。
 *   3. 后台 followup 的 content 换成 await backgroundContent(agent, prompt, images)。
 */

import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, statSync } from 'node:fs'

export const MARK_HELPER = 'async function backgroundContent(agent, prompt, images)'
export const MARK_PARAM = 'async function runSystemTurn(name, title, prompt, {'
export const MARK_CALL = 'const content = await backgroundContent(agent, prompt, images)'

const HELPER = `  /**
   * 后台轮次的内容块（支持图片）。
   * 模块传的 { data, mediaType, name } 必须走附件服务登记成 attachment 块；
   * 原始 base64 直接塞给模型适配层会让整轮请求 TRANSPORT 失败，所以没登记成的图一律丢掉。
   */
  async function backgroundContent(agent, prompt, images) {
    const base = [{ type: 'text', text: cleanText(prompt) + '\\n' + currentTimeLine() }]
    const frames = (Array.isArray(images) ? images : []).filter((img) => img && typeof img.data === 'string' && img.data)
    if (!frames.length) return base
    const blocks = frames.slice(0, 8).map((img, i) => ({
      type: 'image',
      data: String(img.data).replace(/^data:[^;]+;base64,/, ''),
      mediaType: img.mediaType || 'image/png',
      name: img.name || \`frame-\${i + 1}\`,
    }))
    let admitted
    try {
      admitted = await admit(agent, [{ type: 'text', text: '（这一轮附了画面截图，按顺序看）' }, ...blocks, ...base])
    } catch (error) {
      log.warn('后台带图这一轮没加上图：', error.message)
      return base
    }
    const kept = admitted.filter((c) => c.type !== 'image' || c.attachment)
    if (kept.length < admitted.length) log.warn(\`后台带图这一轮：\${admitted.length - kept.length} 张图没登记成附件，丢掉\`)
    return kept
  }
`

const TEXT_CONTENT = "content: [{ type: 'text', text: cleanText(prompt) + '\\n' + currentTimeLine() }]"
const FOLLOW_AFTER = "return withPromptCapture(sources, () => agent.followup({ id: randomUUID(), role: 'user', content,"
const THEN_ANCHOR = 'Promise.resolve().then(() => {'

const countOf = (hay, needle) => {
  let n = 0
  let i = 0
  while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length }
  return n
}

export function inspect(file) {
  if (!existsSync(file)) return { ok: false, reason: 'hub.js 不在', file, missing: ['file'] }
  const src = readFileSync(file, 'utf8')
  const hasHelper = src.includes(MARK_HELPER)
  const hasParam = /async function runSystemTurn\(name[^)]*\bimages = \[\]/.test(src)
  const hasCall = src.includes(MARK_CALL)
  const missing = []
  if (!hasHelper) missing.push('backgroundContent')
  if (!hasParam) missing.push('images 参数')
  if (!hasCall) missing.push('followup 带图')
  const bytes = Buffer.byteLength(src, 'utf8')
  return {
    ok: hasHelper && hasParam && hasCall,
    file,
    hasHelper,
    hasParam,
    hasCall,
    missing,
    reason: missing.length ? `缺 ${missing.join(' / ')}` : '三处都在',
    bytes,
    mtime: statSync(file).mtimeMs,
  }
}

/** 打补丁。返回 { ok, changed, reason, backup, steps }；ok=false 时文件一个字都没动。 */
export function heal(file) {
  const before = inspect(file)
  if (before.ok) return { ok: true, changed: false, reason: '已经打过了' }
  if (!before.hasHelper && before.missing.length === 1 && before.missing[0] === 'file') {
    return { ok: false, changed: false, reason: 'hub.js 不在' }
  }
  let src = readFileSync(file, 'utf8')
  const nl = src.includes('\r\n') ? '\r\n' : '\n'
  const withEol = (text) => text.replace(/\n/g, nl)
  const fail = (reason) => ({ ok: false, changed: false, reason })
  const steps = []

  // 1) admit() 后面插 backgroundContent()
  if (!src.includes(MARK_HELPER)) {
    const re = /  async function admit\(agent, content\) \{[\s\S]*?\n  \}(\r?\n)/
    const hit = src.match(re)
    if (!hit || countOf(src, 'async function admit(agent, content) {') !== 1) {
      return fail('admit 函数锚点不唯一，不动文件')
    }
    const insertAt = hit.index + hit[0].length
    src = `${src.slice(0, insertAt)}${nl}${withEol(HELPER)}${src.slice(insertAt)}`
    steps.push('backgroundContent')
  }

  // 2) runSystemTurn 加 images 参数
  if (!/async function runSystemTurn\(name[^)]*\bimages = \[\]/.test(src)) {
    if (countOf(src, MARK_PARAM) !== 1) return fail('runSystemTurn 签名锚点不唯一，不动文件')
    src = src.replace(MARK_PARAM, `${MARK_PARAM} images = [],`)
    steps.push('images 参数')
  }

  // 3) followup 的 content 换成 backgroundContent(...)
  if (!src.includes(MARK_CALL)) {
    if (countOf(src, TEXT_CONTENT) !== 1) return fail(`followup content 锚点出现 ${countOf(src, TEXT_CONTENT)} 次（应为 1），不动文件`)
    src = src.replace(TEXT_CONTENT, 'content')
    if (countOf(src, FOLLOW_AFTER) !== 1) return fail('followup 调用锚点不唯一，不动文件')
    src = src.replace(FOLLOW_AFTER, `const content = await backgroundContent(agent, prompt, images)${nl}        ${FOLLOW_AFTER}`)
    // 同一个 Promise 回调要变成 async 才能 await；只改紧跟着 assertActive() 的那个
    const candidates = []
    let i = 0
    while ((i = src.indexOf(THEN_ANCHOR, i)) !== -1) {
      if (src.slice(i + THEN_ANCHOR.length, i + THEN_ANCHOR.length + 300).includes('const sources = sourcesFor(chat.chatId)')) candidates.push(i)
      i += THEN_ANCHOR.length
    }
    if (candidates.length !== 1) return fail(`followup 的 then 回调锚点出现 ${candidates.length} 次（应为 1），不动文件`)
    const at = candidates[0]
    src = `${src.slice(0, at)}Promise.resolve().then(async () => {${src.slice(at + THEN_ANCHOR.length)}`
    steps.push('followup')
  }

  if (!steps.length) return { ok: true, changed: false, reason: '没缺东西' }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const backup = `${file}.bak-bgvision-${stamp}`
  const tmp = `${file}.tmp-bgvision`
  copyFileSync(file, backup)
  writeFileSync(tmp, src, 'utf8')
  renameSync(tmp, file)
  const after = inspect(file)
  return {
    ok: after.ok,
    changed: true,
    reason: after.ok ? `补上了 ${steps.join(' / ')}` : `写完自检没通过（${after.reason}）`,
    backup,
    steps,
  }
}
