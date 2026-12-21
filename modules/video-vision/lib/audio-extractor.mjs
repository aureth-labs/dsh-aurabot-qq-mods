import { newError } from './errors.mjs'
import { extractAudioTrack } from './ffmpeg.mjs'

/**
 * 没有音轨时直接返回 skipped，不启动 FFmpeg，也不调用任何语音服务。
 * 有音轨时提取单声道 16kHz PCM WAV（兼容大多数 Whisper / 兼容 API，不依赖外部 MP3 编码器）。
 */
export async function extractSpeechTrack({
  videoPath,
  meta,
  workDir,
  startSec = 0,
  endSec = meta?.durationSec,
  ffmpegPath = 'ffmpeg',
  timeoutMs = 45_000,
  cwd,
  signal = null,
  deps = {},
} = {}) {
  if (!meta?.hasAudio) return { status: 'skipped', reason: 'no_audio', text: '', segments: [] }
  const start = Math.max(0, Number(startSec) || 0)
  const end = Math.min(Number(meta.durationSec), Number(endSec) || Number(meta.durationSec))
  const duration = end - start
  if (!Number.isFinite(duration) || duration <= 0) throw newError('FFMPEG_FAILED', { message: '音轨提取时间窗口无效' })
  const outputPath = `${workDir}/audio.wav`
  const run = deps.extractAudioTrack || extractAudioTrack
  const result = await run({
    videoPath, demuxer: meta.demuxer, outputPath, startSec: start, durationSec: duration,
    ffmpegPath, timeoutMs, cwd, signal,
  })
  return { status: 'ok', path: outputPath, bytes: result?.bytes || 0, text: '', segments: [] }
}

