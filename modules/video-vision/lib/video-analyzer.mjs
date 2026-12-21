// 视频分析编排：元数据 → 画面抽帧/原生视频 + 可选 ASR → 视觉模型 → 结构化结果。
// 依赖都可通过 deps 注入，自动化测试无需真实 API 费用。

import { readFile } from 'node:fs/promises'
import { ANALYSIS_SCHEMA_VERSION, buildVisionUserPrompt, parseVisionAnalysis } from './analysis.mjs'
import { newError, VideoVisionError } from './errors.mjs'
import { validateVideoLimits } from './ffmpeg.mjs'
import { SUPPORTED_FORMATS } from './formats.mjs'
import { effectiveImageMaxSide, extractFrames } from './frame-extractor.mjs'
import { extractSpeechTrack } from './audio-extractor.mjs'
import { preflightSpeech, transcribeAudio } from './speech-recognition.mjs'
import { callVision, preflightVision } from './vision-provider.mjs'
import { sha256File } from './file-utils.mjs'

const PROMPT_REVISION = 'video-vision-prompt-1'

function rounded(value) {
  return Math.round(Number(value) * 1000) / 1000
}

export function normalizeWindow(meta, { startSec = 0, endSec } = {}) {
  const duration = Number(meta.durationSec)
  let start = startSec === undefined || startSec === null ? 0 : Number(startSec)
  let end = endSec === undefined || endSec === null ? duration : Number(endSec)
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw newError('RANGE_INVALID', { message: '片段起止时间不是数字' })
  // 人类输入常常四舍五入到整秒；只对最多 0.5 秒的超出做收敛，超过仍视为非法范围。
  if (end > duration && end - duration <= 0.5) end = duration
  if (start < 0 || end > duration + 0.001 || end - start < 0.05) {
    throw newError('RANGE_INVALID', { message: `片段 ${start}-${end} 秒不在视频范围 0-${duration} 秒内` })
  }
  return { startSec: rounded(start), endSec: rounded(end), durationSec: rounded(end - start) }
}

/** 影响模型成本与结果的配置签名；不包含 API Key，也不写入磁盘明文。 */
export function analysisSignature(settings, { startSec = 0, endSec = null, videoDurationSec = 0 } = {}) {
  const end = endSec === null || endSec === undefined ? videoDurationSec : endSec
  return JSON.stringify({
    v: ANALYSIS_SCHEMA_VERSION,
    prompt: PROMPT_REVISION,
    provider: settings.visionProvider,
    baseUrl: settings.visionBaseUrl,
    model: settings.visionModel,
    maxTokens: settings.visionMaxTokens,
    quality: settings.quality,
    maxFrames: settings.maxFrames,
    imageMaxSide: effectiveImageMaxSide(settings.imageMaxSide, settings.quality),
    smartFrames: settings.smartFrames,
    sceneEnabled: settings.sceneEnabled,
    sceneThreshold: settings.sceneThreshold,
    duplicateThreshold: settings.duplicateThreshold,
    nativeVideoMode: settings.nativeVideoMode,
    nativeMaxMB: settings.nativeMaxMB,
    asr: {
      enabled: settings.asrEnabled,
      provider: settings.asrProvider,
      baseUrl: settings.asrBaseUrl,
      model: settings.asrModel,
      language: settings.asrLanguage,
    },
    range: [rounded(startSec), rounded(end)],
  })
}

export function shouldUseNativeVideo(settings, meta, container = meta?.container) {
  const format = SUPPORTED_FORMATS[container]
  return Boolean(
    settings.nativeVideoMode
    && settings.visionProvider === 'gemini'
    && format?.geminiNative
    && Number(meta?.bytes) <= Number(settings.nativeMaxMB) * 1024 * 1024,
  )
}

function nativeDecision(settings, meta, format) {
  return Boolean(
    settings.nativeVideoMode
    && settings.visionProvider === 'gemini'
    && format?.geminiNative
    && Number(meta.bytes) <= Number(settings.nativeMaxMB) * 1024 * 1024,
  )
}

