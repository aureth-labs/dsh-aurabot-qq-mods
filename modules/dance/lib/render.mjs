// 把「形象 + 动作」渲染成一段 GIF。纯 CPU，不联网、不起外部程序。

import { encodeGif } from './gif.mjs'
import { frameStates } from './motion.mjs'
import { buildPalette, mapFrame } from './palette.mjs'
import { createCanvas, drawSprite, fitSprite } from './transform.mjs'

/**
 * 算出每一帧的像素。
 * @returns {{ width:number, height:number, frames: Buffer[], fps:number }}
 */
export function renderFrames({ poses, motion, width = 260, height = 340, transparent = false, background = [247, 242, 232] }) {
  if (!poses.length) throw new Error('没有可用的形象素材')
  const box = { width, height }
  const sprites = poses.map((pose) => fitSprite(pose, Math.round(width * 0.92), Math.round(height * 0.9)))
  const fill = transparent ? [0, 0, 0, 0] : [background[0], background[1], background[2], 255]
  const frames = []
  for (const state of frameStates(motion)) {
    const canvas = createCanvas(width, height, fill)
    const sprite = sprites[Math.min(state.poseIndex, sprites.length - 1)]
    drawSprite(canvas, box, sprite, {
      offsetX: state.offsetX,
      offsetY: state.offsetY,
      rotation: state.rotation,
      scaleX: state.scaleX,
      scaleY: state.scaleY,
    })
    frames.push(canvas)
  }
  return { width, height, frames, fps: motion.fps }
}

/** 帧 → GIF 字节。transparent 时留一个透明色，其余最多 255 色。 */
export function encodeFrames({ width, height, frames, fps }, { transparent = false } = {}) {
  const maxColors = transparent ? 255 : 256
  const palette = buildPalette(frames, maxColors)
  const transparentIndex = transparent ? palette.length : -1
  const table = transparent ? [...palette, [0, 0, 0]] : palette
  const delayCs = Math.max(2, Math.round(100 / fps))
  const gifFrames = frames.map((frame) => ({ indices: mapFrame(frame, table, transparentIndex), delayCs, transparentIndex }))
  return encodeGif({ width, height, palette: table, frames: gifFrames, loop: 0 })
}

/** 一步到位：形象 + 动作 → GIF 字节。 */
export function renderDance(options) {
  const rendered = renderFrames(options)
  return encodeFrames(rendered, { transparent: options.transparent })
}
