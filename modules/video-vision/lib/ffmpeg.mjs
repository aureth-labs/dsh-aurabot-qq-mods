// FFmpeg / FFprobe 适配层：只用参数数组 spawn（shell:false），固定显式 demuxer 与 file 协议白名单。

import { spawn } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { newError, VideoVisionError, asVisionError } from './errors.mjs'
import { demuxerMatches, formatOfContainer } from './formats.mjs'

const HARD_OUTPUT_CAP = 4 * 1024 * 1024

function executableFile(file, platform = process.platform) {
  try {
    if (!statSync(file).isFile()) return false
    if (platform !== 'win32') accessSync(file, constants.X_OK)
    return true
  } catch { return false }
}

function findInTree(root, names, depth = 0, budget = { dirs: 80 }) {
  if (depth > 4 || budget.dirs <= 0) return ''
  let entries = []
  try { entries = readdirSync(root, { withFileTypes: true }) } catch { return '' }
  for (const entry of entries) {
    if (budget.dirs-- <= 0) break
    const full = join(root, entry.name)
    if (entry.isFile() && names.includes(entry.name)) return full
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || budget.dirs <= 0) continue
    const found = findInTree(join(root, entry.name), names, depth + 1, budget)
    if (found) return found
  }
  return ''
}

/**
 * 自动找 FFmpeg / FFprobe。这里只查看环境变量、PATH、Aurabot 常用固定位置和 Windows WinGet 包的安装目录；
 * 不运行下载器、不读任何凭据、不遍历整个磁盘。用户显式填写的路径会优先于这些自动发现结果。
 */
export function discoverMediaExecutable(kind = 'ffmpeg', { env = process.env, platform = process.platform } = {}) {
  const isProbe = kind === 'ffprobe'
  const names = platform === 'win32'
    ? [isProbe ? 'ffprobe.exe' : 'ffmpeg.exe']
    : [isProbe ? 'ffprobe' : 'ffmpeg']
  const explicit = env[isProbe ? 'FFPROBE_PATH' : 'FFMPEG_PATH']
  if (explicit && executableFile(String(explicit).trim(), platform)) return String(explicit).trim()
  const pathDirs = String(env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').map((dir) => dir.trim().replace(/^"+|"+$/g, '')).filter(Boolean)
  const common = platform === 'win32'
    ? ['C:\\ffmpeg\\bin', 'C:\\Program Files\\ffmpeg\\bin', 'C:\\ProgramData\\chocolatey\\bin', 'C:\\Program Files\\WinGet\\Links']
    : ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/snap/bin']
  for (const dir of [...pathDirs, ...common]) for (const name of names) {
    const candidate = join(dir, name)
    if (executableFile(candidate, platform)) return candidate
  }
  if (platform === 'win32') {
    const wingetRoots = [
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages') : '',
      env.ProgramFiles ? join(env.ProgramFiles, 'WinGet', 'Packages') : '',
    ].filter(Boolean)
    for (const root of wingetRoots) {
      let packages = []
      try { packages = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && /ffmpeg/i.test(entry.name)) } catch { continue }
      for (const pkg of packages) {
        const found = findInTree(join(root, pkg.name), names, 0, { dirs: 80 })
        if (found && executableFile(found, platform)) return found
      }
    }
    if (env.USERPROFILE) {
      const scoop = join(env.USERPROFILE, 'scoop', 'apps', 'ffmpeg', 'current', 'bin')
      for (const name of names) {
        const candidate = join(scoop, name)
        if (executableFile(candidate, platform)) return candidate
      }
    }
  }
  return ''
}

/** 空值、命令占位名（ffmpeg/ffprobe）或找不到自动结果时，返回当前有效路径。 */
export function resolveMediaToolPath(kind, configured, options = {}) {
  const value = String(configured || '').trim()
  const autoNames = kind === 'ffprobe' ? ['ffprobe', 'ffprobe.exe'] : ['ffmpeg', 'ffmpeg.exe']
  if (value && !autoNames.includes(value.toLowerCase())) return value
  if (value && executableFile(value, options.platform || process.platform)) return value
  return discoverMediaExecutable(kind, options) || value
}

