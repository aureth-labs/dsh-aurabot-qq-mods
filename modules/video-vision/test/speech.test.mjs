import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/config.mjs'
import {
  buildTranscriptionUrl, preflightSpeech, normalizeSpeechSegments, parseSpeechResponse, transcribeAudio,
  buildDeepSeekAsrUrl, splitPcmWavChunks, parseWavBuffer, speechApiKey, DEEPSEEK_ASR_DEFAULT_BASE,
} from '../lib/speech-recognition.mjs'
import { extractSpeechTrack } from '../lib/audio-extractor.mjs'
import { jsonResponse, makeTemp, cleanup, fakeVideoMeta } from './helpers.mjs'

const asrSettings = (patch = {}) => normalizeSettings({
  ...DEFAULT_SETTINGS, asrEnabled: true, asrProvider: 'local', asrBaseUrl: 'http://127.0.0.1:8000/v1',
  asrApiKey: '', asrModel: 'whisper-local', asrLanguage: 'auto', maxRetries: 0, ...patch,
})

function makePcmWav(seconds, { sampleRate = 16000, channels = 1, bits = 16, fill = 0x11 } = {}) {
  const blockAlign = channels * (bits / 8)
  const data = Buffer.alloc(Math.round(seconds * sampleRate) * blockAlign, fill)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii'); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii'); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22); header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * blockAlign, 28); header.writeUInt16LE(blockAlign, 32); header.writeUInt16LE(bits, 34)
  header.write('data', 36, 'ascii'); header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