function normalizeSpeech(speech) {
  if (!speech || typeof speech !== 'object') return { status: 'failed', errorCode: 'ASR_FAILED', text: '', segments: [] }
  if (speech.status === 'ok') {
    return {
      status: 'ok',
      provider: speech.provider || '',
      model: speech.model || '',
      language: speech.language || '',
      text: String(speech.text || ''),
      segments: Array.isArray(speech.segments) ? speech.segments.map((s) => ({ start: s.start, end: s.end, text: s.text })) : [],
    }
  }
  if (speech.status === 'disabled') return { status: 'disabled', text: '', segments: [] }
  if (speech.status === 'skipped') return { status: 'skipped', reason: speech.reason || 'no_audio', text: '', segments: [] }
  return { status: 'failed', errorCode: String(speech.errorCode || 'ASR_FAILED').slice(0, 64), text: '', segments: [] }
}

function videoSnapshot(meta, videoHash) {
  return {
    sha256: videoHash,
    bytes: meta.bytes,
    container: meta.container,
    label: meta.label,
    formatName: meta.formatName,
    durationSec: rounded(meta.durationSec),
    bitRate: meta.bitRate || 0,
    videoCodec: meta.videoCodec || '',
    pixelFormat: meta.pixelFormat || '',
    width: meta.width,
    height: meta.height,
    displayWidth: meta.displayWidth,
    displayHeight: meta.displayHeight,
    rotation: meta.rotation || 0,
    rotationApplied: true,
    fps: rounded(meta.fps || 0),
    hasAudio: Boolean(meta.hasAudio),
    audioCodec: meta.audioCodec || '',
  }
}

/**
 * 分析一个已经下载且已验证容器的本地视频文件。调用方负责随机临时目录及最终清理。
 * 画面分析是成功必需项；ASR 是可选增强，失败只记 warning。原生视频仅 Gemini 且满足体积/格式条件。
 */