function commandPath(value) {
  const command = String(value ?? '').trim()
  if (!command || /[\u0000\r\n]/.test(command)) throw newError('FFMPEG_FAILED', { message: 'FFmpeg / FFprobe 可执行路径为空或包含非法字符' })
  return command
}

/** 安全运行一个子进程：参数数组、无 shell、总超时、输出上限、可被外部 signal 取消。 */
export function runProcess(command, args, {
  timeoutMs = 45_000,
  signal = null,
  cwd,
  maxOutputBytes = HARD_OUTPUT_CAP,
} = {}) {
  return new Promise((resolve, reject) => {
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || /[\u0000\r\n]/.test(arg))) {
      reject(newError('FFMPEG_FAILED', { message: 'FFmpeg 参数必须是安全的字符串数组' }))
      return
    }
    let child
    try {
      child = spawn(commandPath(command), args, {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      reject(asVisionError(error, 'FFMPEG_FAILED'))
      return
    }
    let settled = false
    let timedOut = false
    let overflow = false
    let aborted = false
    const stdout = []
    const stderr = []
    let stdoutLength = 0
    let stderrLength = 0
    const kill = () => { try { child.kill('SIGKILL') } catch {} }
    const timer = setTimeout(() => { timedOut = true; kill() }, Math.max(1, Number(timeoutMs) || 45_000))
    const onAbort = () => { aborted = true; kill() }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const cleanup = () => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    const take = (chunk, target, isStdout) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const current = isStdout ? stdoutLength : stderrLength
      const remaining = Math.max(0, maxOutputBytes - current)
      if (remaining > 0) target.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      if (isStdout) stdoutLength += buf.length
      else stderrLength += buf.length
      if (stdoutLength + stderrLength > maxOutputBytes && !overflow) { overflow = true; kill() }
    }
    child.stdout?.on('data', (chunk) => take(chunk, stdout, true))
    child.stderr?.on('data', (chunk) => take(chunk, stderr, false))
    child.on('error', (error) => finish(reject, asVisionError(error, 'FFMPEG_FAILED')))
    child.on('close', (code, signalName) => {
      if (timedOut) { finish(reject, newError('FFMPEG_TIMEOUT', { message: `子进程超过 ${timeoutMs}ms 未结束` })); return }
      if (aborted) { finish(reject, newError('CANCELLED', { message: '子进程已取消' })); return }
      if (overflow) { finish(reject, newError('FFMPEG_FAILED', { message: 'FFmpeg 输出超过安全上限' })); return }
      finish(resolve, {
        code: code ?? -1,
        signal: signalName || '',
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      })
    })
  })
}

function tail(buffer, n = 300) {
  return String(buffer || '').replace(/\s+/g, ' ').trim().slice(-n)
}

async function runFfprobe(command, args, options) {
  let result
  try {
    result = await runProcess(commandPath(command), args, options)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'FFMPEG_MISSING') throw newError('FFPROBE_MISSING', { message: '找不到 FFprobe，请安装或在设置里填写可执行文件路径' })
    if (error instanceof VideoVisionError) {
      if (error.code === 'FFMPEG_TIMEOUT') throw newError('FFMPEG_TIMEOUT', { message: error.message, cause: error })
      throw error
    }
    throw asVisionError(error, 'PROBE_FAILED')
  }
  if (result.code !== 0) {
    if (/no space left|disk full|enospc/i.test(String(result.stderr))) throw newError('DISK_FULL', { message: 'FFprobe 运行时临时磁盘空间不足' })
    throw newError('CORRUPT_VIDEO', { message: `FFprobe 退出码 ${result.code}：${tail(result.stderr)}` })
  }
  return result
}

