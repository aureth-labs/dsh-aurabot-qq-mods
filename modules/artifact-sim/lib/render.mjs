// 卡片与仓库图片：先拼 SVG，再用 DSH 自带的 sharp（libvips）栅格化成 PNG。
// 布局、配色和尺寸沿用 astrbot_plugin_artifact 的 render.py。

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const INK = '#202d40'
const PAPER = '#fffbf2'
const GOLD = '#f4cf89'
const RUST = '#a33829'
const MUTED = '#576477'
const LINE = '#e1d7c5'
const FONT = 'Microsoft YaHei, PingFang SC, Noto Sans SC, Noto Sans CJK SC, sans-serif'

function num(value) {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 1000) / 1000)
}

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 估算一段文字在给定字号下的宽度，用于像 PIL 的 getlength 一样做截断。 */
function measure(text, size) {
  let width = 0
  for (const ch of Array.from(String(text))) {
    const cp = ch.codePointAt(0)
    if (cp === 0x20) width += size * 0.3
    else if (cp < 0x80) width += size * 0.56
    else if (
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff00 && cp <= 0xffef) ||
      (cp >= 0x3000 && cp <= 0x303f)
    ) {
      width += size
    } else width += size
  }
  return width
}

/** 超过 limit 像素时截断并加省略号。 */
function fit(text, size, limit) {
  const source = String(text)
  if (!limit || measure(source, size) <= limit) return source
  const chars = Array.from(source)
  while (chars.length && measure(chars.join('') + '…', size) > limit) chars.pop()
  return chars.join('') + '…'
}

/** SVG 文本。anchor 对应 PIL 的 l/m/r 水平锚点，垂直方向统一按居中处理。 */
function text(x, y, value, size, color, anchor = 'start', weight = '') {
  const ta = anchor === 'end' ? 'end' : anchor === 'middle' ? 'middle' : 'start'
  const extra = weight ? ` font-weight="${weight}"` : ''
  // 用不换行空格保留连续空格（例如「QQ 123    群 456」）。
  const body = String(value).replace(/ /g, '\u00a0')
  return `<text x="${num(x)}" y="${num(y)}" font-size="${num(size)}" fill="${color}" text-anchor="${ta}" dominant-baseline="central" font-family="${FONT}"${extra}>${esc(body)}</text>`
}

/** 与 PIL render.star 相同的多角星多边形。 */
function star(cx, cy, r, points = 5) {
  const list = []
  for (let i = 0; i < points * 2; i++) {
    const a = (i * Math.PI) / points
    const radius = r * (i % 2 ? 0.45 : 1)
    list.push(`${num(cx + Math.sin(a) * radius)},${num(cy - Math.cos(a) * radius)}`)
  }
  return list.join(' ')
}

function normalizeSharp(mod) {
  if (!mod) return null
  if (typeof mod === 'function') return mod
  if (typeof mod.default === 'function') return mod.default
  if (mod.default && typeof mod.default.default === 'function') return mod.default.default
  return null
}

function bundledSharpPaths(resourcesPath) {
  if (!resourcesPath) return []
  return [
    join(resourcesPath, 'app.asar', 'dsh', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'app.asar.unpacked', 'dsh', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'dsh', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'app', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'app.asar', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'vendor', 'dsh-im', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'vendor', 'deepseek-harness', 'node_modules', 'sharp', 'dist', 'index.mjs'),
  ]
}

async function findSharp(moduleDir) {
  const local = [join(moduleDir || '', 'node_modules', 'sharp', 'dist', 'index.mjs')].filter(
    (p) => moduleDir && existsSync(p),
  )
  for (const file of local) {
    try {
      const sharp = normalizeSharp(await import(pathToFileURL(file).href))
      if (sharp) return sharp
    } catch {
      /* 继续找下一种来源 */
    }
  }
  try {
    const sharp = normalizeSharp(await import('sharp'))
    if (sharp) return sharp
  } catch {
    /* DSH 自带的那份 */
  }
  let resourcesPath = ''
  try {
    resourcesPath = process.resourcesPath || ''
  } catch {
    resourcesPath = ''
  }
  for (const file of bundledSharpPaths(resourcesPath)) {
    try {
      if (!existsSync(file)) continue
      const sharp = normalizeSharp(await import(pathToFileURL(file).href))
      if (sharp) return sharp
    } catch {
      /* 再试下一个位置 */
    }
  }
  return null
}

export class Renderer {
  constructor({ moduleDir = '', log = null, scale = 1.5 } = {}) {
    this.moduleDir = moduleDir
    this.log = log
    this.scale = scale
    this.sharpPromise = null
    this.iconCache = new Map()
  }

  getSharp() {
    if (!this.sharpPromise) this.sharpPromise = findSharp(this.moduleDir).catch(() => null)
    return this.sharpPromise
  }

