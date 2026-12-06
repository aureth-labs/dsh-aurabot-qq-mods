// 最小可用的 GIF89a 编码器：全局调色板 + 每帧延迟 + 无限循环。
// 只用 Node 自带的东西，写出来的就是 QQ 能直接显示的动图。
//
// 只做我们需要的部分：不写局部调色板，不做帧间差分（每帧都是整幅）。

const HEADER = Buffer.from('GIF89a', 'latin1')

/**
 * @param {object} options
 * @param {number} options.width
 * @param {number} options.height
 * @param {Array<[number, number, number]>} options.palette 最多 256 个颜色
 * @param {Array<{ indices: Uint8Array, delayCs: number, transparentIndex?: number }>} options.frames
 * @param {number} [options.loop] 0 = 无限循环
 */
export function encodeGif({ width, height, palette, frames, loop = 0 }) {
  if (!frames.length) throw new Error('GIF 至少要有一帧')
  if (palette.length > 256) throw new Error('GIF 调色板最多 256 色')
  const tableSize = Math.max(2, 2 ** Math.ceil(Math.log2(Math.max(2, palette.length))))
  const out = [HEADER]

  const screen = Buffer.alloc(7)
  screen.writeUInt16LE(width, 0)
  screen.writeUInt16LE(height, 2)
  // 全局调色板 + 8 位色深，低三位 = 调色板大小指数（2^(n+1)）
  screen[4] = 0x80 | 0x70 | (Math.log2(tableSize) - 1)
  screen[5] = 0
  screen[6] = 0
  out.push(screen)

  const table = Buffer.alloc(tableSize * 3)
  palette.forEach(([r, g, b], i) => {
    table[i * 3] = r
    table[i * 3 + 1] = g
    table[i * 3 + 2] = b
  })
  out.push(table)

  // NETSCAPE2.0：告诉播放器循环几次
  out.push(Buffer.from([0x21, 0xff, 0x0b]), Buffer.from('NETSCAPE2.0', 'latin1'), Buffer.from([0x03, 0x01, loop & 0xff, (loop >> 8) & 0xff, 0x00]))

  for (const frame of frames) {
    const transparent = frame.transparentIndex ?? -1
    const delay = Math.max(1, Math.round(frame.delayCs))
    // 图形控制扩展：处置方式 2（每帧恢复到背景），延迟，透明色索引
    const control = Buffer.from([0x21, 0xf9, 0x04, 0x08 | (transparent >= 0 ? 0x01 : 0x00), delay & 0xff, (delay >> 8) & 0xff, transparent >= 0 ? transparent : 0, 0x00])
    out.push(control)

    const descriptor = Buffer.alloc(10)
    descriptor[0] = 0x2c
    descriptor.writeUInt16LE(0, 1)
    descriptor.writeUInt16LE(0, 3)
    descriptor.writeUInt16LE(width, 5)
    descriptor.writeUInt16LE(height, 7)
    descriptor[9] = 0
    out.push(descriptor)

    const minCodeSize = Math.max(2, Math.ceil(Math.log2(tableSize)))
    out.push(Buffer.from([minCodeSize]))
    const data = lzw(frame.indices, minCodeSize)
    for (let i = 0; i < data.length; i += 255) out.push(Buffer.from([Math.min(255, data.length - i)]), data.subarray(i, i + 255))
    out.push(Buffer.from([0x00]))
  }
  out.push(Buffer.from([0x3b]))
  return Buffer.concat(out)
}

/** GIF 用的 LZW：变长码 + 清屏码，字典满了就重来。 */
function lzw(indices, minCodeSize) {
  const clear = 1 << minCodeSize
  const end = clear + 1
  let codeSize = minCodeSize + 1
  let next = end + 1
  let dict = new Map()
  const bytes = []
  let buffer = 0
  let bits = 0
  const emit = (code) => {
    buffer |= code << bits
    bits += codeSize
    while (bits >= 8) {
      bytes.push(buffer & 0xff)
      buffer >>>= 8
      bits -= 8
    }
  }
  emit(clear)
  let prefix = indices[0] ?? 0
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]
    const key = prefix * 256 + k
    const found = dict.get(key)
    if (found !== undefined) {
      prefix = found
      continue
    }
    emit(prefix)
    if (next < 4096) {
      dict.set(key, next++)
      if (next > 1 << codeSize && codeSize < 12) codeSize++
    } else {
      emit(clear)
      dict = new Map()
      codeSize = minCodeSize + 1
      next = end + 1
    }
    prefix = k
  }
  emit(prefix)
  emit(end)
  if (bits > 0) bytes.push(buffer & 0xff)
  return Buffer.from(bytes)
}
