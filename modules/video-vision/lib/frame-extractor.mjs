// 抽帧策略、场景候选合并、感知哈希去重与 JPEG 抽取。纯函数部分不依赖 FFmpeg，可单独测试。

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { VideoVisionError, newError, asVisionError } from './errors.mjs'
import { detectSceneCuts, extractFrame, rgb9x8 } from './ffmpeg.mjs'

export const FRAME_TIERS = Object.freeze([
  { maxDurationSec: 10, maxFrames: 6 },
  { maxDurationSec: 30, maxFrames: 10 },
  { maxDurationSec: 60, maxFrames: 16 },
  { maxDurationSec: 180, maxFrames: 24 },
  { maxDurationSec: 300, maxFrames: 32 },
])

export const QUALITY_PROFILES = Object.freeze({
  economic: { factor: 0.6, maxSideCap: 768, label: '经济' },
  standard: { factor: 1, maxSideCap: null, label: '标准' },
  high: { factor: 1.5, maxSideCap: null, label: '高清' },
})

export function frameBudget(durationSec, { maxFrames = 32, quality = 'standard' } = {}) {
  const duration = Number(durationSec)
  if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('durationSec 必须大于 0')
  const rawMax = Number(maxFrames)
  const hardMax = Math.max(1, Math.min(128, Math.floor(Number.isFinite(rawMax) ? rawMax : 32)))
  const tier = FRAME_TIERS.find((row) => duration <= row.maxDurationSec + 1e-9)
  const base = Math.min(hardMax, tier ? tier.maxFrames : 32)
  const profile = QUALITY_PROFILES[quality] || QUALITY_PROFILES.standard
  let count
  if (profile.factor < 1) count = Math.max(1, Math.ceil(base * profile.factor))
  else if (profile.factor > 1) count = Math.min(hardMax, Math.ceil(base * profile.factor))
  else count = base
  return Math.max(1, Math.min(hardMax, count))
}

export function effectiveImageMaxSide(configured, quality = 'standard') {
  const side = Math.max(256, Math.min(2048, Math.round(Number(configured) || 1024)))
  const cap = QUALITY_PROFILES[quality]?.maxSideCap
  return cap ? Math.min(side, cap) : side
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

/** 保留开头和结尾的均匀时间点；只有一个预算时取中点。 */
export function uniformTimestamps(durationSec, count) {
  const duration = Number(durationSec)
  if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('durationSec 必须大于 0')
  const n = Math.max(1, Math.floor(Number(count) || 1))
  if (n === 1) return [round3(duration / 2)]
  const end = Math.max(0, duration - Math.min(0.1, duration * 0.1))
  const out = []
  for (let i = 0; i < n; i++) out.push(round3((end * i) / (n - 1)))
  return out
}

function nearestDistance(value, points) {
  let best = Number.POSITIVE_INFINITY
  for (const p of points) best = Math.min(best, Math.abs(value - p))
  return best
}

/**
 * 智能模式：约 60% 给均匀网格（包含头尾），其余槽位从场景切换点里选；
 * 所有点保持最小间距，场景点不足时用更密的均匀网格补满。
 */
export function selectTimestamps(durationSec, budget, {
  sceneTimes = [],
  smartFrames = true,
  sceneEnabled = true,
} = {}) {
  const duration = Number(durationSec)
  const n = Math.max(1, Math.floor(Number(budget) || 1))
  if (!smartFrames || !sceneEnabled || n === 1) return uniformTimestamps(duration, n)
  const candidates = [...new Set((Array.isArray(sceneTimes) ? sceneTimes : [])
    .map(Number).filter((x) => Number.isFinite(x) && x > 0.02 && x < duration - 0.02).map(round3))].sort((a, b) => a - b)
  if (!candidates.length) return uniformTimestamps(duration, n)

  const minGap = Math.max(0.05, Math.min(1.5, duration / Math.max(1, n * 4)))
  const uniformCoreCount = n >= 2 ? Math.min(n, Math.max(2, Math.ceil(n * 0.6))) : 1
  const selected = uniformTimestamps(duration, uniformCoreCount)
  let sceneQuota = n - selected.length

  // 候选多于槽位时在时间轴上均匀挑，不总是偏向视频中段或结尾。
  let scenePick = candidates
  if (sceneQuota > 0 && candidates.length > sceneQuota) {
    scenePick = []
    for (let k = 0; k < sceneQuota; k++) {
      const index = Math.min(candidates.length - 1, Math.floor(((k + 0.5) * candidates.length) / sceneQuota))
      scenePick.push(candidates[index])
    }
  }
  for (const t of scenePick) {
    if (sceneQuota <= 0) break
    let nearIndex = -1
    let nearDistance = Number.POSITIVE_INFINITY
    for (let i = 0; i < selected.length; i++) {
      const distance = Math.abs(t - selected[i])
      if (distance < nearDistance) { nearDistance = distance; nearIndex = i }
    }
    if (nearDistance < minGap) {
      // 转场点和某个均匀内点几乎撞在一起时，优先把内点挪到真正的转场上；头尾永远保留。
      const isEndpoint = nearIndex === 0 || nearIndex === selected.length - 1
      if (!isEndpoint) {
        const others = selected.filter((_, index) => index !== nearIndex)
        if (nearestDistance(t, others) >= minGap) {
          selected[nearIndex] = t
          sceneQuota--
        }
      }
      continue
    }
    selected.push(t)
    sceneQuota--
  }
  let remaining = n - selected.length
  if (remaining > 0) {
    const fillers = uniformTimestamps(duration, Math.max(n * 4, n + 8))
    for (const t of fillers) {
      if (remaining <= 0) break
      if (nearestDistance(t, selected) < minGap) continue
      selected.push(t)
      remaining--
    }
  }
  return [...new Set(selected.map(round3))].sort((a, b) => a - b).slice(0, n)
}

/** 72 字节灰度（9×8）→ 64 位差异哈希，十六进制字符串。 */
export function dHashFromGray(gray) {
  if (!gray || gray.length < 72) return ''
  let bits = 0n
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const left = gray[row * 9 + col]
      const right = gray[row * 9 + col + 1]
      bits = (bits << 1n) | (left > right ? 1n : 0n)
    }
  }
  return bits.toString(16).padStart(16, '0')
}

