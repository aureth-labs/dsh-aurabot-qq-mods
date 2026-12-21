import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/config.mjs'
import {
  buildTranscriptionUrl, preflightSpeech, normalizeSpeechSegments, parseSpeechResponse, transcribeAudio,
} from '../lib/speech-recognition.mjs'
import { extractSpeechTrack } from '../lib/audio-extractor.mjs'
import { jsonResponse, makeTemp, cleanup, fakeVideoMeta } from './helpers.mjs'

const asrSettings = (patch = {}) => normalizeSettings({
  ...DEFAULT_SETTINGS, asrEnabled: true, asrProvider: 'local', asrBaseUrl: 'http://127.0.0.1:8000/v1',
  asrApiKey: '', asrModel: 'whisper-local', asrLanguage: 'auto', maxRetries: 0, ...patch,
})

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
