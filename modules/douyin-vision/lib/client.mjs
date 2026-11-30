// 面板补丁的检查与补回：往插件前端 client/client.js 的「内容平台 → 抖音」页塞一块「画面」卡片
// （张数 + 试拍）。插件升级会把 client.js 整个换掉，这块就没了 —— 这个文件负责发现并写回去。
//
// 全有或全无：任何锚点找不到或不是唯一命中，就整体放弃、不动文件，只报原因。

import { copyFileSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const START = '// [douyin-vision] panel start'
const END = '// [douyin-vision] panel end'

// 不写死用户名：按当前用户主目录推
const HOME = homedir().replace(/\\/g, '/')

export const CLIENT_CANDIDATES = [
  `${HOME}/.dsh/profiles/desktop/node_modules/dsh-aurabot-qq/client/client.js`,
]

const COMP_ANCHOR = 'function Douyin({ draft, setDraft, toast }) {'
const GRID_HEAD = "return h('div', { className: 'ab-grid' },"
const GRID_TAIL = "h(Card, { title: '刷抖音'"
const USAGE = 'h(DouyinVision, { draft, setDraft, toast }),'

const count = (text, part) => text.split(part).length - 1

function fragment() {
  const text = readFileSync(join(HERE, 'panel-fragment.js'), 'utf8')
  if (!text.includes(START) || !text.includes(END)) throw new Error('panel-fragment.js 少了 marker')
  return text
}

/** 取文件里两块 marker 之间的整段（含 marker），没有就返回空串。 */
function blockOf(src) {
  const from = src.indexOf(START)
  const to = src.indexOf(END)
  if (from < 0 || to < from) return ''
  return src.slice(from, to + END.length)
}

const tidy = (text) => text.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim()

/** 面板里那块是不是这个版本的（旧版卡片 → 换掉）。 */
function fragmentMatches(src) {
  const mine = blockOf(src)
  if (!mine) return false
  let want
  try {
    want = fragment()
  } catch {
    return true // 片段本身坏了就别动线上
  }
  return tidy(mine) === tidy(want)
}

/** 看一眼这块在不在。 */
export function inspectClient(file) {
  const src = readFileSync(file, 'utf8')
  const hasBlock = src.includes(START) && src.includes(END)
  const hasComp = src.includes('function DouyinVision(')
  const hasUsage = src.includes(USAGE)
  const fresh = hasBlock && fragmentMatches(src)
  const missing = []
  if (!hasBlock) missing.push('画面板块')
  else if (!fresh) missing.push('新版画面卡片')
  if (!hasComp) missing.push('组件')
  if (!hasUsage) missing.push('页内引用')
  return {
    file,
    ok: missing.length === 0,
    hasBlock,
    hasComp,
    hasUsage,
    fresh,
    missing,
    reason: missing.length === 0 ? '面板块在' : `缺 ${missing.join(' / ')}`,
    bytes: statSync(file).size,
  }
}

/** 缺哪块补哪块；锚点不对就什么都不写。 */
export function healClient(file) {
  const before = inspectClient(file)
  if (before.ok) return { ok: true, changed: false, reason: before.reason }

  const src = readFileSync(file, 'utf8')
  const nl = src.includes('\r\n') ? '\r\n' : '\n'
  const stale = src.includes(START)
  if (!stale && count(src, COMP_ANCHOR) !== 1) {
    return { ok: false, changed: false, reason: `组件锚点命中 ${count(src, COMP_ANCHOR)} 次（要 1 次），没动文件` }
  }
  const gridAnchor = `${GRID_HEAD}${nl}        ${GRID_TAIL}`
  if (!src.includes(USAGE) && count(src, gridAnchor) !== 1) {
    return { ok: false, changed: false, reason: `网格锚点命中 ${count(src, gridAnchor)} 次（要 1 次），没动文件` }
  }

  let text = src
  // 旧的一版（整块不在、或者还是老卡片）先整块摘掉，再按最新 fragment 插一份。
  if (stale) {
    const from = text.indexOf(START)
    const to = text.indexOf(END)
    if (from < 0 || to < from) return { ok: false, changed: false, reason: '旧块 marker 不成对，没动文件' }
    text = text.slice(0, from) + text.slice(to + END.length).replace(/^\r?\n/, '')
  }
  if (!text.includes('function DouyinVision(')) {
    text = text.replace(COMP_ANCHOR, `${fragment().replace(/\n/g, nl)}${COMP_ANCHOR}`)
  }
  if (!text.includes(USAGE)) {
    text = text.replace(gridAnchor, `${GRID_HEAD}${nl}        ${USAGE}${nl}        ${GRID_TAIL}`)
  }

  const backup = `${file}.bak-douyinvision-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`
  copyFileSync(file, backup)
  const tmp = `${file}.tmp-douyinvision`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)

  const after = inspectClient(file)
  return {
    ok: after.ok,
    changed: true,
    backup,
    reason: after.ok ? '面板块补回去了' : `写完自检还是缺：${after.missing.join(' / ')}`,
  }
}