async function runFfmpeg(command, args, options) {
  let result
  try {
    result = await runProcess(commandPath(command), args, options)
  } catch (error) {
    if (error?.code === 'ENOENT') throw newError('FFMPEG_MISSING', { message: '找不到 FFmpeg，请安装或在设置里填写可执行文件路径' })
    if (error instanceof VideoVisionError) {
      if (error.code === 'FFMPEG_TIMEOUT') throw error
      throw error
    }
    throw asVisionError(error, 'FFMPEG_FAILED')
  }
  if (result.code !== 0) {
    if (/no space left|disk full|enospc/i.test(String(result.stderr))) throw newError('DISK_FULL', { message: 'FFmpeg 运行时临时磁盘空间不足' })
    throw newError('FFMPEG_FAILED', { message: `FFmpeg 退出码 ${result.code}：${tail(result.stderr)}` })
  }
  return result
}

function rateToNumber(rate) {
  const parts = String(rate || '').split('/').map(Number)
  if (parts.length === 2 && parts[0] >= 0 && parts[1] > 0) return parts[0] / parts[1]
  const n = Number(rate)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function normalizedRotation(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return ((Math.round(n / 90) * 90) % 360 + 360) % 360
}

/** 读取视频元数据；容器格式以 magic 识别的 container 为准，并要求 FFprobe 结果与之一致。 */
export async function probeVideo({
  filePath,
  container,
  ffprobePath = 'ffprobe',
  timeoutMs = 20_000,
  cwd,
  signal = null,
}) {
  const known = formatOfContainer(container)
  if (!known) throw newError('UNSUPPORTED_FORMAT', { message: `不支持的容器：${container}` })
  const args = [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', known.demuxer,
    '-print_format', 'json', '-show_format', '-show_streams', '-i', filePath,
  ]
  const result = await runFfprobe(ffprobePath, args, { timeoutMs, cwd, signal })
  let data
  try { data = JSON.parse(result.stdout.toString('utf8')) } catch (error) {
    throw newError('CORRUPT_VIDEO', { message: `FFprobe 返回的不是合法 JSON：${error.message}` })
  }
  const format = data?.format || {}
  const streams = Array.isArray(data?.streams) ? data.streams : []
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find((s) => s.codec_type === 'audio')
  if (!video) throw newError('CORRUPT_VIDEO', { message: '视频里没有可用画面流' })
  if (!demuxerMatches(container, format.format_name)) {
    throw newError('UNSUPPORTED_FORMAT', { message: `文件头与 FFprobe 容器不一致（${format.format_name || '未知'}）` })
  }
  let bytes = Number(format.size)
  if (!Number.isFinite(bytes) || bytes <= 0) {
    try { bytes = statSync(filePath).size } catch { bytes = 0 }
  }
  let duration = Number(format.duration)
  if (!Number.isFinite(duration) || duration <= 0) duration = Number(video.duration)
  if (!Number.isFinite(duration) || duration <= 0) throw newError('DURATION_INVALID', { message: 'FFprobe 无法给出视频时长' })
  const width = Number(video.width) || 0
  const height = Number(video.height) || 0
  if (width <= 0 || height <= 0) throw newError('CORRUPT_VIDEO', { message: 'FFprobe 无法给出画面分辨率' })
  const sideRotation = Array.isArray(video.side_data_list)
    ? video.side_data_list.find((item) => Number.isFinite(Number(item.rotation)) || Number.isFinite(Number(item.rotation_degrees)))
    : null
  const rotation = normalizedRotation(video.tags?.rotate ?? sideRotation?.rotation ?? sideRotation?.rotation_degrees ?? 0)
  const rotated = rotation === 90 || rotation === 270
  return {
    container: known.format,
    label: known.label,
    formatName: String(format.format_name || ''),
    demuxer: known.demuxer,
    mime: known.mime,
    bytes,
    durationSec: duration,
    bitRate: Number(format.bit_rate) || 0,
    videoCodec: String(video.codec_name || ''),
    pixelFormat: String(video.pix_fmt || ''),
    width,
    height,
    displayWidth: rotated ? height : width,
    displayHeight: rotated ? width : height,
    rotation,
    fps: rateToNumber(video.avg_frame_rate) || rateToNumber(video.r_frame_rate),
    hasVideo: true,
    hasAudio: Boolean(audio),
    audioCodec: String(audio?.codec_name || ''),
  }
}

/** 限制检查必须在调用视觉模型之前完成。 */
export function validateVideoLimits(meta, settings) {
  if (!meta?.hasVideo) throw newError('CORRUPT_VIDEO', { message: '没有画面流' })
  if (!Number.isFinite(meta.durationSec) || meta.durationSec <= 0) throw newError('DURATION_INVALID', { message: '时长无效' })
  if (meta.durationSec > Number(settings.maxDurationSec) + 0.05) {
    throw newError('VIDEO_TOO_LONG', { message: `视频时长 ${meta.durationSec.toFixed(1)} 秒，超过配置上限 ${settings.maxDurationSec} 秒` })
  }
  const maxBytes = Number(settings.maxFileSizeMB) * 1024 * 1024
  if (Number(meta.bytes) > maxBytes) {
    throw newError('VIDEO_TOO_LARGE', { message: `视频大小 ${meta.bytes} 字节，超过配置上限 ${maxBytes} 字节` })
  }
  return meta
}

export function checkTool(command, flag = '-version', timeoutMs = 8000) {
  const path = commandPath(command)
  const isProbe = /ffprobe/i.test(path)
  return runProcess(path, [flag], { timeoutMs, maxOutputBytes: 128 * 1024 }).then((result) => {
    if (result.code !== 0) throw newError(isProbe ? 'FFPROBE_MISSING' : 'FFMPEG_MISSING', { message: `${path} 返回退出码 ${result.code}` })
    const text = `${result.stdout.toString('utf8')}\n${result.stderr.toString('utf8')}`
    return String(text.split(/\r?\n/).find((line) => line.trim()) || '').trim().slice(0, 160)
  }).catch((error) => {
    if (isProbe && (error?.code === 'FFMPEG_MISSING' || error?.code === 'ENOENT')) throw newError('FFPROBE_MISSING', { message: `找不到 ${path}` })
    if (error instanceof VideoVisionError) throw error
    if (error?.code === 'ENOENT') throw newError(isProbe ? 'FFPROBE_MISSING' : 'FFMPEG_MISSING', { message: `找不到 ${path}` })
    throw asVisionError(error, isProbe ? 'FFPROBE_MISSING' : 'FFMPEG_MISSING')
  })
}

export async function extractFrame({
  videoPath,
  demuxer,
  timestampSec,
  outputPath,
  maxSide,
  ffmpegPath = 'ffmpeg',
  timeoutMs = 45_000,
  cwd,
  signal = null,
}) {
  const seconds = Math.max(0, Number(timestampSec) || 0)
  const side = Math.max(64, Math.round(Number(maxSide) || 1024))
  const scale = `scale=w='if(gte(iw,ih),min(iw,${side}),-2)':h='if(gte(iw,ih),-2,min(ih,${side}))':flags=lanczos`
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-protocol_whitelist', 'file', '-f', demuxer, '-ss', seconds.toFixed(3), '-i', videoPath,
    '-map', '0:v:0', '-frames:v', '1', '-an', '-vf', scale, '-q:v', '4', '-threads', '2',
    '-f', 'image2', '-c:v', 'mjpeg', outputPath,
  ]
  await runFfmpeg(ffmpegPath, args, { timeoutMs, cwd, signal })
  let size = 0
  try { size = statSync(outputPath).size } catch { size = 0 }
  if (!size) throw newError('FRAME_EXTRACTION_FAILED', { message: `在 ${seconds.toFixed(3)} 秒处没有取到画面` })
}