test('ASR 端点：Base URL 规范补全 /audio/transcriptions，不把 key 放进 URL', () => {
  assert.equal(buildTranscriptionUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/audio/transcriptions')
  assert.equal(buildTranscriptionUrl('http://127.0.0.1:8000'), 'http://127.0.0.1:8000/v1/audio/transcriptions')
  assert.equal(buildTranscriptionUrl('https://example.com/custom/audio/transcriptions'), 'https://example.com/custom/audio/transcriptions')
  assert.throws(() => buildTranscriptionUrl('https://example.com/v1?key=secret'), (error) => error.code === 'NOT_CONFIGURED')
  assert.throws(() => preflightSpeech(asrSettings({ asrBaseUrl: '' })), (error) => error.code === 'NOT_CONFIGURED')
  assert.throws(() => preflightSpeech(asrSettings({ asrProvider: 'openai', asrBaseUrl: 'https://api.example.com/v1', externalDataEnabled: true, externalConsent: true })), (error) => error.code === 'MISSING_API_KEY')
  assert.throws(() => preflightSpeech(asrSettings({ asrBaseUrl: 'https://api.example.com/v1', externalConsent: false })), (error) => error.code === 'EXTERNAL_NOT_CONFIRMED')
  assert.equal(preflightSpeech(asrSettings()).endpoint, 'http://127.0.0.1:8000/v1/audio/transcriptions')
})

test('DeepSeek ASR 端点与共用 Key：默认 https://api.deepseek.com/v1/tools/asr，可回退 asrApiKey，但须外部授权', () => {
  assert.equal(DEEPSEEK_ASR_DEFAULT_BASE, 'https://api.deepseek.com')
  assert.equal(buildDeepSeekAsrUrl(''), 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(buildDeepSeekAsrUrl('https://api.deepseek.com'), 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(buildDeepSeekAsrUrl('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(buildDeepSeekAsrUrl('https://api.deepseek.com/v1/tools/asr'), 'https://api.deepseek.com/v1/tools/asr')
  assert.throws(() => buildDeepSeekAsrUrl('https://api.deepseek.com/v1?key=oops'), (error) => error.code === 'NOT_CONFIGURED')
  const ds = asrSettings({
    asrProvider: 'deepseek', asrBaseUrl: '', asrModel: '', sharedApiKey: 'ds-shared-key',
    externalDataEnabled: true, externalConsent: true,
  })
  assert.equal(speechApiKey(ds), 'ds-shared-key')
  assert.equal(speechApiKey({ ...ds, sharedApiKey: '', asrApiKey: 'asr-only' }), 'asr-only')
  const pre = preflightSpeech(ds)
  assert.equal(pre.provider, 'deepseek')
  assert.equal(pre.endpoint, 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(pre.model, 'deepseek-asr')
  assert.equal(JSON.stringify(pre).includes('ds-shared-key'), false)
  assert.throws(() => preflightSpeech({ ...ds, externalConsent: false }), (error) => error.code === 'EXTERNAL_NOT_CONFIRMED')
  assert.throws(() => preflightSpeech({ ...ds, externalDataEnabled: false, externalConsent: false }), (error) => error.code === 'EXTERNAL_NOT_CONFIRMED')
  assert.throws(() => preflightSpeech({ ...ds, sharedApiKey: '', asrApiKey: '' }), (error) => error.code === 'MISSING_API_KEY')
})

test('DeepSeek ASR WAV 分块：110 秒以内的 16k 单声道 PCM16；每块保留原时间偏移；非法 WAV 拒绝', () => {
  const wav = makePcmWav(5)
  const parsed = parseWavBuffer(wav)
  assert.equal(parsed.sampleRate, 16000)
  assert.equal(parsed.channels, 1)
  assert.equal(parsed.bitsPerSample, 16)
  assert.equal(parsed.dataSize, 5 * 16000 * 2)
  const chunks = splitPcmWavChunks(wav, { maxDurationSec: 2 })
  assert.equal(chunks.length, 3)
  assert.deepEqual(chunks.map((c) => c.durationSec), [2, 2, 1])
  assert.deepEqual(chunks.map((c) => c.startSec), [0, 2, 4])
  assert.ok(chunks.every((c) => c.buffer.subarray(0, 4).toString('ascii') === 'RIFF'))
  assert.deepEqual(chunks.map((c) => parseWavBuffer(c.buffer).dataSize), [64000, 64000, 32000])
  assert.throws(() => parseWavBuffer(Buffer.from('not a wav')), (error) => error.code === 'FFMPEG_FAILED')
  assert.throws(() => splitPcmWavChunks(makePcmWav(1, { sampleRate: 8000 })), (error) => error.code === 'FFMPEG_FAILED')
})

test('DeepSeek ASR 转写：只用 multipart file 字段、共用 Key 放 Authorization；长音频自动分块并回填近似时间戳', async () => {
  const dir = makeTemp('vv-ds-asr-')
  try {
    const audioPath = join(dir, 'audio.wav')
    writeFileSync(audioPath, makePcmWav(115)) // 110s + 5s 两块
    const calls = []
    const settings = asrSettings({
      asrProvider: 'deepseek', asrBaseUrl: '', sharedApiKey: 'ds-shared-key',
      externalDataEnabled: true, externalConsent: true, asrApiKey: '',
    })
    const result = await transcribeAudio({
      audioPath, settings, offsetSec: 10,
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return jsonResponse({ text: calls.length === 1 ? '前面的话' : '后面的话', duration_ms: calls.length === 1 ? 110000 : 5000 })
      },
      sleep: async () => {},
    })
    assert.equal(calls.length, 2)
    for (const call of calls) {
      assert.equal(call.url, 'https://api.deepseek.com/v1/tools/asr')
      assert.equal(call.options.headers.Authorization, 'Bearer ds-shared-key')
      assert.equal(call.options.headers['Content-Type'], undefined)
      const form = call.options.body
      assert.deepEqual([...form.keys()], ['file'], 'DeepSeek ASR 只接受 file 字段，不发送 OpenAI 的 model/response_format')
      assert.equal(form.get('file').name, 'recording.wav')
      assert.equal(form.get('model'), null)
    }
    assert.equal(result.status, 'ok')
    assert.equal(result.provider, 'deepseek')
    assert.equal(result.model, 'deepseek-asr')
    assert.equal(result.text, '前面的话\n后面的话')
    assert.deepEqual(result.segments, [
      { start: 10, end: 120, text: '前面的话' },
      { start: 120, end: 125, text: '后面的话' },
    ])
    assert.equal(JSON.stringify(result).includes('ds-shared-key'), false)
  } finally { cleanup(dir) }
})

test('ASR 返回时间戳按原视频偏移对齐，乱序/非法段被过滤，text 为空时由 segments 拼出', () => {
  const segments = normalizeSpeechSegments([
    { start: 3, end: 1, text: '时间倒置忽略' },
    { start: 1.2, end: 2.3, text: '第二句' },
    { start: 0.1, end: 1.0, text: '第一句' },
    { start: 2, end: 3, text: '' },
    null,
  ], 5)
  assert.deepEqual(segments, [
    { start: 5.1, end: 6, text: '第一句' },
    { start: 6.2, end: 7.3, text: '第二句' },
  ])
  const parsed = parseSpeechResponse({ segments: [{ start: 0, end: 1, text: '你好' }], language: 'zh' }, { offsetSec: 2 })
  assert.equal(parsed.text, '你好')
  assert.equal(parsed.language, 'zh')
  assert.equal(parsed.segments[0].start, 2)
  assert.throws(() => parseSpeechResponse({}), (error) => error.code === 'ASR_BAD_RESPONSE' && error.retryable)
})

test('Whisper 兼容本地服务请求：multipart 文件名固定 audio.wav，支持中文/英文/自动语言', async () => {
  const dir = makeTemp('vv-asr-')
  try {
    const audioPath = join(dir, 'audio.wav')
    writeFileSync(audioPath, Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(128)]))
    const calls = []
    const settings = asrSettings({ asrLanguage: 'zh', asrApiKey: 'asr-secret-key' })
    const result = await transcribeAudio({
      audioPath, settings, offsetSec: 10,
      fetchImpl: async (url, options) => {
        calls.push({ url, options })
        return jsonResponse({ text: '你好，世界', segments: [{ start: 0, end: 1.25, text: '你好，世界' }], language: 'zh' })
      },
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'http://127.0.0.1:8000/v1/audio/transcriptions')
    assert.equal(calls[0].options.headers.Authorization, 'Bearer asr-secret-key')
    assert.equal(calls[0].options.headers['Content-Type'], undefined, 'multipart boundary 由 fetch 生成，不应手动设置')
    const form = calls[0].options.body
    assert.equal(form.get('model'), 'whisper-local')
    assert.equal(form.get('language'), 'zh')
    assert.equal(form.get('response_format'), 'verbose_json')
    assert.equal(form.get('timestamp_granularities[]'), 'segment')
    assert.equal(form.get('file').name, 'audio.wav')
    assert.equal(result.text, '你好，世界')
    assert.deepEqual(result.segments, [{ start: 10, end: 11.25, text: '你好，世界' }])
    assert.equal(result.status, 'ok')
    assert.equal(JSON.stringify(result).includes('asr-secret-key'), false)

    let autoForm
    await transcribeAudio({
      audioPath, settings: asrSettings({ asrLanguage: 'auto' }),
      fetchImpl: async (_url, options) => { autoForm = options.body; return jsonResponse({ text: 'auto ok' }) },
    })
    assert.equal(autoForm.get('language'), null)

    let englishForm
    await transcribeAudio({
      audioPath, settings: asrSettings({ asrLanguage: 'en' }),
      fetchImpl: async (_url, options) => { englishForm = options.body; return jsonResponse({ text: 'ok' }) },
    })
    assert.equal(englishForm.get('language'), 'en')
  } finally { cleanup(dir) }
})

test('ASR 重试与错误分类：5xx 重试，额度/鉴权不重试，最终失败抛可识别错误', async () => {
  const dir = makeTemp('vv-asr2-')
  try {
    const audioPath = join(dir, 'audio.wav')
    writeFileSync(audioPath, Buffer.alloc(64))
    let calls = 0
    const sleeps = []
    const success = await transcribeAudio({
      audioPath, settings: asrSettings({ maxRetries: 2 }),
      sleep: async (ms) => { sleeps.push(ms) },
      fetchImpl: async () => {
        calls++
        if (calls === 1) return jsonResponse({ error: { message: 'busy' } }, { status: 503 })
        return jsonResponse({ text: 'recovered' })
      },
    })
    assert.equal(success.text, 'recovered')
    assert.equal(calls, 2)
    assert.deepEqual(sleeps, [400])

    calls = 0
    const authError = await transcribeAudio({
      audioPath, settings: asrSettings({ maxRetries: 3 }),
      fetchImpl: async () => { calls++; return jsonResponse({ error: { message: 'bad key' } }, { status: 401 }) },
      sleep: async () => {},
    }).then(() => null, (error) => error)
    assert.equal(authError.code, 'ASR_AUTH')
    assert.equal(calls, 1)
    assert.equal(authError.retryable, false)

    calls = 0
    const quotaError = await transcribeAudio({
      audioPath, settings: asrSettings({ maxRetries: 3 }),
      fetchImpl: async () => { calls++; return jsonResponse({ error: { message: 'insufficient_quota' } }, { status: 429 }) },
      sleep: async () => {},
    }).then(() => null, (error) => error)
    assert.equal(quotaError.code, 'ASR_QUOTA')
    assert.equal(calls, 1)

    const badJson = await transcribeAudio({
      audioPath, settings: asrSettings(),
      fetchImpl: async () => new Response('<html>not json</html>', { status: 200 }),
    }).then(() => null, (error) => error)
    assert.equal(badJson.code, 'ASR_BAD_RESPONSE')
  } finally { cleanup(dir) }
})

test('音轨不存在自动跳过：不启动 FFmpeg、不请求 ASR；有音轨才调用提取器', async () => {
  let calls = 0
  const skipped = await extractSpeechTrack({
    videoPath: 'not-used.mp4', meta: fakeVideoMeta({ hasAudio: false }), workDir: '/not-used', deps: { extractAudioTrack: async () => { calls++; return { bytes: 100 } } },
  })
  assert.deepEqual(skipped, { status: 'skipped', reason: 'no_audio', text: '', segments: [] })
  assert.equal(calls, 0)
  const temp = makeTemp('vv-track-')
  try {
    const ok = await extractSpeechTrack({
      videoPath: 'video.mp4', meta: fakeVideoMeta({ hasAudio: true, durationSec: 12 }), workDir: temp,
      startSec: 2, endSec: 5,
      deps: { extractAudioTrack: async (options) => { calls++; assert.equal(options.durationSec, 3); assert.equal(options.startSec, 2); return { bytes: 1234 } } },
    })
    assert.equal(calls, 1)
    assert.equal(ok.status, 'ok')
    assert.equal(ok.path, `${temp}/audio.wav`)
    assert.equal(ok.bytes, 1234)
  } finally { cleanup(temp) }
})
