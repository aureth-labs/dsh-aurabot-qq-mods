// 纯 JS 的 PNG / GIF 实现最容易悄悄写坏，所以这里既验自己的编码器，
// 也用一个独立写的 GIF 解码器把字节读回来对像素。

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { decodePng, encodePng, isPng } from '../lib/png.mjs'
import { encodeGif } from '../lib/gif.mjs'
import { buildPalette, mapFrame } from '../lib/palette.mjs'
import { PRESETS, frameStates, listPresets, resolveMotion } from '../lib/motion.mjs'
import { parseAsk } from '../lib/ask.mjs'
import { createCanvas, fitSprite } from '../lib/transform.mjs'
import { placeholderFigure } from '../lib/figure.mjs'
import { renderDance, renderFrames } from '../lib/render.mjs'

describe('PNG', () => {
  it('编码后能原样解回来，alpha 也不丢', () => {
    const width = 7
    const height = 5
    const rgba = new Uint8Array(width * height * 4)
    for (let i = 0; i < rgba.length; i += 1) rgba[i] = (i * 37 + 11) % 256
    for (let p = 0; p < width * height; p += 6) rgba[p * 4 + 3] = 0

    const png = encodePng({ width, height, rgba })
    assert.ok(isPng(png), '编码结果应该有 PNG magic')

    const back = decodePng(png)
    assert.equal(back.width, width)
    assert.equal(back.height, height)
    assert.deepEqual(Array.from(back.rgba), Array.from(rgba))
  })

  it('不是 PNG 的字节会被拒绝', () => {
    assert.equal(isPng(new Uint8Array([1, 2, 3, 4])), false)
    assert.throws(() => decodePng(new Uint8Array([1, 2, 3, 4])), /不是 PNG/)
  })
})

describe('GIF', () => {
  it('LZW 往返：写进去的索引能一模一样读出来', () => {
    const width = 8
    const height = 8
    const palette = [
      [0, 0, 0],
      [255, 255, 255],
      [220, 60, 60],
      [60, 120, 220],
    ]
    const frames = [0, 1, 2].map((n) => {
      const indices = new Uint8Array(width * height)
      for (let i = 0; i < indices.length; i += 1) indices[i] = (i + n * 3) % 4
      return { indices, delayCs: 8 }
    })

    const gif = encodeGif({ width, height, palette, frames, loop: 0 })
    assert.equal(String.fromCharCode(...gif.slice(0, 6)), 'GIF89a')
    assert.equal(gif[gif.length - 1], 0x3b, '结尾要有 0x3B')

    const back = decodeGif(gif)
    assert.equal(back.width, width)
    assert.equal(back.height, height)
    assert.equal(back.loopCount, 0)
    assert.equal(back.frames.length, frames.length)
    for (let f = 0; f < frames.length; f += 1) {
      assert.deepEqual(
        Array.from(back.frames[f].indices),
        Array.from(frames[f].indices),
        `第 ${f} 帧像素不一致`,
      )
    }
  })

  it('透明帧会带上透明索引', () => {
    const canvas = createCanvas(4, 4, [0, 0, 0, 0])
    const palette = buildPalette([canvas], 255)
    const transparentIndex = palette.length
    const table = [...palette, [0, 0, 0]]
    const gif = encodeGif({
      width: 4,
      height: 4,
      palette: table,
      frames: [{ indices: mapFrame(canvas, table, transparentIndex), delayCs: 10, transparentIndex }],
      loop: 0,
    })
    const back = decodeGif(gif)
    assert.equal(back.frames[0].transparentIndex, transparentIndex)
    assert.ok(back.frames[0].indices.every((index) => index === transparentIndex))
  })
})