export async function analyzeVideoFile({
  filePath,
  container,
  meta,
  settings,
  workDir,
  videoHash = '',
  startSec = 0,
  endSec,
  signal = null,
  deps = {},
  now = Date.now,
} = {}) {
  validateVideoLimits(meta, settings)
  const visionPre = preflightVision(settings)
  const window = normalizeWindow(meta, { startSec, endSec })
  if (window.durationSec > Number(settings.maxDurationSec) + 0.05) throw newError('RANGE_TOO_LONG', { message: '指定片段超过最大时长' })
  const format = SUPPORTED_FORMATS[container]
  const native = nativeDecision(settings, meta, format)
  const warnings = []
  const framesDeps = deps.framesDeps || {}
  const transcribe = deps.transcribeAudio || transcribeAudio
  const getSpeechTrack = deps.extractSpeechTrack || extractSpeechTrack
  const callModel = deps.callVision || callVision
  const runFrames = deps.extractFrames || extractFrames
  const hash = videoHash || await sha256File(filePath)

  const speechPromise = (async () => {
    if (!settings.asrEnabled) return { status: 'disabled', text: '', segments: [] }
    // 没有音轨时连语音服务配置都不需要检查：明确记 skipped，不把“没开语音/没配 ASR”误报成识别失败。
    if (!meta.hasAudio) return { status: 'skipped', reason: 'no_audio', text: '', segments: [] }
    try {
      preflightSpeech(settings)
      const track = await getSpeechTrack({
        videoPath: filePath, meta, workDir,
        startSec: window.startSec, endSec: window.endSec,
        ffmpegPath: settings.ffmpegPath, timeoutMs: Math.max(1000, settings.ffmpegTimeoutSec * 1000),
        cwd: workDir, signal, deps: deps.audioDeps,
      })
      if (track.status !== 'ok') return { ...track, text: '', segments: [] }
      const result = await transcribe({
        audioPath: track.path, settings, offsetSec: window.startSec, signal,
        fetchImpl: deps.fetchImpl, sleep: deps.sleep, onRetry: deps.onRetry,
      })
      return result
    } catch (error) {
      if (signal?.aborted) return { status: 'failed', errorCode: 'CANCELLED', text: '', segments: [] }
      return { status: 'failed', errorCode: error?.code || 'ASR_FAILED', text: '', segments: [], internalMessage: error?.message || '' }
    }
  })()

  const visualPromise = (async () => {
    if (native) return { native: true, frames: [], sceneCuts: [], warnings: [], budget: 0, requestedFrames: 0, extractedFrames: 0, imageMaxSide: 0 }
    const result = await runFrames({
      videoPath: filePath, meta, workDir,
      quality: settings.quality, maxFrames: settings.maxFrames, imageMaxSide: settings.imageMaxSide,
      smartFrames: settings.smartFrames, sceneEnabled: settings.sceneEnabled, sceneThreshold: settings.sceneThreshold,
      duplicateThreshold: settings.duplicateThreshold,
      startSec: window.startSec, endSec: window.endSec,
      ffmpegPath: settings.ffmpegPath, timeoutMs: Math.max(1000, settings.ffmpegTimeoutSec * 1000),
      cwd: workDir, signal, deps: framesDeps,
    })
    return { ...result, native: false }
  })()

  const settled = await Promise.allSettled([visualPromise, speechPromise])
  if (signal?.aborted) throw newError('CANCELLED', { message: '视频分析已取消' })
  if (settled[0].status === 'rejected') throw settled[0].reason
  const visualPlan = settled[0].value
  let speech = settled[1].status === 'fulfilled' ? settled[1].value : { status: 'failed', errorCode: settled[1].reason?.code || 'ASR_FAILED', text: '', segments: [] }
  if (speech.status === 'ok' || speech.status === 'failed') {
    // 仅保留错误码，不把服务返回原文写进持久化结构。
    speech = { ...speech }
    delete speech.internalMessage
  }
  for (const code of visualPlan.warnings || []) if (!warnings.includes(code)) warnings.push(code)
  if (visualPlan.sceneError) warnings.push('scene_detection_fallback')
  if (speech.status === 'failed') warnings.push('speech_failed')
  if (settings.nativeVideoMode && settings.visionProvider === 'gemini' && !native) warnings.push('native_video_fallback')

  const prompt = buildVisionUserPrompt({
    durationSec: meta.durationSec,
    timestamps: visualPlan.frames.map((frame) => frame.timestampSec),
    quality: settings.quality,
    native,
    windowStartSec: window.startSec,
    windowEndSec: window.endSec,
  })
  let modelFrames = []
  let nativeVideo = null
  if (native) {
    const buffer = await readFile(filePath)
    if (buffer.length > Number(settings.nativeMaxMB) * 1024 * 1024) throw newError('VIDEO_TOO_LARGE', { message: '原生视频超过 nativeMaxMB' })
    nativeVideo = { mimeType: format.geminiMime || format.mime, dataBase64: buffer.toString('base64') }
  } else {
    for (const frame of visualPlan.frames) {
      const buffer = await readFile(frame.path)
      modelFrames.push({ mimeType: 'image/jpeg', dataBase64: buffer.toString('base64'), timestampSec: frame.timestampSec })
    }
  }
  let modelResult
  try {
    modelResult = await callModel({
      settings, prompt, frames: modelFrames, nativeVideo, parseText: parseVisionAnalysis, signal,
      fetchImpl: deps.fetchImpl, sleep: deps.sleep, onRetry: deps.onRetry, askImpl: deps.askImpl,
    })
  } catch (error) {
    if (error instanceof VideoVisionError) throw error
    throw newError('VISION_SERVICE_UNAVAILABLE', { message: String(error?.message || error).slice(0, 240) })
  }
  const parsedVisual = modelResult.parsed && typeof modelResult.parsed === 'object' ? modelResult.parsed : parseVisionAnalysis(modelResult.text)
  const usedSpeech = normalizeSpeech(speech)
  return {
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    analyzedAt: new Date(now()).toISOString(),
    promptRevision: PROMPT_REVISION,
    video: videoSnapshot(meta, hash),
    window,
    selection: {
      quality: settings.quality,
      frameBudget: visualPlan.budget || 0,
      requestedFrames: visualPlan.requestedFrames || 0,
      extractedFrames: visualPlan.extractedFrames || 0,
      sentFrames: modelFrames.length,
      imageMaxSide: visualPlan.imageMaxSide || 0,
      smartFrames: Boolean(settings.smartFrames),
      sceneEnabled: Boolean(settings.sceneEnabled),
      sceneThreshold: Number(settings.sceneThreshold),
      duplicateThreshold: Number(settings.duplicateThreshold),
      nativeVideo: native,
      frameTimestamps: modelFrames.map((frame) => frame.timestampSec),
      sceneCuts: (visualPlan.sceneCuts || []).map(rounded),
    },
    visual: parsedVisual,
    speech: usedSpeech,
    usage: {
      inputTokens: Math.max(0, Number(modelResult.usage?.inputTokens) || 0),
      outputTokens: Math.max(0, Number(modelResult.usage?.outputTokens) || 0),
      apiAttempts: Math.max(1, Number(modelResult.attempts) || 1),
    },
    model: {
      provider: visionPre.provider,
      model: visionPre.model,
    },
    warnings: [...new Set(warnings)],
  }
}
