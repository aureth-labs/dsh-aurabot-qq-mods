// 形象素材：一张全身 PNG，或者一个装着多张姿势 PNG 的文件夹。
// 什么都没给的时候画一个示例形象（小团子），保证装好就能跳一支。

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { decodePng, isPng } from './png.mjs'

export const SAMPLE_NAME = 'figure.png'

/** 找出要用哪些 PNG。返回绝对路径数组；一个都没有就返回空数组。 */
export function resolveFigurePaths(figurePath, moduleDir) {
  const target = String(figurePath || '').trim()
  if (target) {
    const full = resolve(target)
    if (existsSync(full)) {
      if (statSync(full).isDirectory()) {
        return readdirSync(full)
          .filter((name) => extname(name).toLowerCase() === '.png')
          .sort((a, b) => a.localeCompare(b, 'zh'))
          .map((name) => join(full, name))
      }
      return extname(full).toLowerCase() === '.png' ? [full] : []
    }
  }
  const sample = join(moduleDir, 'assets', SAMPLE_NAME)
  return existsSync(sample) ? [sample] : []
}

/** 读成可以直接贴图的姿势列表。 */
export function loadPoses(paths) {
  return paths.map((path) => {
    const bytes = readFileSync(path)
    if (!isPng(bytes)) throw new Error(`${path} 不是 PNG`)
    const image = decodePng(bytes)
    return { ...image, path }
  })
}

// ---------- 示例形象 ----------

const SKIN = [246, 216, 196]
const SKIN_DARK = [232, 190, 168]
const EYE = [58, 52, 54]
const BLUSH = [240, 150, 150]
const SHIRT = [126, 196, 190]
const SHIRT_DARK = [104, 172, 168]

/** 画一只没有依赖的示例形象：圆脑袋、短手短脚，方便一眼看出「在动」。 */
export function placeholderFigure() {
  const width = 220
  const height = 330
  const scale = 2
  const w = width * scale
  const h = height * scale
  const canvas = Buffer.alloc(w * h * 4)
  const put = (x, y, color, alpha = 1) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return
    const p = (y * w + x) * 4
    const a = alpha < 1 ? Math.round(canvas[p + 3] * (1 - alpha) + alpha * 255) : 255
    if (alpha < 1) {
      canvas[p] = Math.round(color[0] * alpha + canvas[p] * (1 - alpha))
      canvas[p + 1] = Math.round(color[1] * alpha + canvas[p + 1] * (1 - alpha))
      canvas[p + 2] = Math.round(color[2] * alpha + canvas[p + 2] * (1 - alpha))
    } else {
      canvas[p] = color[0]
      canvas[p + 1] = color[1]
      canvas[p + 2] = color[2]
    }
    canvas[p + 3] = a
  }
  const ellipse = (cx, cy, rx, ry, color, alpha = 1) => {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x - cx) / rx
        const dy = (y - cy) / ry
        if (dx * dx + dy * dy <= 1) put(x, y, color, alpha)
      }
    }
  }

  // 腿
  ellipse(88 * scale, 292 * scale, 16 * scale, 26 * scale, SKIN_DARK)
  ellipse(132 * scale, 292 * scale, 16 * scale, 26 * scale, SKIN_DARK)
  // 衣服（身体）
  ellipse(110 * scale, 238 * scale, 62 * scale, 58 * scale, SHIRT)
  ellipse(110 * scale, 250 * scale, 46 * scale, 40 * scale, SHIRT_DARK, 0.35)
  // 手
  ellipse(46 * scale, 226 * scale, 14 * scale, 22 * scale, SKIN_DARK)
  ellipse(174 * scale, 226 * scale, 14 * scale, 22 * scale, SKIN_DARK)
  // 头
  ellipse(110 * scale, 118 * scale, 72 * scale, 70 * scale, SKIN)
  // 刘海
  ellipse(110 * scale, 74 * scale, 70 * scale, 34 * scale, [96, 78, 74])
  // 眼睛
  ellipse(84 * scale, 122 * scale, 9 * scale, 11 * scale, EYE)
  ellipse(136 * scale, 122 * scale, 9 * scale, 11 * scale, EYE)
  ellipse(87 * scale, 118 * scale, 3 * scale, 3 * scale, [255, 255, 255])
  ellipse(139 * scale, 118 * scale, 3 * scale, 3 * scale, [255, 255, 255])
  // 腮红
  ellipse(62 * scale, 148 * scale, 12 * scale, 8 * scale, BLUSH, 0.55)
  ellipse(158 * scale, 148 * scale, 12 * scale, 8 * scale, BLUSH, 0.55)
  // 嘴
  ellipse(110 * scale, 158 * scale, 10 * scale, 6 * scale, [188, 112, 112], 0.8)

  return { width, height, rgba: downsample(canvas, w, h, scale) }
}

function downsample(source, width, height, factor) {
  const outW = width / factor
  const outH = height / factor
  const rgba = Buffer.alloc(outW * outH * 4)
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const p = ((y * factor + dy) * width + (x * factor + dx)) * 4
          const alpha = source[p + 3] / 255
          r += source[p] * alpha
          g += source[p + 1] * alpha
          b += source[p + 2] * alpha
          a += source[p + 3]
        }
      }
      const n = factor * factor
      const out = (y * outW + x) * 4
      const alphaSum = a / n
      rgba[out] = alphaSum ? Math.round(r / (alphaSum / 255) / n) : 0
      rgba[out + 1] = alphaSum ? Math.round(g / (alphaSum / 255) / n) : 0
      rgba[out + 2] = alphaSum ? Math.round(b / (alphaSum / 255) / n) : 0
      rgba[out + 3] = Math.round(alphaSum)
    }
  }
  return rgba
}
