// 图片从哪里来：网络地址直接给模型；本地文件读出来转 base64。
// 只读文件头判断格式和尺寸，不把整张图读进内存（除非要转 base64）。
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import { extname } from 'node:path'

const MAX_BYTES = 12 * 1024 * 1024

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** 从文件头读宽高；认不出给 [0,0]。 */
export function dimsOf(buf) {
  try {
    if (buf.slice(1, 4).toString('ascii') === 'PNG') return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) { i++; continue }
        const m = buf[i + 1]
        const len = buf.readUInt16BE(i + 2)
        if (m >= 0xc0 && m <= 0xc3) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)]
        i += 2 + len
      }
    }
    if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
      const fmt = buf.slice(12, 16).toString('ascii')
      if (fmt === 'VP8X') {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
        return [w, h]
      }
      if (fmt === 'VP8 ') return [buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff]
    }
  } catch {}
  return [0, 0]
}

/** 宽高 → 最简比例（3:4、16:9 这种）。 */
export function ratioOf(w, h) {
  if (!w || !h) return ''
  const g = (a, b) => (b ? g(b, a % b) : a)
  const d = g(w, h)
  const rw = w / d
  const rh = h / d
  if (rw > 12 || rh > 12) {
    const r = w / h
    const table = [[1, 1], [4, 3], [3, 4], [3, 2], [2, 3], [16, 9], [9, 16], [21, 9]]
    let best = '约 ' + r.toFixed(2)
    let gap = 9
    for (const [a, b] of table) {
      const g2 = Math.abs(r - a / b)
      if (g2 < gap) { gap = g2; best = `${a}:${b}` }
    }
    return best
  }
  return `${rw}:${rh}`
}

/**
 * 认一个图片来源。
 * - http(s) → { kind:'url', url }
 * - 本地绝对路径 → 读出来转 data URL，附带宽高
 * 返回 { ok, kind, url, width, height, ratio, message }
 */
export function resolveImage(input) {
  const raw = String(input || '').trim()
  if (!raw) return { ok: false, message: '给一张图：网址，或者本机文件路径' }
  if (/^https?:\/\//iu.test(raw)) {
    return { ok: true, kind: 'url', url: raw, width: 0, height: 0, ratio: '', message: '' }
  }
  if (/^data:image\//iu.test(raw)) {
    return { ok: true, kind: 'data', url: raw, width: 0, height: 0, ratio: '', message: '' }
  }
  if (/[\\/]/u.test(raw)) {
    try {
      const st = statSync(raw)
      if (!st.isFile()) return { ok: false, message: '这不是个文件' }
      if (st.size > MAX_BYTES) return { ok: false, message: `图太大（${Math.round(st.size / 1048576)} MB），超过 12 MB` }
      const buf = readFileSync(raw)
      const [w, h] = dimsOf(buf)
      const mime = MIME[extname(raw).toLowerCase()]
      if (!mime) return { ok: false, message: '只认 png / jpg / webp / gif' }
      return {
        ok: true,
        kind: 'file',
        url: `data:${mime};base64,${buf.toString('base64')}`,
        width: w,
        height: h,
        ratio: ratioOf(w, h),
        message: '',
      }
    } catch (error) {
      return { ok: false, message: `读不到这个文件：${error.message}` }
    }
  }
  return { ok: false, message: '看不懂这个来源，给网址或本机绝对路径' }
}

/** 只读文件头拿宽高，不把图整个读进来（给本地缓存的图用）。 */
export function peekDims(path) {
  try {
    const fd = openSync(path, 'r')
    const buf = Buffer.alloc(65536)
    readSync(fd, buf, 0, buf.length, 0)
    closeSync(fd)
    return dimsOf(buf)
  } catch {
    return [0, 0]
  }
}
