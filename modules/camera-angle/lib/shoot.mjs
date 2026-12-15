// 出图这一段单独放，因为它碰的是别人的模块（imagegen），出错要能单独说清楚。
//
// 本模块不发任何网络请求：出图交给 plugins 的 imagegen 模块，它自己决定走本地还是云端。

import { composeAngle } from './compose.mjs'

/** 主体描述为空时给个保底，别让提示词只剩机位。 */
const FALLBACK_SUBJECT = '一个人站在画面里，全身自然站姿，衣服整洁'

/** 拼出图用的正向提示词。机位在前、主体在后：模型对开头更当真。 */
export function buildShootPrompt({ angle, subject }) {
  const c = composeAngle(angle)
  const body = String(subject || '').trim() || FALLBACK_SUBJECT
  return [
    c.title ? `${c.title}。` : '',
    c.camera,
    c.body,
    c.frame,
    c.en,
    body,
  ].filter(Boolean).join('')
}

/**
 * 看图床模块在不在、愿不愿意出图。
 * @returns {{ ok: boolean, reason?: string }}
 */
export function checkImageGen(api) {
  const gen = api.lazy('imagegen')
  if (!gen) return { ok: false, reason: '生图模块没在跑（面板「已安装」里看看 imagegen）' }
  if (typeof gen.generate !== 'function') return { ok: false, reason: '生图模块没有 generate，版本可能不对' }
  if (typeof gen.enabled === 'function' && !gen.enabled()) {
    const why = typeof gen.notReadyReason === 'function' ? gen.notReadyReason() : ''
    return { ok: false, reason: why || '生图还没配置好' }
  }
  return { ok: true }
}

/** 真的出一张。返回 Buffer。 */
export async function shoot({ api, angle, subject }) {
  const ready = checkImageGen(api)
  if (!ready.ok) throw new Error(ready.reason)
  const gen = api.lazy('imagegen')
  const prompt = buildShootPrompt({ angle, subject })
  const buf = await gen.generate(prompt)
  if (!buf || !buf.length) throw new Error('生图模块返回了空图')
  return { buf, prompt }
}
