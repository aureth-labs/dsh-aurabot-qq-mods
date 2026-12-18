// 画布与贴图：把一张（或一组姿势的）形象按每帧的位移、旋转、挤压贴到画面上。
// 旋转是围绕「脚底中心」做的，看起来才像人站着扭，而不是图片在飘。

/** 新建画布。背景色带 alpha，透明模式下 alpha 为 0。 */
export function createCanvas(width, height, background = [255, 255, 255, 255]) {
  const buf = Buffer.alloc(width * height * 4)
  const [r, g, b, a] = background
  for (let p = 0; p < buf.length; p += 4) {
    buf[p] = r
    buf[p + 1] = g
    buf[p + 2] = b
    buf[p + 3] = a
  }
  return buf
}

/**
 * 把 sprite 贴到画布上。
 * @param {Buffer} canvas 目标 RGBA
 * @param {{width:number,height:number}} box 画布尺寸
 * @param {{width:number,height:number,rgba:Buffer}} sprite 形象
 * @param {object} options anchorX/anchorY 贴图锚点（0~1，默认脚底中心）、offsetX/offsetY 平移、rotation 弧度、scaleX/scaleY 缩放
 */
export function drawSprite(canvas, box, sprite, options = {}) {
  const { anchorX = 0.5, anchorY = 1, offsetX = 0, offsetY = 0, rotation = 0, scaleX = 1, scaleY = 1 } = options
  const ax = box.width / 2 + offsetX
  const ay = box.height - offsetY
  const originX = sprite.width * anchorX
  const originY = sprite.height * anchorY
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)

  // 先在贴图坐标系里算包围盒，再映射回画布，少扫很多空像素。
  const corners = [
    [0, 0], [sprite.width, 0], [0, sprite.height], [sprite.width, sprite.height],
  ].map(([x, y]) => {
    const dx = (x - originX) * scaleX
    const dy = (y - originY) * scaleY
    return [ax + dx * cos - dy * sin, ay + dx * sin + dy * cos]
  })
  const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))))
  const maxX = Math.min(box.width - 1, Math.ceil(Math.max(...corners.map((c) => c[0]))))
  const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))))
  const maxY = Math.min(box.height - 1, Math.ceil(Math.max(...corners.map((c) => c[1]))))

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x - ax
      const dy = y - ay
      // 逆变换：画布坐标 → 贴图坐标
      const rx = dx * cos + dy * sin
      const ry = -dx * sin + dy * cos
      const sx = Math.floor(rx / scaleX + originX)
      const sy = Math.floor(ry / scaleY + originY)
      if (sx < 0 || sy < 0 || sx >= sprite.width || sy >= sprite.height) continue
      const s = (sy * sprite.width + sx) * 4
      const alpha = sprite.rgba[s + 3] / 255
      if (alpha === 0) continue
      const d = (y * box.width + x) * 4
      if (alpha >= 1) {
        canvas[d] = sprite.rgba[s]
        canvas[d + 1] = sprite.rgba[s + 1]
        canvas[d + 2] = sprite.rgba[s + 2]
        canvas[d + 3] = 255
        continue
      }
      canvas[d] = Math.round(sprite.rgba[s] * alpha + canvas[d] * (1 - alpha))
      canvas[d + 1] = Math.round(sprite.rgba[s + 1] * alpha + canvas[d + 1] * (1 - alpha))
      canvas[d + 2] = Math.round(sprite.rgba[s + 2] * alpha + canvas[d + 2] * (1 - alpha))
      canvas[d + 3] = Math.round(255 * alpha + canvas[d + 3] * (1 - alpha))
    }
  }
  return canvas
}

/** 等比缩放一张贴图到指定高度，保持像素的透明边缘。 */
export function fitSprite(sprite, maxWidth, maxHeight) {
  const scale = Math.min(maxWidth / sprite.width, maxHeight / sprite.height, 1)
  if (scale >= 1) return sprite
  const width = Math.max(1, Math.round(sprite.width * scale))
  const height = Math.max(1, Math.round(sprite.height * scale))
  const rgba = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(sprite.height - 1, Math.floor(y / scale))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(sprite.width - 1, Math.floor(x / scale))
      const s = (sy * sprite.width + sx) * 4
      const d = (y * width + x) * 4
      rgba[d] = sprite.rgba[s]
      rgba[d + 1] = sprite.rgba[s + 1]
      rgba[d + 2] = sprite.rgba[s + 2]
      rgba[d + 3] = sprite.rgba[s + 3]
    }
  }
  return { width, height, rgba }
}
