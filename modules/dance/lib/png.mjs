// PNG 解码与编码：只为了「把主人给的全身图读成像素」和「把示例形象写出来」。
// 没有外部依赖，解压和 CRC 都用 node:zlib 自带的能力。
//
// 支持：8/16 位灰阶、真彩、带 alpha 的真彩，以及 1/2/4/8 位调色板图（含 tRNS）。
// 不支持：交错（Adam7）。遇到就明确报错，让用户另存一张，而不是猜。

import { crc32, deflateSync, inflateSync } from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

export function isPng(bytes) {
  return bytes.length > 8 && bytes.subarray(0, 8).equals(SIGNATURE)
}

/** 读一张 PNG，返回 { width, height, rgba }，rgba 是 width*height*4 的 Buffer。 */
export function decodePng(bytes) {
  if (!isPng(bytes)) throw new Error('不是 PNG 文件')
  const head = { width: 0, height: 0, depth: 8, colorType: 6, interlace: 0 }
  let palette = null
  let trns = null
  const chunks = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const body = bytes.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      head.width = body.readUInt32BE(0)
      head.height = body.readUInt32BE(4)
      head.depth = body[8]
      head.colorType = body[9]
      if (body[10] !== 0) throw new Error('PNG 压缩方式不支持')
      if (body[11] !== 0) throw new Error('PNG 滤波方式不支持')
      head.interlace = body[12]
    } else if (type === 'PLTE') {
      palette = body
    } else if (type === 'tRNS') {
      trns = body
    } else if (type === 'IDAT') {
      chunks.push(body)
    } else if (type === 'IEND') {
      break
    }
  }
  if (!head.width || !head.height) throw new Error('PNG 缺少 IHDR')
  if (!chunks.length) throw new Error('PNG 没有图像数据')
  if (head.interlace !== 0) throw new Error('不支持交错 PNG，请另存为非交错')
  const channels = CHANNELS[head.colorType]
  if (!channels) throw new Error(`PNG 颜色类型 ${head.colorType} 不支持`)
  if (head.colorType === 3 && !palette) throw new Error('PNG 缺调色板')
  if (head.colorType !== 3 && head.depth !== 8 && head.depth !== 16) throw new Error(`PNG 位深 ${head.depth} 不支持`)

  const raw = inflateSync(Buffer.concat(chunks))
  const bitsPerPixel = channels * head.depth
  const stride = Math.ceil((head.width * bitsPerPixel) / 8)
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8))
  const pixels = unfilter(raw, head.height, stride, bpp)
  return { width: head.width, height: head.height, rgba: toRgba(pixels, head, palette, trns, stride) }
}

function unfilter(raw, height, stride, bpp) {
  const out = Buffer.alloc(stride * height)
  let src = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[src++]
    const line = y * stride
    const prev = line - stride
    for (let x = 0; x < stride; x++) {
      const cur = raw[src++]
      const left = x >= bpp ? out[line + x - bpp] : 0
      const up = y > 0 ? out[prev + x] : 0
      const upLeft = y > 0 && x >= bpp ? out[prev + x - bpp] : 0
      let value
      if (filter === 0) value = cur
      else if (filter === 1) value = cur + left
      else if (filter === 2) value = cur + up
      else if (filter === 3) value = cur + ((left + up) >> 1)
      else if (filter === 4) value = cur + paeth(left, up, upLeft)
      else throw new Error(`PNG 滤波类型 ${filter} 不支持`)
      out[line + x] = value & 0xff
    }
  }
  return out
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

function toRgba(pixels, head, palette, trns, stride) {
  const { width, height, depth, colorType } = head
  const rgba = Buffer.alloc(width * height * 4)
  const sample = (x, channel) => {
    // 16 位只取高字节：屏幕上够用，也省一半代码。
    if (depth === 16) return pixels[x * 6 + channel * 2]
    return pixels[x * 3 + channel] ?? pixels[x]
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const out = (y * width + x) * 4
      if (colorType === 3) {
        const index = readIndex(pixels, y, x, depth, stride)
        if (!palette || index * 3 + 2 >= palette.length) throw new Error('PNG 调色板索引越界')
        rgba[out] = palette[index * 3]
        rgba[out + 1] = palette[index * 3 + 1]
        rgba[out + 2] = palette[index * 3 + 2]
        rgba[out + 3] = trns && index < trns.length ? trns[index] : 255
      } else if (colorType === 0) {
        const gray = depth === 16 ? pixels[y * stride + x * 2] : pixels[y * stride + x]
        rgba[out] = rgba[out + 1] = rgba[out + 2] = gray
        rgba[out + 3] = trns && gray === trns.readUInt16BE(0) >> 8 ? 0 : 255
      } else if (colorType === 2) {
        const base = y * stride + x * (depth === 16 ? 6 : 3)
        const step = depth === 16 ? 2 : 1
        rgba[out] = pixels[base]
        rgba[out + 1] = pixels[base + step]
        rgba[out + 2] = pixels[base + step * 2]
        const [tr, tg, tb] = trns ? [trns.readUInt16BE(0) >> 8, trns.readUInt16BE(2) >> 8, trns.readUInt16BE(4) >> 8] : [0, 0, 0]
        rgba[out + 3] = trns && rgba[out] === tr && rgba[out + 1] === tg && rgba[out + 2] === tb ? 0 : 255
      } else if (colorType === 4) {
        const base = y * stride + x * (depth === 16 ? 4 : 2)
        const step = depth === 16 ? 2 : 1
        rgba[out] = rgba[out + 1] = rgba[out + 2] = pixels[base]
        rgba[out + 3] = pixels[base + step]
      } else {
        const base = y * stride + x * (depth === 16 ? 8 : 4)
        const step = depth === 16 ? 2 : 1
        rgba[out] = pixels[base]
        rgba[out + 1] = pixels[base + step]
        rgba[out + 2] = pixels[base + step * 2]
        rgba[out + 3] = pixels[base + step * 3]
      }
    }
  }
  return rgba
}

function readIndex(pixels, y, x, depth, stride) {
  const line = y * stride
  if (depth === 8) return pixels[line + x]
  const bit = x * depth
  const byte = pixels[line + (bit >> 3)]
  const shift = 8 - depth - (bit & 7)
  return (byte >> shift) & ((1 << depth) - 1)
}

/** 把 RGBA 编成 PNG。给示例形象和测试用。 */
export function encodePng({ width, height, rgba }) {
  if (!width || !height) throw new Error('PNG 宽高不能为 0')
  if (rgba.length < width * height * 4) throw new Error('RGBA 数据不够一帧')
  const src = Buffer.isBuffer(rgba) ? rgba : Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    src.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const parts = [SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]
  return Buffer.concat(parts)
}

function chunk(type, body) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0)
  return Buffer.concat([head, body, tail])
}