describe('动作资源', () => {
  it('每个内置舞步都能算帧，帧数和 fps × 时长 对得上', () => {
    for (const id of Object.keys(PRESETS)) {
      const motion = resolveMotion({ motion: id })
      const states = frameStates(motion)
      assert.equal(states.length, motion.frames)
      assert.equal(motion.frames, Math.max(2, Math.round(motion.fps * motion.seconds)))
    }
  })

  it('首尾接得上，所以 GIF 能无缝循环', () => {
    const motion = resolveMotion({ motion: 'sway' })
    const states = frameStates(motion)
    const first = states[0]
    const last = states[states.length - 1]
    assert.equal(first.offsetX, 0)
    assert.equal(first.offsetY, 0)
    // 最后一帧离起点只差一个时间步，不该突然归零
    const step = (motion.sway * Math.PI * 2) / motion.frames
    assert.ok(Math.abs(last.offsetX) <= step + 0.01)
    assert.ok(Math.abs(last.offsetX) > 0)
  })

  it('离谱参数会被夹到安全范围', () => {
    const motion = resolveMotion({ motion: 'sway' }, { fps: 1000, seconds: 999 })
    assert.equal(motion.fps, 24)
    assert.equal(motion.seconds, 10)

    // 认不出的舞步退回默认那支
    const fallback = resolveMotion({ motion: '不存在的舞' })
    assert.equal(fallback.name, '摇摆')
    assert.equal(fallback.fps, 12)
  })

  it('列表给的是 id / 名字 / 说明', () => {
    const list = listPresets()
    assert.equal(list.length, Object.keys(PRESETS).length)
    for (const item of list) {
      assert.ok(item.id && item.name && item.description)
    }
  })
})

describe('渲染', () => {
  it('示例形象能撑着跳完一支，输出是合法 GIF', () => {
    const figure = placeholderFigure()
    assert.ok(figure.width > 0 && figure.height > 0)
    assert.equal(figure.rgba.length, figure.width * figure.height * 4)

    const motion = resolveMotion({ motion: 'nod' }, { fps: 6, seconds: 1 })
    const gif = renderDance({ poses: [figure], motion, width: 64, height: 84 })
    assert.equal(String.fromCharCode(...gif.slice(0, 6)), 'GIF89a')

    const back = decodeGif(gif)
    assert.equal(back.width, 64)
    assert.equal(back.height, 84)
    assert.equal(back.frames.length, motion.frames)
    for (const frame of back.frames) {
      assert.equal(frame.indices.length, 64 * 84)
    }
  })

  it('透明背景不会画出底色', () => {
    const figure = placeholderFigure()
    const motion = resolveMotion({ motion: 'bounce' }, { fps: 4, seconds: 1 })
    const { frames } = renderFrames({ poses: [figure], motion, width: 40, height: 52, transparent: true })
    assert.equal(frames[0][3], 0, '左上角应该全透明')
  })

  it('没有形象素材时直接报错，而不是输出一路黑图', () => {
    const motion = resolveMotion({ motion: 'sway' })
    assert.throws(() => renderFrames({ poses: [], motion }), /形象/)
  })

  it('形象按画幅等比缩，不会撑破边框', () => {
    const sprite = fitSprite(placeholderFigure(), 100, 100)
    assert.ok(sprite.width <= 100 && sprite.height <= 100)
  })
})

describe('聊天里那句「跳舞」', () => {
  it('常见说法都认', () => {
    for (const text of ['跳舞', '跳个舞', '跳一个', '跳一段', '扭一个', '跳舞！', ' 跳舞 ']) {
      assert.deepEqual(parseAsk(text), { motion: '' }, text)
    }
  })

  it('能指定舞步（id 或中文名都行）', () => {
    assert.equal(parseAsk('跳舞 蹦迪').motion, 'bounce')
    assert.equal(parseAsk('跳舞 bounce').motion, 'bounce')
    assert.equal(parseAsk('跳个舞 踏步').motion, 'step')
    assert.equal(parseAsk('跳个舞 step').motion, 'step')
  })

  it('只是提到跳舞不算，得是在让她跳', () => {
    assert.equal(parseAsk('你刚才跳舞好可爱'), null)
    assert.equal(parseAsk('我不想跳舞'), null)
    assert.equal(parseAsk('跳舞 喝奶茶'), null)
    assert.equal(parseAsk(''), null)
  })
})

