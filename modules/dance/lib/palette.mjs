// 调色板：GIF 只认索引色，所以先把整段动画的颜色压到 256 个。
// 用中位切分（median cut），比固定色板保留更多肤色和衣服的颜色。

const SAMPLE_TARGET = 60000

/** 从若干帧的 RGBA 里取样，做出一张调色板。返回 [[r,g,b], …]。 */
export function buildPalette(buffers, maxColors = 256) {
  const pixels = []
  const total = buffers.reduce((sum, buf) => sum + buf.length / 4, 0)
  const step = Math.max(1, Math.floor(total / SAMPLE_TARGET))
  let seen = 0
  for (const buf of buffers) {
    for (let p = 0; p < buf.length; p += 4) {
      if (seen++ % step) continue
      if (buf[p + 3] < 32) continue // 透明像素不参与配色
      pixels.push([buf[p], buf[p + 1], buf[p + 2]])
    }
  }
  if (!pixels.length) return [[0, 0, 0]]
  const boxes = [makeBox(pixels)]
  while (boxes.length < maxColors) {
    const box = boxes.reduce((a, b) => (b.volume > a.volume ? b : a), boxes[0])
    if (box.volume === 0) break
    const [left, right] = splitBox(box)
    boxes.splice(boxes.indexOf(box), 1, left, right)
  }
  return boxes.map((box) => box.average)
}

function makeBox(pixels) {
  let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0
  for (const [r, g, b] of pixels) {
    if (r < rMin) rMin = r
    if (r > rMax) rMax = r
    if (g < gMin) gMin = g
    if (g > gMax) gMax = g
    if (b < bMin) bMin = b
    if (b > bMax) bMax = b
  }
  const ranges = [rMax - rMin, gMax - gMin, bMax - bMin]
  const channel = ranges.indexOf(Math.max(...ranges))
  const sum = pixels.reduce((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0])
  const count = pixels.length
  return {
    pixels,
    channel,
    volume: ranges[channel] * count,
    average: [Math.round(sum[0] / count), Math.round(sum[1] / count), Math.round(sum[2] / count)],
  }
}

function splitBox(box) {
  const sorted = [...box.pixels].sort((a, b) => a[box.channel] - b[box.channel])
  const middle = Math.floor(sorted.length / 2) || 1
  return [makeBox(sorted.slice(0, middle)), makeBox(sorted.slice(middle))]
}

/** 把一帧 RGBA 映射成索引。alpha 低于 128 的像素用透明索引。 */
export function mapFrame(rgba, palette, transparentIndex = -1) {
  const indices = new Uint8Array(rgba.length / 4)
  const cache = new Map()
  for (let i = 0, p = 0; p < rgba.length; i++, p += 4) {
    if (rgba[p + 3] < 128) {
      indices[i] = transparentIndex >= 0 ? transparentIndex : 0
      continue
    }
    const key = ((rgba[p] >> 3) << 10) | ((rgba[p + 1] >> 3) << 5) | (rgba[p + 2] >> 3)
    let index = cache.get(key)
    if (index === undefined) {
      index = nearest(rgba[p], rgba[p + 1], rgba[p + 2], palette)
      cache.set(key, index)
    }
    indices[i] = index
  }
  return indices
}

function nearest(r, g, b, palette) {
  let best = 0
  let bestDistance = Infinity
  for (let i = 0; i < palette.length; i++) {
    const [pr, pg, pb] = palette[i]
    const dr = r - pr, dg = g - pg, db = b - pb
    const distance = dr * dr + dg * dg + db * db
    if (distance < bestDistance) {
      bestDistance = distance
      best = i
      if (distance === 0) break
    }
  }
  return best
}
