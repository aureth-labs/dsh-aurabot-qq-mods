import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { findFfmpegTools, makeTemp, cleanup, jsonResponse, fakeVisual } from './helpers.mjs'
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/config.mjs'
import { readHead } from '../lib/file-utils.mjs'
import { sniffContainer } from '../lib/formats.mjs'
import { probeVideo, validateVideoLimits, detectSceneCuts } from '../lib/ffmpeg.mjs'
import { extractFrames } from '../lib/frame-extractor.mjs'
import { extractSpeechTrack } from '../lib/audio-extractor.mjs'
import { analyzeVideoFile } from '../lib/video-analyzer.mjs'
import { withTaskDir } from '../lib/security.mjs'

const tools = findFfmpegTools()
let fx = null

function ffmpeg(args, { timeout = 30_000 } = {}) {
  const result = spawnSync(tools.ffmpeg, args, { encoding: 'utf8', timeout, windowsHide: true })
  assert.equal(result.error, undefined, String(result.error || ''))
  assert.equal(result.status, 0, `ffmpeg 失败：${args.join(' ')}\n${result.stderr?.slice(-600) || ''}`)
}

function tryFfmpeg(args, { timeout = 30_000 } = {}) {
  const result = spawnSync(tools.ffmpeg, args, { encoding: 'utf8', timeout, windowsHide: true })
  return !result.error && result.status === 0
}

function ffprobeJson(args) {
  const result = spawnSync(tools.ffprobe, args, { encoding: 'utf8', timeout: 15_000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr || 'ffprobe 失败')
  return JSON.parse(result.stdout)
}

before(() => {
  if (!tools) return
  const dir = makeTemp('vv-ffmpeg-')
  try {
    const sample = join(dir, 'sample.mp4')
    ffmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=4:size=480x270:rate=25',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-shortest', sample,
    ])
    const silent = join(dir, 'silent.mp4')
    ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:d=2:r=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silent])
    const cuts = join(dir, 'cuts.mp4')
    ffmpeg([
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=1.4:r=25',
      '-f', 'lavfi', '-i', 'color=c=white:s=320x180:d=1.4:r=25',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=1.4:r=25',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', cuts,
    ])
    const mov = join(dir, 'sample.mov')
    ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', sample, '-t', '1', '-c', 'copy', mov])
    const avi = join(dir, 'format.avi')
    ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10', '-c:v', 'mpeg4', '-q:v', '8', avi])
    const webm = join(dir, 'format.webm')
    ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10', '-c:v', 'libvpx-vp9', '-b:v', '80k', '-deadline', 'realtime', '-cpu-used', '8', webm])
    const mkv = join(dir, 'format.mkv')
    ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', sample, '-t', '1', '-c', 'copy', mkv])
    const rotated = join(dir, 'rotated.mp4')
    // -display_rotation 在新版 FFmpeg 上写入 Display Matrix；旧版退回 rotate 元数据。
    // 如果某个极简构建两种方式都不支持，旋转用例会在运行时 t.skip，而不是让整套测试失败。
    if (!tryFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-display_rotation', '90', '-i', sample, '-t', '1', '-c', 'copy', rotated])) {
      tryFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', sample, '-t', '1', '-c', 'copy', '-metadata:s:v:0', 'rotate=90', rotated])
    }
    fx = { dir, sample, silent, cuts, mov, avi, webm, mkv, rotated }
  } catch (error) {
    cleanup(dir)
    throw error
  }
})

after(() => { if (fx) cleanup(fx.dir) })

async function probe(name, container) {
  return probeVideo({ filePath: fx[name], container, ffprobePath: tools.ffprobe, timeoutMs: 20_000 })
}

test('FFmpeg 集成（环境允许时）：五种容器都能从文件头识别并经 FFprobe 读取元数据', async (t) => {
  if (!fx) { t.skip('本机没有 FFmpeg / FFprobe；CI 单元测试仍会运行，集成测试跳过'); return }
  const expected = { sample: 'mp4', mov: 'mov', avi: 'avi', webm: 'webm', mkv: 'mkv' }
  for (const [name, want] of Object.entries(expected)) {
    const filePath = fx[name]
    const head = await readHead(filePath)
    const detected = sniffContainer(head)
    assert.ok(detected, `${name} 应识别出文件头`)
    assert.equal(detected.format, want, name)
    const meta = await probe(name, detected.format)
    assert.equal(meta.container, want)
    assert.equal(meta.hasVideo, true)
    assert.ok(meta.durationSec > 0)
    assert.ok(meta.width > 0 && meta.height > 0)
    assert.ok(meta.bytes > 0)
  }
  const sample = await probe('sample', 'mp4')
  assert.equal(sample.hasAudio, true)
  assert.ok(sample.durationSec >= 3.8 && sample.durationSec <= 4.2)
  assert.equal(sample.width, 480)
  assert.equal(sample.height, 270)
  assert.ok(sample.fps > 24 && sample.fps < 26)
  const silent = await probe('silent', 'mp4')
  assert.equal(silent.hasAudio, false)
})

