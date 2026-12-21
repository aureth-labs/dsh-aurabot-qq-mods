import { detectSceneCuts, parseSceneTimes } from './ffmpeg.mjs'

/**
 * 场景检测是“增强项”：失败时由调用方退回均匀抽帧，不应让整段视频分析失败。
 * 仍把 CANCELLED 抛给调用方，让模块停止时的取消语义保持一致。
 */
export async function detectSceneCandidates(options = {}) {
  const times = await detectSceneCuts(options)
  return { times, threshold: options.threshold ?? 0.3 }
}

export { parseSceneTimes }