/** 给重复画面过滤用的 9x8 灰度缩略图（72 字节）。 */
export async function grayscale9x8({ framePath, ffmpegPath = 'ffmpeg', timeoutMs = 15_000, cwd, signal = null }) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', framePath,
    '-frames:v', '1', '-vf', 'scale=9:8:flags=area,format=gray', '-threads', '2',
    '-f', 'rawvideo', 'pipe:1',
  ]
  const result = await runFfmpeg(ffmpegPath, args, { timeoutMs, cwd, signal, maxOutputBytes: 64 * 1024 })
  if (result.stdout.length < 72) throw newError('FRAME_EXTRACTION_FAILED', { message: '灰度缩略图字节数不足' })
  return result.stdout.subarray(0, 72)
}

/** 9x8 的 RGB24 缩略样本（216 字节）：同时用于结构差异哈希与平均颜色判断。 */
export async function rgb9x8({ framePath, ffmpegPath = 'ffmpeg', timeoutMs = 15_000, cwd, signal = null }) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', framePath,
    '-frames:v', '1', '-vf', 'scale=9:8:flags=area,format=rgb24', '-threads', '2',
    '-f', 'rawvideo', 'pipe:1',
  ]
  const result = await runFfmpeg(ffmpegPath, args, { timeoutMs, cwd, signal, maxOutputBytes: 64 * 1024 })
  if (result.stdout.length < 216) throw newError('FRAME_EXTRACTION_FAILED', { message: 'RGB 缩略样本字节数不足' })
  return result.stdout.subarray(0, 216)
}

