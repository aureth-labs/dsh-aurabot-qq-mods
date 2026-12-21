// 主流程：切成句子 → 一句一句念 → 拼起来 → 落成文件。
// 不碰网络以外的东西，也不启动别的程序。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { clampMinutes, concatMp3, planSegments, formatDuration } from './segment.mjs'
import { synthesizeWithRetry, ttsReady, describeMissing } from './tts.mjs'

/** 文件名的安全时间戳 */
function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}

/** 读一个 WAV 的 data 块和格式（够用就行，不追求覆盖所有变体） */
export function parseWavBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) throw new Error('不是有效的 WAV')
  if (buf.subarray(0, 4).toString('latin1') !== 'RIFF') throw new Error('不是有效的 WAV')
  let offset = 12
  let fmt = null
  let data = null
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString('latin1')
    const size = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(start),
        channels: buf.readUInt16LE(start + 2),
        rate: buf.readUInt32LE(start + 4),
        bits: buf.readUInt16LE(start + 14),
      }
    } else if (id === 'data') {
      data = buf.subarray(start, Math.min(start + size, buf.length))
    }
    offset = start + size + (size % 2)
  }
  if (!fmt || !data) throw new Error('WAV 里找不到格式或数据块')
  return { ...fmt, data }
}

/** 把几段同格式的 WAV 拼成一条 */
export function concatWav(buffers) {
  const parts = (buffers || []).filter((b) => Buffer.isBuffer(b) && b.length).map(parseWavBytes)
  if (!parts.length) return Buffer.alloc(0)
  const first = parts[0]
  const total = parts.reduce((n, p) => n + p.data.length, 0)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'latin1')
  header.writeUInt32LE(36 + total, 4)
  header.write('WAVE', 8, 'latin1')
  header.write('fmt ', 12, 'latin1')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(first.audioFormat || 1, 20)
  header.writeUInt16LE(first.channels, 22)
  header.writeUInt32LE(first.rate, 24)
  const byteRate = first.rate * first.channels * (first.bits / 8)
  header.writeUInt32LE(Math.round(byteRate), 28)
  header.writeUInt16LE(first.channels * (first.bits / 8), 32)
  header.writeUInt16LE(first.bits, 34)
  header.write('data', 36, 'latin1')
  header.writeUInt32LE(total, 40)
  return Buffer.concat([header, ...parts.map((p) => p.data)])
}

/** 估算一条音频的实际时长（比估算字数准一点） */
export function durationOf(buffer, format, fallbackSeconds = 0) {
  try {
    if (format === 'wav') {
      const { data, rate, channels, bits } = parseWavBytes(buffer)
      return data.length / (rate * channels * (bits / 8))
    }
    // MP3：按常见的 24kHz / 128kbps 折算；算不准就用估算值
    return buffer.length / (128000 / 8)
  } catch {
    return fallbackSeconds
  }
}

/**
 * 导出一条长音频。
 * @param {object} api 插件给的 api
 * @param {object} opts { text, minutes, tag }
 */
export async function exportVoice(api, opts = {}) {
  const settings = api.settings() || {}
  if (!ttsReady(settings)) throw new Error(describeMissing(settings))

  const minutes = clampMinutes(opts.minutes, {
    fallbackMinutes: Number(settings.defaultMinutes) || 10,
    maxMinutes: Number(settings.maxMinutes) || 30,
  })
  const plan = planSegments(opts.text, {
    maxChars: Number(settings.charsPerSegment) || 90,
    targetSeconds: minutes * 60,
    charsPerSecond: Number(settings.charsPerSecond) || undefined,
    maxSegments: Number(settings.maxSegments) || 400,
  })
  if (!plan.segments.length) throw new Error('没有文字可念')

  api.log.info(`[voice-export] 开始合成：${plan.segments.length} 段，目标 ${formatDuration(minutes * 60)}`)

  const files = []
  for (let i = 0; i < plan.segments.length; i++) {
    const line = plan.segments[i]
    const part = await synthesizeWithRetry(line, settings, {
      tries: Number(settings.tries) || 3,
      timeoutMs: Number(settings.timeoutMs) || 90000,
      onRetry: (n, error) => api.log.warn(`[voice-export] 第 ${i + 1} 段第 ${n} 次失败：${error.message}`),
    })
    files.push(part)
    api.log.info(`[voice-export] ${i + 1}/${plan.segments.length} 好了（${line.length} 字）`)
  }

  const format = files.every((f) => f.format === 'wav') ? 'wav' : 'mp3'
  if (format === 'wav' && files.some((f) => f.format !== 'wav')) {
    throw new Error('这次回来的音频格式不统一，拼不成一条')
  }

  const buffer = format === 'wav'
    ? concatWav(files.map((f) => f.buffer))
    : concatMp3(files.map((f) => f.buffer))
  if (!buffer.length) throw new Error('拼出来的音频是空的')

  const dir = api.dataDir()
  mkdirSync(dir, { recursive: true })
  const name = `voice-${stamp()}${opts.tag ? '-' + String(opts.tag).replace(/[^\w-]/g, '') : ''}.${format}`
  const file = join(dir, name)
  writeFileSync(file, buffer)

  const seconds = durationOf(buffer, format, plan.estimatedSeconds)
  api.log.info(`[voice-export] 落盘 ${name}（${formatDuration(seconds)}）`)

  return {
    file,
    name,
    format,
    bytes: buffer.length,
    seconds,
    segments: plan.segments.length,
    repeated: plan.repeated,
  }
}
