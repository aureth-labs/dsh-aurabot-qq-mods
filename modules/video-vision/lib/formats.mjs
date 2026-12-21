// 只认五种常见容器。通过文件头识别后用显式 demuxer 交给 FFprobe，避免让 FFmpeg 自动探测任意格式或网络协议。

export const SUPPORTED_FORMATS = Object.freeze({
  mp4: { format: 'mp4', label: 'MP4', demuxer: 'mov', mime: 'video/mp4', ext: 'mp4', geminiNative: true, geminiMime: 'video/mp4' },
  mov: { format: 'mov', label: 'MOV', demuxer: 'mov', mime: 'video/quicktime', ext: 'mov', geminiNative: true, geminiMime: 'video/mov' },
  avi: { format: 'avi', label: 'AVI', demuxer: 'avi', mime: 'video/x-msvideo', ext: 'avi', geminiNative: false },
  webm: { format: 'webm', label: 'WebM', demuxer: 'matroska', mime: 'video/webm', ext: 'webm', geminiNative: true, geminiMime: 'video/webm' },
  mkv: { format: 'mkv', label: 'MKV', demuxer: 'matroska', mime: 'video/x-matroska', ext: 'mkv', geminiNative: false },
})

export const SUPPORTED_EXTENSIONS = new Set(['.mp4', '.mov', '.avi', '.webm', '.mkv'])

/**
 * 用文件头识别容器，不信任文件名、Content-Type 或服务端返回的扩展名。
 * @param {Buffer} head 文件开头若干字节
 */
export function sniffContainer(head) {
  const buf = Buffer.isBuffer(head) ? head : Buffer.from(head || [])
  if (buf.length < 12) return null
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('latin1')
    const format = brand === 'qt  ' ? 'mov' : 'mp4'
    return { ...SUPPORTED_FORMATS[format], brand }
  }
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'AVI ') {
    return { ...SUPPORTED_FORMATS.avi }
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const text = buf.subarray(0, Math.min(buf.length, 8192)).toString('latin1').toLowerCase()
    if (text.includes('webm')) return { ...SUPPORTED_FORMATS.webm }
    if (text.includes('matroska')) return { ...SUPPORTED_FORMATS.mkv }
    // EBML 但没有 DocType：让 FFprobe 判断失败后按损坏处理，绝不默认成一个容器。
    return null
  }
  return null
}

export function demuxerMatches(container, ffprobeFormatName) {
  const names = new Set(String(ffprobeFormatName || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean))
  if (!container || !SUPPORTED_FORMATS[container]) return false
  if (container === 'mp4' || container === 'mov') return names.has('mov') || names.has('mp4')
  if (container === 'avi') return names.has('avi')
  if (container === 'webm' || container === 'mkv') return names.has('matroska') || names.has('webm')
  return false
}

export function formatOfContainer(container) {
  return SUPPORTED_FORMATS[container] || null
}
