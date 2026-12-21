// 把转写和比对接起来，对外只留一个 precheck。
import { transcribe, describeMissing } from './asr.mjs'
import { describe, judge } from './compare.mjs'

/** 长音频只取前面一段来核，免得一份十分钟的稿子转半天 */
export function clampText(text, maxChars = 400) {
  const body = String(text ?? '')
  if (body.length <= maxChars) return body
  return body.slice(0, maxChars)
}

/**
 * 发语音前的自检。
 * audio 必填；expected 是「本来打算说的话」，给了才比得出内容对不对。
 */
export async function runPrecheck(api, options = {}) {
  const settings = api.settings() || {}
  if (settings.on === false) {
    return { ok: false, skipped: true, message: '语音自检关着呢，先去面板打开' }
  }

  const audio = String(options.audio ?? '').trim()
  if (!audio) return { ok: false, message: '没给音频文件，我不知道该听哪一条' }

  const missing = describeMissing(settings)
  if (missing) return { ok: false, message: missing }

  const expected = clampText(options.expected ?? '', Number(settings.maxChars) || 400)

  try {
    const { text } = await transcribe(settings, audio, { timeoutMs: settings.timeoutMs })
    const result = judge(expected, text, {
      minScore: Number(settings.minScore) || 0.6,
      minChars: Number(settings.minChars) || 2,
    })
    const transcript = String(text).trim()
    const lines = [
      describe(result),
      transcript ? '听到的是：' + transcript.slice(0, 200) : '一个字都没转出来',
    ]
    if (expected) lines.push('本来要说：' + expected.slice(0, 200))
    return {
      ok: true,
      verdict: result.verdict,
      score: result.score,
      reasons: result.reasons,
      missing: result.missing,
      transcript,
      expected,
      message: lines.join('\n'),
    }
  } catch (error) {
    api.log?.warn?.(`[voice-precheck] 没转成：${error.message}`)
    return { ok: false, message: '没转成：' + error.message }
  }
}