test('FFmpeg 集成：时长/大小超限在调用模型前拒绝；损坏文件给出可识别错误', async (t) => {
  if (!fx) { t.skip('本机没有 FFmpeg / FFprobe'); return }
  const meta = await probe('sample', 'mp4')
  assert.throws(() => validateVideoLimits(meta, { maxDurationSec: 3, maxFileSizeMB: 100 }), (error) => error.code === 'VIDEO_TOO_LONG')
  assert.throws(() => validateVideoLimits(meta, { maxDurationSec: 300, maxFileSizeMB: 0.01 }), (error) => error.code === 'VIDEO_TOO_LARGE')
  assert.doesNotThrow(() => validateVideoLimits(meta, { maxDurationSec: 300, maxFileSizeMB: 100 }))
  const broken = makeTemp('vv-broken-')
  try {
    const file = join(broken, 'broken.mp4')
    await import('node:fs').then(({ writeFileSync }) => writeFileSync(file, Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from('ftypisom'), Buffer.alloc(80, 7)])))
    const head = await readHead(file)
    const fmt = sniffContainer(head)
    assert.ok(fmt)
    await assert.rejects(probeVideo({ filePath: file, container: fmt.format, ffprobePath: tools.ffprobe, timeoutMs: 10_000 }), (error) => ['CORRUPT_VIDEO', 'UNSUPPORTED_FORMAT', 'DURATION_INVALID'].includes(error.code))
  } finally { cleanup(broken) }
})

test('FFmpeg 集成：场景变化检测找到黑白红三段切换；智能抽帧覆盖开头、结尾与不同颜色转场', async (t) => {
  if (!fx) { t.skip('本机没有 FFmpeg / FFprobe'); return }
  const meta = await probe('cuts', 'mp4')
  const cuts = await detectSceneCuts({ videoPath: fx.cuts, demuxer: meta.demuxer, durationSec: meta.durationSec, threshold: 0.2, ffmpegPath: tools.ffmpeg, timeoutMs: 20_000 })
  assert.ok(cuts.length >= 2, `应找到至少两个转场，实际 ${JSON.stringify(cuts)}`)
  assert.ok(cuts.some((x) => Math.abs(x - 1.4) < 0.12), `应包含 1.4 秒处转场：${cuts}`)
  assert.ok(cuts.some((x) => Math.abs(x - 2.8) < 0.12), `应包含 2.8 秒处转场：${cuts}`)
  await withTaskDir(async (workDir) => {
    const out = await extractFrames({
      videoPath: fx.cuts, meta, workDir, quality: 'standard', maxFrames: 6, imageMaxSide: 160,
      smartFrames: true, sceneEnabled: true, sceneThreshold: 0.2, duplicateThreshold: 2,
      ffmpegPath: tools.ffmpeg, timeoutMs: 20_000,
    })
    assert.ok(out.frames.length >= 3, `至少应保留黑/白/红三种画面，实际 ${out.frames.map((f) => f.timestampSec)}`)
    assert.ok(out.frames.length <= 6)
    assert.ok(out.frames[0].timestampSec < 0.05)
    assert.ok(out.frames.at(-1).timestampSec > meta.durationSec - 0.2)
    assert.ok(out.frames.every((f) => f.hash && Array.isArray(f.mean) && f.mean.length === 3))
    assert.ok(out.frames.some((f) => f.mean[0] > 230 && f.mean[1] > 230 && f.mean[2] > 230), '应覆盖白色画面')
    assert.ok(out.frames.some((f) => f.mean[0] > 200 && f.mean[1] < 40 && f.mean[2] < 40), '应覆盖红色画面')
    assert.ok(out.frames.some((f) => f.mean[0] < 30 && f.mean[1] < 30 && f.mean[2] < 30), '应覆盖黑色画面')
    assert.equal(out.sceneError, '')
    assert.ok(out.sceneCuts.length >= 2)
  })
})

test('FFmpeg 集成：竖屏旋转视频自动纠正——元数据 swap 且实际抽出的 JPEG 为竖图、最长边受限', async (t) => {
  if (!fx) { t.skip('本机没有 FFmpeg / FFprobe'); return }
  const meta = await probe('rotated', 'mp4')
  if (meta.rotation !== 90 && meta.rotation !== 270) { t.skip('此 FFmpeg 构建没有写入/读取旋转显示矩阵，跳过旋转集成用例'); return }
  assert.equal(meta.rotation, 90)
  assert.equal(meta.width, 480)
  assert.equal(meta.height, 270)
  assert.equal(meta.displayWidth, 270)
  assert.equal(meta.displayHeight, 480)
  await withTaskDir(async (workDir) => {
    const out = await extractFrames({
      videoPath: fx.rotated, meta, workDir, quality: 'standard', maxFrames: 3, imageMaxSide: 256,
      smartFrames: false, sceneEnabled: false, ffmpegPath: tools.ffmpeg, timeoutMs: 20_000,
    })
    assert.ok(out.frames.length >= 1)
    const info = ffprobeJson(['-v', 'error', '-print_format', 'json', '-show_streams', out.frames[0].path])
    const stream = info.streams.find((s) => s.codec_type === 'video')
    assert.ok(stream.height > stream.width, `应为竖图：${stream.width}x${stream.height}`)
    assert.ok(stream.width <= 256 && stream.height <= 256, `最长边应≤256：${stream.width}x${stream.height}`)
  })
})

