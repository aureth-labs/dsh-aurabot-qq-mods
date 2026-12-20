// 姿势图库的目录检索：只查名字和角度，不碰图片文件。
// 用途：她要一个不好描述的动作时，先在这里按关键词找姿势名，再把动作写成文字塞进提示词。
import { readFileSync, statSync } from 'node:fs'

// 表头顺序在 catalog.csv 里固定：id, 体系, 分类, 姿势编号, 姿势名称, 角度, 图片
const COLS = ['id', '体系', '分类', '编号', '名称', '角度', '图片']

/** 解析 CSV（字段里可能有引号包着的逗号）。 */
export function parseCatalog(text) {
  const rows = []
  const lines = String(text || '').split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    const cells = []
    let cur = ''
    let quoted = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') {
          cur += '"'
          i++
        } else quoted = !quoted
      } else if (ch === ',' && !quoted) {
        cells.push(cur)
        cur = ''
      } else cur += ch
    }
    cells.push(cur)
    if (cells[0] === 'id') continue
    const row = {}
    COLS.forEach((k, i) => (row[k] = (cells[i] || '').trim()))
    if (row.名称) rows.push(row)
  }
  return rows
}

/** 读一次目录，按文件修改时间缓存，目录换了或改了才会重读。 */
const cache = new Map()
export function loadCatalog(path) {
  const p = String(path || '').trim()
  if (!p) return { rows: [], error: '没配目录路径' }
  try {
    const st = statSync(p)
    const hit = cache.get(p)
    if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.value
    const rows = parseCatalog(readFileSync(p, 'utf8'))
    const value = { rows, error: '' }
    cache.set(p, { mtime: st.mtimeMs, size: st.size, value })
    return value
  } catch (error) {
    return { rows: [], error: `读不到目录：${error.message}` }
  }
}

/** 角度归一：正/正面/正面像 都算正面。 */
export function normalizeAngle(angle) {
  const a = String(angle || '').trim()
  if (!a) return ''
  if (/^(正|正面|正面像|front)$/iu.test(a)) return '正面'
  if (/^(斜侧|侧四十五|diag|quarter)$/iu.test(a)) return '斜侧'
  if (/^(侧|侧面|side)$/iu.test(a)) return '侧面'
  if (/^(俯视|上往下|high)$/iu.test(a)) return '俯视'
  if (/^(仰视|下往上|low)$/iu.test(a)) return '仰视'
  return a
}

/**
 * 按关键词搜姿势。多个词用空格分开，全部命中才算（在体系/分类/名称里找）。
 * 同一个姿势的多个角度会合并成一条，方便先挑姿势再挑角度。
 */
export function searchPoses(rows, keyword, { angle = '', limit = 8 } = {}) {
  const words = String(keyword || '')
    .split(/[\s,，]+/u)
    .map((w) => w.trim())
    .filter(Boolean)
  if (!words.length) return []
  const want = normalizeAngle(angle)
  const hit = (rows || []).filter((r) => {
    const hay = `${r.体系} ${r.分类} ${r.名称}`
    return words.every((w) => hay.includes(w))
  })
  const filtered = want ? hit.filter((r) => normalizeAngle(r.角度) === want) : hit

  // 按姿势名合组，保留出现顺序
  const groups = new Map()
  for (const r of filtered) {
    const key = r.名称
    if (!groups.has(key)) groups.set(key, { name: key, 分类: r.分类, 体系: r.体系, 编号: r.编号, angles: [] })
    groups.get(key).angles.push(r.角度)
  }
  const order = { 正面: 0, 斜侧: 1, 侧面: 2, 俯视: 3, 仰视: 4 }
  const list = [...groups.values()].map((g) => ({
    ...g,
    angles: [...new Set(g.angles)].sort((a, b) => (order[a] ?? 9) - (order[b] ?? 9)),
  }))
  const max = Math.max(1, Math.min(40, Number(limit) || 8))
  return list.slice(0, max)
}

/** 结果排成她能直接读的一段话。 */
export function formatPoses(list, { keyword = '', total = 0 } = {}) {
  if (!list.length) return `「${keyword}」没找到。换个词试试，比如「坐」「跪」「抱」「前倾」「回头」。`
  const lines = [`「${keyword}」找到 ${list.length} 组${total ? `（目录共 ${total} 条）` : ''}：`]
  for (const g of list) {
    lines.push(`- ${g.name}｜${g.角度 ?? ''}${g.angles.join(' / ')}｜${g.分类}`)
  }
  lines.push('', '挑一组，把动作写成文字：谁朝哪、手放哪、膝盖朝哪、重心在哪只脚。')
  return lines.join('\n')
}
