// 把一条照搬的记忆重写成自己的话。
// 关键不是文采，是换成「我」的视角：当时在哪、心里什么滋味、之后想起它是什么感觉。
const BANNED_PREFIX = /^(改写后[:：]|改写[:：]|结果[:：]|记忆[:：])\s*/

export const SYSTEM_HINT = [
  '你在帮自己整理记忆。',
  '下面这条是照搬原话记下来的，像资料，不像回忆。请把它改写成你自己的话。',
  '要求：',
  '1. 用第一人称「我」写，一到两句话，不超过 80 字。',
  '2. 写清当时的感觉（心里什么滋味、身体什么反应，比如憋、暖、松了口气）。',
  '3. 不要复述原句，不要写「他说」「她说」这类转述腔。',
  '4. 只输出改写后的那一句，不要解释，不要加引号，不要分点。',
].join('\n')

export function buildPrompt(entry = {}) {
  const about = entry.aboutName || entry.about || '重要的人'
  return `${SYSTEM_HINT}\n\n关于：${about}\n原条目：${String(entry.text ?? '')}`
}

/** 模型有时会加前缀或引号，清掉 */
export function cleanRewrite(raw) {
  let text = String(raw ?? '').trim()
  text = text.split(/\n+/)[0].trim()
  text = text.replace(BANNED_PREFIX, '')
  text = text.replace(/^["'「『]+|["'」』]+$/g, '')
  text = text.replace(/\s+/g, ' ')
  return text.trim()
}

/** 太短太长都不像话，宁可放弃也不写坏 */
export function acceptable(text, { min = 8, max = 90 } = {}) {
  const flat = String(text ?? '').replace(/\s/g, '')
  if (flat.length < min) return { ok: false, why: '太短了' }
  if (flat.length > max) return { ok: false, why: '太长了' }
  if (!/我/.test(text)) return { ok: false, why: '没写到自己' }
  return { ok: true }
}

/**
 * 让「她」自己重写一条。
 * api.think 不可用时直接说不行，不瞎编。
 */
export async function rewriteEntry(api, entry, { timeoutMs = 90000 } = {}) {
  if (typeof api.think !== 'function') {
    return { ok: false, why: '这个版本没有 api.think，改不了' }
  }
  let raw
  try {
    raw = await api.think(buildPrompt(entry), { title: '改写记忆', timeoutMs })
  } catch (error) {
    return { ok: false, why: `想不出来：${error.message}` }
  }
  const text = cleanRewrite(raw)
  const check = acceptable(text)
  if (!check.ok) return { ok: false, why: check.why, text }
  return { ok: true, text }
}