export async function extractAudioTrack({
  videoPath,
  demuxer,
  outputPath,
  startSec = 0,
  durationSec,
  ffmpegPath = 'ffmpeg',
  timeoutMs = 45_000,
  cwd,
  signal = null,
}) {
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-protocol_whitelist', 'file', '-f', demuxer,
    '-ss', Math.max(0, Number(startSec) || 0).toFixed(3),
    '-t', Math.max(0.05, Number(durationSec) || 0.05).toFixed(3),
    '-i', videoPath,
    '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le',
    '-threads', '2', '-f', 'wav', outputPath,
  ]
  await runFfmpeg(ffmpegPath, args, { timeoutMs, cwd, signal })
  let size = 0
  try { size = statSync(outputPath).size } catch { size = 0 }
  if (size <= 44) throw newError('FFMPEG_FAILED', { message: '提取出的音轨为空' })
  return { bytes: size }
}

export function parseSceneTimes(text, { startSec = 0, endSec = Number.POSITIVE_INFINITY } = {}) {
  const out = []
  const seen = new Set()
  for (const match of String(text || '').matchAll(/pts_time:\s*([0-9]+(?:\.[0-9]+)?)/g)) {
    const relative = Number(match[1])
    if (!Number.isFinite(relative) || relative < 0) continue
    const absolute = Number(startSec) + relative
    if (!Number.isFinite(absolute) || absolute < Number(startSec) || absolute > endSec + 0.01) continue
    const key = absolute.toFixed(3)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(Number(key))
  }
  return out.sort((a, b) => a - b)
}

export async function detectSceneCuts({
  videoPath,
  demuxer,
  startSec = 0,
  durationSec,
  threshold = 0.3,
  ffmpegPath = 'ffmpeg',
  timeoutMs = 45_000,
  cwd,
  signal = null,
}) {
  const t = Math.min(0.95, Math.max(0.05, Number(threshold) || 0.3))
  const args = [
    '-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info',
    '-protocol_whitelist', 'file', '-f', demuxer,
    '-ss', Math.max(0, Number(startSec) || 0).toFixed(3),
    '-t', Math.max(0.05, Number(durationSec) || 0.05).toFixed(3),
    '-i', videoPath, '-an', '-sn', '-dn',
    '-vf', `scale=320:-2,select='gt(scene,${t})',showinfo`,
    '-threads', '2', '-f', 'null', '-',
  ]
  const result = await runFfmpeg(ffmpegPath, args, { timeoutMs, cwd, signal, maxOutputBytes: 2 * 1024 * 1024 })
  return parseSceneTimes(result.stderr.toString('utf8'), {
    startSec: Math.max(0, Number(startSec) || 0),
    endSec: Math.max(0, Number(startSec) || 0) + Math.max(0, Number(durationSec) || 0),
  })
}