/** 独立实现的最小 GIF 解码器：只为验证字节，不依赖被测代码。 */
function decodeGif(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const head = String.fromCharCode(...u8.slice(0, 6))
  if (!head.startsWith('GIF8')) throw new Error(`不是 GIF：${head}`)
  let p = 6
  const width = u8[p] | (u8[p + 1] << 8)
  const height = u8[p + 2] | (u8[p + 3] << 8)
  p += 4
  const packed = u8[p]
  p += 3 // 全局色表标志 + 背景索引 + 像素宽高比

  let palette = []
  if (packed & 0x80) {
    const size = 1 << ((packed & 7) + 1)
    for (let i = 0; i < size; i += 1) {
      palette.push([u8[p], u8[p + 1], u8[p + 2]])
      p += 3
    }
  }

  const frames = []
  let loopCount = null
  let pendingDelay = 0
  let pendingTrans = -1

  const readSubBlocks = () => {
    const parts = []
    for (;;) {
      const size = u8[p]
      p += 1
      if (!size) break
      parts.push(u8.slice(p, p + size))
      p += size
    }
    const total = parts.reduce((sum, part) => sum + part.length, 0)
    const out = new Uint8Array(total)
    let offset = 0
    for (const part of parts) {
      out.set(part, offset)
      offset += part.length
    }
    return out
  }

  while (p < u8.length) {
    const kind = u8[p]
    if (kind === 0x3b) break
    p += 1
    if (kind === 0x21) {
      const label = u8[p]
      p += 1
      if (label === 0xf9) {
        const size = u8[p]
        p += 1
        const flags = u8[p]
        pendingDelay = u8[p + 1] | (u8[p + 2] << 8)
        pendingTrans = flags & 1 ? u8[p + 3] : -1
        p += size
        if (u8[p] === 0) p += 1
      } else if (label === 0xff) {
        const size = u8[p]
        p += 1
        const app = String.fromCharCode(...u8.slice(p, p + size))
        p += size
        const data = readSubBlocks()
        if (app.startsWith('NETSCAPE') && data.length >= 3) loopCount = data[1] | (data[2] << 8)
      } else {
        readSubBlocks()
      }
      continue
    }
    if (kind === 0x2c) {
      const left = u8[p] | (u8[p + 1] << 8)
      const top = u8[p + 2] | (u8[p + 3] << 8)
      const frameWidth = u8[p + 4] | (u8[p + 5] << 8)
      const frameHeight = u8[p + 6] | (u8[p + 7] << 8)
      const framePacked = u8[p + 8]
      p += 9
      if (framePacked & 0x80) p += 3 * (1 << ((framePacked & 7) + 1))
      const minCodeSize = u8[p]
      p += 1
      const data = readSubBlocks()
      frames.push({
        left,
        top,
        width: frameWidth,
        height: frameHeight,
        delayCs: pendingDelay,
        transparentIndex: pendingTrans,
        indices: lzwDecode(minCodeSize, data, frameWidth * frameHeight),
      })
      pendingDelay = 0
      pendingTrans = -1
      continue
    }
    throw new Error(`GIF 里认不出的块：0x${kind.toString(16)}`)
  }

  return { width, height, palette, loopCount, frames }
}

function lzwDecode(minCodeSize, data, expected) {
  const clear = 1 << minCodeSize
  const end = clear + 1
  let codeSize = minCodeSize + 1
  let dict = []
  let bitPos = 0
  let prev = null

  const reset = () => {
    dict = []
    for (let i = 0; i < clear; i += 1) dict.push([i])
    dict.push(null)
    dict.push(null)
    codeSize = minCodeSize + 1
    prev = null
  }

  const readCode = () => {
    let code = 0
    for (let i = 0; i < codeSize; i += 1) {
      const byte = data[bitPos >> 3]
      if (byte === undefined) return -1
      code |= ((byte >> (bitPos & 7)) & 1) << i
      bitPos += 1
    }
    return code
  }

  const out = []
  reset()
  for (;;) {
    const code = readCode()
    if (code === -1 || code === end) break
    if (code === clear) {
      reset()
      continue
    }
    let entry
    if (code < dict.length && dict[code]) entry = dict[code].slice()
    else if (prev) entry = [...prev, prev[0]]
    else break
    out.push(...entry)
    if (prev) dict.push([...prev, entry[0]])
    if (dict.length === 1 << codeSize && codeSize < 12) codeSize += 1
    prev = entry
  }
  return out.slice(0, expected)
}