test('FFmpeg 集成：有音轨时提取 16k 单声道 WAV；无音轨跳过且临时目录全部清理', async (t) => {
  if (!fx) { t.skip('本机没有 FFmpeg / FFprobe'); return }
  const sample = await probe('sample', 'mp4')
  const silent = await probe('silent', 'mp4')
  const base = makeTemp('vv-taskbase-')
  try {
    let assigned = ''
    const track = await withTaskDir(async (workDir) => {
      assigned = workDir
      const silentResult = await extractSpeechTrack({ videoPath: fx.silent, meta: silent, workDir, ffmpegPath: tools.ffmpeg, timeoutMs: 20_000 })
      assert.equal(silentResult.status, 'skipped')
      const ok = await extractSpeechTrack({ videoPath: fx.sample, meta: sample, workDir, startSec: 0, endSec: 2, ffmpegPath: tools.ffmpeg, timeoutMs: 20_000 })
      assert.equal(ok.status, 'ok')
      const wav = readFileSync(ok.path)
      assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF')
      assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE')
      assert.ok(wav.length > 1000)
      const audioStream = ffprobeJson(['-v', 'error', '-print_format', 'json', '-show_streams', ok.path]).streams[0]
      assert.equal(audioStream.codec_name, 'pcm_s16le')
      assert.equal(audioStream.channels, 1)
      assert.equal(audioStream.sample_rate, '16000')
      return ok
    }, { base })
    assert.equal(track.status, 'ok')
    assert.equal(readdirSync(base).length, 0, '随机临时目录必须清理干净')
    void assigned
  } finally { cleanup(base) }
})

test('FFmpeg 集成 + 模拟视觉 API：真实视频完整跑通，无音轨自动跳过 ASR，未发真实 API 费用', async (t) => {
  if (!fx) { t.skip('本机没有 FFmpeg / FFprobe'); return }
  const meta = await probe('cuts', 'mp4')
  const settings = normalizeSettings({
    ...DEFAULT_SETTINGS,
    visionProvider: 'local', visionBaseUrl: 'http://127.0.0.1:11434/v1', visionModel: 'mock-vl', visionApiKey: '',
    quality: 'standard', maxFrames: 6, imageMaxSide: 160, smartFrames: true, sceneEnabled: true, sceneThreshold: 0.2,
    asrEnabled: true, asrProvider: 'local', asrBaseUrl: 'http://127.0.0.1:8000/v1', asrModel: 'whisper-local',
    maxRetries: 0, apiTimeoutSec: 5, ffmpegPath: tools.ffmpeg, ffprobePath: tools.ffprobe,
  })
  let calls = 0
  let sentFrames = 0
  const fetchImpl = async (url, options) => {
    calls++
    assert.equal(url, 'http://127.0.0.1:11434/v1/chat/completions')
    const body = JSON.parse(options.body)
    sentFrames = body.messages[1].content.filter((item) => item.type === 'image_url').length
    const visual = fakeVisual({ summary: `真实 FFmpeg 抽出的 ${sentFrames} 张画面。` })
    return jsonResponse({ choices: [{ message: { content: JSON.stringify(visual) } }], usage: { prompt_tokens: 333, completion_tokens: 111 } })
  }
  const base = makeTemp('vv-e2e-')
  try {
    let result = null
    await withTaskDir(async (workDir) => {
      result = await analyzeVideoFile({
        filePath: fx.cuts, container: 'mp4', meta, settings, workDir,
        videoHash: 'a'.repeat(64), deps: { fetchImpl, sleep: async () => {} },
      })
      assert.equal(readFileSync(join(workDir, 'frames', readdirSync(join(workDir, 'frames'))[0])).length > 0, true)
    }, { base })
    assert.equal(calls, 1)
    assert.ok(sentFrames >= 3 && sentFrames <= 6, `实际发送 ${sentFrames} 帧`)
    assert.ok(result.visual.summary.includes(`${sentFrames} 张画面`))
    assert.equal(result.speech.status, 'skipped')
    assert.equal(result.speech.reason, 'no_audio')
    assert.equal(result.selection.sceneCuts.length >= 2, true)
    assert.ok(result.selection.sentFrames === sentFrames)
    assert.equal(result.usage.inputTokens, 333)
    assert.equal(result.usage.outputTokens, 111)
    assert.ok(!JSON.stringify(result).includes(fx.dir))
    assert.equal(readdirSync(base).length, 0, '端到端成功/失败都要清理 task 目录')
  } finally { cleanup(base) }
})
