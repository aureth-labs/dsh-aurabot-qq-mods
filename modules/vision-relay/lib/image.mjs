// 认图之前先认清这是什么文件，别把 gif 当 png 塞过去。
import { readFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'

const MAX_BYTES = 8 * 1024 * 1024

/** 按文件头认，扩展名只做参考 */
export function sniff(buffer) {
  const head = buffer.subarray(0, 16)
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png'
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg'
  if (head.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif'
  if (head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (head.subarray(0, 2).toString('ascii') === 'BM') return 'image/bmp'
  return ''
}

export function guessByExt(path) {
  const ext = extname(String(path ?? '')).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.bmp') return 'image/bmp'
  return ''
}

/** 读本机图，返回 can 用的那种形状 */
export function readLocal(path) {
  const target = String(path ?? '').trim()
  if (!target) return { ok: false, why: '没给路径' }
  let size
  try {
    size = statSync(target).size
  } catch (error) {
    return { ok: false, why: `读不到这个文件：${error.message}` }
  }
  if (size > MAX_BYTES) {
    return { ok: false, why: `图有 ${(size / 1024 / 1024).toFixed(1)} MB，太大了，先压一下` }
  }
  if (size === 0) return { ok: false, why: '文件是空的' }
  let buffer
  try {
    buffer = readFileSync(target)
  } catch (error) {
    return { ok: false, why: `读不进来：${error.message}` }
  }
  const mime = sniff(buffer) || guessByExt(target)
  if (!mime) return { ok: false, why: '认不出这是什么图，png/jpg/gif/webp 才行' }
  return { ok: true, mime, base64: buffer.toString('base64'), bytes: size }
}

/** 一处地拼成 data URL */
export function dataUrl(mime, base64) {
  return `data:${mime};base64,${base64}`
}

export function isRemote(source) {
  return /^https?:\/\//i.test(String(source ?? '').trim())
}