  #icon(path) {
    if (!path) return ''
    try {
      const stat = statSync(path)
      const hit = this.iconCache.get(path)
      if (hit && hit.mtimeMs === stat.mtimeMs) return hit.uri
      const ext = path.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png'
      const uri = `data:${ext};base64,${readFileSync(path).toString('base64')}`
      this.iconCache.set(path, { mtimeMs: stat.mtimeMs, uri })
      return uri
    } catch {
      return ''
    }
  }

  #plate(item, n, ctx) {
    const violet = item.rarity === 4
    const name = item.name || item.suit
    const light = violet ? '#f6dcff' : '#ffe4a5'
    const dark = violet ? '#36254f' : name.includes('魔女') ? '#582436' : '#543822'
    const mid = violet ? '#9168bc' : name.includes('魔女') ? '#d67b47' : '#cc913e'
    const id = `p${ctx.uid++}`
    ctx.defs.push(
      `<radialGradient id="${id}g" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${light}"/><stop offset="0.5" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/></radialGradient>` +
        `<clipPath id="${id}c"><rect width="${num(n)}" height="${num(n)}" rx="${num(Math.floor(n / 18))}"/></clipPath>`,
    )
    let svg = `<g clip-path="url(#${id}c)"><rect width="${num(n)}" height="${num(n)}" fill="url(#${id}g)"/>`
    for (const t of [0.07, 0.09, 0.19]) {
      const q = Math.trunc(t * n)
      svg += `<circle cx="${num(n / 2)}" cy="${num(n / 2)}" r="${num((n - 2 * q) / 2)}" fill="none" stroke="${violet ? '#dbc2f4' : '#edb679'}" stroke-width="1"/>`
    }
    for (let i = 0; i < 16; i++) {
      const x = n * (0.5 + 0.407 * Math.sin((i * Math.PI) / 8))
      const y = n * (0.5 + 0.407 * Math.cos((i * Math.PI) / 8))
      const r = n * (i % 4 === 0 ? 0.032 : 0.013)
      svg += `<polygon points="${star(x, y, r, 4)}" fill="${violet ? '#f2dfff' : '#ffe6ae'}"/>`
    }
    const uri = this.#icon(item.path)
    if (uri) {
      const size = Math.trunc(0.89 * n)
      const pos = (n - size) / 2
      svg += `<image x="${num(pos)}" y="${num(pos)}" width="${num(size)}" height="${num(size)}" preserveAspectRatio="xMidYMid meet" href="${uri}"/>`
    } else {
      const slot = String(item.slot || '')
      svg += text(n / 2, n * 0.44, Array.from(slot).slice(-1)[0] || '', n * 0.35, PAPER, 'middle')
      svg += text(n / 2, n * 0.7, '待补图', n * 0.078, PAPER, 'middle')
    }
    return svg + '</g>'
  }

  async #png(svg, scale = 2) {
    const sharp = await this.getSharp()
    if (!sharp) {
      throw new Error(
        'sharp 不可用（DSH 版本较旧或精简安装）；圣遗物卡片图渲染不出来，请升级 DSH 或给模块目录放一份 sharp',
      )
    }
    const out = await sharp(Buffer.from(svg, 'utf8'), { density: Math.round(72 * scale) })
      .png({ compressionLevel: 9 })
      .toBuffer()
    if (!Buffer.isBuffer(out) || !out.length) throw new Error('图片栅格化结果为空')
    return out
  }

  async card(item, nick, qq, place) {
    const ctx = { uid: 0, defs: [] }
    const accent = item.rarity === 4 ? '#d7b6ff' : GOLD
    const parts = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="594" viewBox="0 0 1100 594">',
      `<rect width="1100" height="594" fill="${PAPER}"/>`,
      `<rect width="1100" height="109" fill="${INK}"/>`,
      `<rect y="106" width="1100" height="4" fill="${accent}"/>`,
      `<rect x="36" y="28" width="141" height="52" rx="10" fill="${accent}"/>`,
      text(106, 52, fit(`#${String(item.num).padStart(3, '0')}`, 30, 136), 30, INK, 'middle'),
      text(208, 51, fit(item.suit, 45, 620), 45, PAPER),
    ]
    for (let i = 0; i < item.rarity; i++) {
      parts.push(
        `<polygon points="${star(875 + (i + 5 - item.rarity) * 42, 54, 19, 5)}" fill="${accent}"/>`,
      )
    }
    parts.push(`<g transform="translate(36 144)">${this.#plate(item, 334, ctx)}</g>`)
    parts.push(text(408, 166, item.slot, 27, MUTED))
    parts.push(text(512, 166, fit(item.name, 27, 405), 27, MUTED))
    parts.push(`<rect x="946" y="141" width="112" height="52" rx="13" fill="${INK}"/>`)
    parts.push(text(1002, 165, '+' + String(item.level), 32, PAPER, 'middle'))
    parts.push(text(406, 229, fit(item.main, 39, 392), 39, INK))
    parts.push(text(1058, 223, item.value, 54, INK, 'end'))
    parts.push(`<line x1="408" y1="267" x2="1059" y2="267" stroke="${LINE}" stroke-width="2"/>`)
    item.rows.forEach(([k, v, hits], i) => {
      const y = 297 + i * 52
      let c = k.startsWith('暴击') ? RUST : INK
      if (item.dim(i)) c = '#a8a499'
      if (hits) {
        parts.push(`<circle cx="426" cy="${num(y)}" r="17" fill="${c}"/>`)
        parts.push(text(426, y - 2, String(hits), 22, PAPER, 'middle'))
      } else {
        parts.push(
          `<polygon points="${star(426, y, 9, 4)}" fill="${item.dim(i) ? LINE : '#c6a269'}"/>`,
        )
      }
      parts.push(text(467, y - 1, k, 32, c))
      if (item.dim(i)) parts.push(text(760, y, `+${4 * (i - item.initial + 1)} 激活`, 22, c))
      parts.push(text(1059, y - 2, '+' + v, 35, c, 'end'))
    })
    parts.push(`<rect y="508" width="1100" height="86" fill="#f1eadb"/>`)
    parts.push(text(36, 548, fit('@' + nick, 27, 270), 27, INK))
    parts.push(text(322, 550, fit(`QQ ${qq}    ${place}`, 22, 460), 22, MUTED))
    parts.push(text(1059, 548, `双爆分  ${item.cv().toFixed(1)} 分`, 30, RUST, 'end'))
    parts.push(`<defs>${ctx.defs.join('')}</defs></svg>`)
    return this.#png(parts.join(''), this.scale)
  }

  async warehouse(items, nick, page, total) {
    const height = 174 + Math.ceil(items.length / 2) * 256
    const ctx = { uid: 0, defs: [] }
    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="${height}" viewBox="0 0 1440 ${height}">`,
      `<defs><filter id="aura" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="5"/></filter></defs>`,
      `<rect width="1440" height="${height}" fill="#efe9db"/>`,
      `<rect width="1440" height="146" fill="${INK}"/>`,
      `<polygon points="${star(62, 73, 30, 4)}" fill="${GOLD}"/>`,
      text(113, 68, '圣遗物仓库', 51, PAPER),
      text(113, 119, '按双爆分从高到低排序', 21, '#a9b7c9'),
      text(424, 72, fit('@' + nick, 32, 431), 32, GOLD),
      text(925, 72, `持有  ${total} / 200`, 30, PAPER),
      text(1398, 71, `第 ${page} / ${Math.floor((total + 19) / 20)} 页`, 34, GOLD, 'end'),
    ]
    items.forEach((item, j) => {
      const x = 28 + (j % 2) * 702
      const y = 171 + Math.floor(j / 2) * 256
      if (item.level === 20) {
        parts.push(
          `<rect x="${x}" y="${y}" width="682" height="235" rx="18" fill="none" stroke="rgb(255,214,120)" stroke-opacity="0.96" stroke-width="10" filter="url(#aura)"/>`,
        )
      } else if (item.rarity === 4 && item.level === 16) {
        parts.push(
          `<rect x="${x}" y="${y}" width="682" height="235" rx="18" fill="none" stroke="rgb(198,154,255)" stroke-opacity="0.96" stroke-width="10" filter="url(#aura)"/>`,
        )
      }
      parts.push(`<rect x="${x}" y="${y}" width="682" height="235" rx="18" fill="${PAPER}"/>`)
      parts.push(
        text(x + 18, y + 30, fit(`#${String(item.num).padStart(3, '0')}`, 28, 105), 28, item.rarity === 4 ? '#7943a7' : RUST),
      )
      parts.push(text(x + 130, y + 30, fit(item.suit, 26, 273), 26, INK))
      parts.push(text(x + 449, y + 30, '+' + String(item.level), 26, INK, 'middle'))
      parts.push(text(x + 659, y + 30, `双爆 ${item.cv().toFixed(1)}`, 28, RUST, 'end'))
      parts.push(`<line x1="${x + 16}" y1="${y + 58}" x2="${x + 662}" y2="${y + 58}" stroke="${LINE}" stroke-width="2"/>`)
      parts.push(`<g transform="translate(${x + 17} ${y + 75})">${this.#plate(item, 142, ctx)}</g>`)
      parts.push(text(x + 175, y + 95, item.slot, 23, MUTED))
      parts.push(text(x + 175, y + 141, fit(item.main, 23, 190), 23, INK))
      parts.push(text(x + 175, y + 184, item.value, 33, INK))
      parts.push(`<line x1="${x + 367}" y1="${y + 79}" x2="${x + 367}" y2="${y + 213}" stroke="${LINE}" stroke-width="2"/>`)
      item.rows.forEach(([k, v], i) => {
        const cy = y + 88 + 38 * i
        const c = item.dim(i) ? '#a8a499' : k.startsWith('暴击') ? RUST : INK
        parts.push(text(x + 387, cy, k, 26, c))
        parts.push(text(x + 662, cy, '+' + v, 27, c, 'end'))
      })
    })
    parts.push(`<defs>${ctx.defs.join('')}</defs></svg>`)
    return this.#png(parts.join(''), this.scale)
  }
}
