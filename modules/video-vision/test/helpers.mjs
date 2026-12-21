import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/config.mjs'

export const moduleRoot = fileURLToPath(new URL('../', import.meta.url))

export function makeTemp(prefix = 'vv-test-') {
  return mkdtempSync(join(tmpdir(), prefix))
}

export function cleanup(path) {
  try { rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 }) } catch {}
}

export function jsonResponse(value, { status = 200, headers = {} } = {}) {
  return new Response(typeof value === 'string' ? value : JSON.stringify(value), {
    status, headers: { 'content-type': 'application/json', ...headers },
  })
}

export function makeFakeApi({ initialSettings = {}, ownerUserId = '1', onebot = async () => null, ask = null } = {}) {
  const dir = makeTemp('vv-api-')
  let settings = normalizeSettings({
    ...DEFAULT_SETTINGS,
    visionProvider: 'local',
    visionBaseUrl: 'http://127.0.0.1:11434/v1',
    visionModel: 'mock-vl',
    visionApiKey: '',
    ffmpegPath: 'ffmpeg',
    ffprobePath: 'ffprobe',
    ...initialSettings,
  })
  const commands = []
  const logs = []
  const replies = []
  const savePatches = []
  const api = {
    settings: () => ({ ...settings }),
    saveSettings: async (patch) => { savePatches.push(patch); settings = { ...settings, ...patch }; return { ...settings } },
    dataDir: (...parts) => join(dir, ...parts),
    log: {
      info: (message) => logs.push(String(message)),
      warn: (message) => logs.push(String(message)),
      debug: (message) => logs.push(String(message)),
      error: (message) => logs.push(String(message)),
    },
    isOwner: (userId) => String(userId) === String(ownerUserId),
    reply: async (msg, text) => { replies.push({ msg, text }); return true },
    ask: ask || (async () => 'OK'),
    onebot: async (action, params, options) => onebot(action, params, options),
    command: (def) => { commands.push(def); return () => {} },
  }
  return {
    api, dir, commands, logs, replies, savePatches,
    get settings() { return settings },
    setSettings(patch) { settings = { ...settings, ...patch } },
    cleanup() { cleanup(dir) },
  }
}

export function mp4Head() {
  const buf = Buffer.alloc(64)
  buf.writeUInt32BE(24, 0)
  buf.write('ftypisom', 4, 'latin1')
  buf.writeUInt32BE(0, 12)
  return buf
}

export function fakeVideoMeta(overrides = {}) {
  return {
    container: 'mp4', label: 'MP4', formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
    demuxer: 'mov', mime: 'video/mp4',
    bytes: 1_000_000, durationSec: 12, bitRate: 500_000,
    videoCodec: 'h264', pixelFormat: 'yuv420p',
    width: 1280, height: 720, displayWidth: 1280, displayHeight: 720, rotation: 0, fps: 30,
    hasVideo: true, hasAudio: true, audioCodec: 'aac',
    ...overrides,
  }
}

export function fakeVisual(overrides = {}) {
  return {
    summary: '一只橘猫在暖灯下慢慢闭上眼睛。',
    timeline: [{ time: '00:00-00:03', description: '橘猫趴在毯子上，镜头慢慢推近。' }],
    people: [], animals: ['橘猫，趴着，闭眼'], objects: ['毯子'],
    environment: '夜晚室内，暖色台灯', actions: ['镜头推近', '猫慢慢闭眼'],
    expressions: ['猫看起来放松'], onscreen_text: [{ time: '00:01', text: '晚安' }],
    mood: '安静温柔', camera: ['缓慢推近'], details: ['灯的光线很柔'], craft: ['暖色调与慢推镜头配合，晚安感很强'],
    inferred: ['推测：主人在哄猫睡觉'], uncertain: ['不确定具体是哪一天'],
    ...overrides,
  }
}

export function fakeResult(overrides = {}) {
  const visual = overrides.visual || fakeVisual()
  return {
    schemaVersion: '1',
    analyzedAt: new Date(1_800_000_000_000).toISOString(),
    promptRevision: 'test',
    video: {
      sha256: 'a'.repeat(64), bytes: 1_000_000, container: 'mp4', label: 'MP4', formatName: 'mov',
      durationSec: 12, width: 1280, height: 720, displayWidth: 1280, displayHeight: 720, rotation: 0,
      rotationApplied: true, fps: 30, hasAudio: true, audioCodec: 'aac', videoCodec: 'h264', pixelFormat: 'yuv420p', bitRate: 500000,
    },
    window: { startSec: 0, endSec: 12, durationSec: 12 },
    selection: {
      quality: 'standard', frameBudget: 10, requestedFrames: 10, extractedFrames: 10, sentFrames: 4, imageMaxSide: 1024,
      smartFrames: true, sceneEnabled: true, sceneThreshold: 0.3, duplicateThreshold: 2, nativeVideo: false,
      frameTimestamps: [0, 4, 8, 11.9], sceneCuts: [],
    },
    visual,
    speech: { status: 'disabled', text: '', segments: [] },
    usage: { inputTokens: 200, outputTokens: 100, apiAttempts: 1 },
    model: { provider: 'openai', model: 'mock-vl' },
    warnings: [],
    ...overrides,
  }
}

export function findExecutable(name, extra = []) {
  const direct = spawnSync(name, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
  if (!direct.error && direct.status === 0) return name
  for (const candidate of extra) {
    if (!candidate) continue
    const result = spawnSync(candidate, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
    if (!result.error && result.status === 0) return candidate
  }
  return ''
}

/** 集成测试找不到 FFmpeg/FFprobe 时跳过；CI 不安装外部程序也能跑纯单元测试。 */
export function findFfmpegTools() {
  const candidates = []
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    try {
      const winget = join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages')
      for (const pkg of readdirSync(winget).filter((x) => /ffmpeg/i.test(x))) {
        const root = join(winget, pkg)
        for (const dirName of readdirSync(root)) {
          for (const name of ['ffmpeg.exe', 'ffprobe.exe']) candidates.push(join(root, dirName, 'bin', name))
        }
      }
    } catch {}
  }
  const ffmpeg = process.env.FFMPEG_PATH || findExecutable('ffmpeg', candidates.filter((x) => /ffmpeg\.exe$/.test(x)))
  const ffprobe = process.env.FFPROBE_PATH || findExecutable('ffprobe', candidates.filter((x) => /ffprobe\.exe$/.test(x)))
  if (!ffmpeg || !ffprobe) return null
  const a = spawnSync(ffmpeg, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
  const b = spawnSync(ffprobe, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
  return !a.error && a.status === 0 && !b.error && b.status === 0 ? { ffmpeg, ffprobe } : null
}

export function listFiles(dir) {
  try { return readdirSync(dir) } catch { return [] }
}

export function sizeOf(path) {
  try { return statSync(path).size } catch { return 0 }
}