/** RGB24 9×8 样本 → 灰度差异哈希和三个通道的平均值。 */
export function signatureFromRgb(rgb) {
  if (!rgb || rgb.length < 216) return { hash: '', mean: null }
  const gray = new Uint8Array(72)
  let r = 0
  let g = 0
  let b = 0
  for (let i = 0; i < 72; i++) {
    const R = rgb[i * 3]
    const G = rgb[i * 3 + 1]
    const B = rgb[i * 3 + 2]
    gray[i] = Math.round(0.299 * R + 0.587 * G + 0.114 * B)
    r += R; g += G; b += B
  }
  return {
    hash: dHashFromGray(gray),
    mean: [Math.round(r / 72), Math.round(g / 72), Math.round(b / 72)],
  }
}

export function hammingDistance(a, b) {
  if (!/^[0-9a-f]{16}$/i.test(String(a)) || !/^[0-9a-f]{16}$/i.test(String(b))) return Number.POSITIVE_INFINITY
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`)
  let count = 0
  while (x) { x &= x - 1n; count++ }
  return count
}

/**
 * 按时间顺序过滤高度相似的中间帧。首帧和尾帧始终保留（即使用户设置很低阈值），
 * 比较对象是此前已接受的所有帧，因此静态重复画面会被去掉，而不是只和相邻帧比较。
 */
export function filterDuplicateFrames(frames, { threshold = 2 } = {}) {
  if (!Array.isArray(frames) || frames.length <= 2) return Array.isArray(frames) ? [...frames] : []
  const limit = Math.max(0, Math.min(64, Math.round(Number(threshold) || 0)))
  const accepted = [frames[0]]
  for (let i = 1; i < frames.length - 1; i++) {
    const frame = frames[i]
    const hash = String(frame?.hash || '').toLowerCase()
    if (!/^[0-9a-f]{16}$/.test(hash)) { accepted.push(frame); continue }
    let duplicate = false
    for (const kept of accepted) {
      const distance = hammingDistance(hash, String(kept?.hash || '').toLowerCase())
      if (distance > limit) continue
      // 结构相似但整体颜色明显不同（例如纯色转场）不能算重复画面。
      const a = Array.isArray(frame?.mean) ? frame.mean : null
      const b = Array.isArray(kept?.mean) ? kept.mean : null
      if (a && b) {
        const colorDistance = Math.max(Math.abs(Number(a[0]) - Number(b[0])), Math.abs(Number(a[1]) - Number(b[1])), Math.abs(Number(a[2]) - Number(b[2])))
        const colorTolerance = Math.max(8, Math.min(64, limit * 6))
        if (Number.isFinite(colorDistance) && colorDistance > colorTolerance) continue
      }
      duplicate = true
      break
    }
    if (!duplicate) accepted.push(frame)
  }
  accepted.push(frames[frames.length - 1])
  return accepted
}

/**
 * 从已探测过的视频文件抽取图片。抽帧失败会抛出可降级的错误；场景检测失败只记录 sceneError 并退回均匀抽帧。
 */
export async function extractFrames({
  videoPath,
  meta,
  workDir,
  quality = 'standard',
  maxFrames = 32,
  imageMaxSide = 1024,
  smartFrames = true,
  sceneEnabled = true,
  sceneThreshold = 0.3,
  duplicateThreshold = 2,
  startSec = 0,
  endSec = meta?.durationSec,
  ffmpegPath = 'ffmpeg',
  timeoutMs = 45_000,
  cwd,
  signal = null,
  deps = {},
} = {}) {
  const total = Number(meta?.durationSec)
  const start = Math.max(0, Number(startSec) || 0)
  const end = Math.min(total, Number(endSec) || total)
  if (!Number.isFinite(total) || end <= start) throw newError('RANGE_INVALID', { message: '抽帧时间窗口无效' })
  const duration = end - start
  const budget = frameBudget(duration, { maxFrames, quality })
  const side = effectiveImageMaxSide(imageMaxSide, quality)
  const detectScenes = deps.detectSceneCuts || detectSceneCuts
  const getFrame = deps.extractFrame || extractFrame
  const getSample = deps.rgb9x8 || rgb9x8
  const warnings = []
  let sceneCuts = []
  let sceneError = ''
  if (smartFrames && sceneEnabled && budget > 1) {
    try {
      sceneCuts = await detectScenes({
        videoPath, demuxer: meta.demuxer, startSec: start, durationSec: duration,
        threshold: sceneThreshold, ffmpegPath, timeoutMs, cwd, signal,
      })
    } catch (error) {
      if (error?.code === 'CANCELLED' || signal?.aborted) throw error
      if (error instanceof VideoVisionError && error.code === 'CANCELLED') throw error
      sceneError = error?.code || 'SCENE_DETECTION_FAILED'
      warnings.push('scene_detection_fallback')
    }
  }
  const relativeScenes = sceneCuts.map((t) => Number(t) - start).filter((t) => t > 0 && t < duration)
  const relativeTimes = selectTimestamps(duration, budget, { sceneTimes: relativeScenes, smartFrames, sceneEnabled })
  const framesDir = join(workDir, 'frames')
  await mkdir(framesDir, { recursive: true })
  const extracted = []
  let lastError = null
  for (let i = 0; i < relativeTimes.length; i++) {
    const ts = round3(start + relativeTimes[i])
    const outputPath = join(framesDir, `frame-${String(i + 1).padStart(3, '0')}.jpg`)
    let usedTs = ts
    try {
      try {
        await getFrame({ videoPath, demuxer: meta.demuxer, timestampSec: ts, outputPath, maxSide: side, ffmpegPath, timeoutMs, cwd, signal })
      } catch (error) {
        if (error?.code === 'CANCELLED' || signal?.aborted) throw error
        const retryTs = round3(Math.max(start, ts - Math.min(0.25, duration * 0.02 + 0.05)))
        if (retryTs >= ts) throw error
        await getFrame({ videoPath, demuxer: meta.demuxer, timestampSec: retryTs, outputPath, maxSide: side, ffmpegPath, timeoutMs, cwd, signal })
        usedTs = retryTs
      }
      let hash = ''
      let mean = null
      try {
        const sample = await getSample({ framePath: outputPath, ffmpegPath, timeoutMs: Math.min(timeoutMs, 15_000), cwd, signal })
        const signature = signatureFromRgb(sample)
        hash = signature.hash
        if (signature.mean) mean = signature.mean
      } catch (error) {
        if (error?.code === 'CANCELLED' || signal?.aborted) throw error
        warnings.push('hash_unavailable')
      }
      extracted.push({ index: extracted.length + 1, timestampSec: usedTs, path: outputPath, hash, mean })
    } catch (error) {
      if (error?.code === 'CANCELLED' || signal?.aborted) throw error
      lastError = error
    }
  }
  if (!extracted.length) {
    throw newError('FRAME_EXTRACTION_FAILED', {
      message: `没有成功抽取任何画面${lastError ? `：${lastError.message}` : ''}`,
      cause: lastError,
    })
  }
  const kept = filterDuplicateFrames(extracted, { threshold: duplicateThreshold })
  return {
    frames: kept,
    requestedFrames: relativeTimes.length,
    extractedFrames: extracted.length,
    budget,
    imageMaxSide: side,
    sceneCuts: sceneCuts.map(round3),
    sceneError,
    warnings: [...new Set(warnings)],
    window: { startSec: start, endSec: end },
  }
}
