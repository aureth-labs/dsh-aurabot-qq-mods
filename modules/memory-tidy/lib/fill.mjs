// 补一条缺样的记忆：只补「感受」和「想法」这两样，别的不许编。
import { LABELS, judge } from './dims.mjs'

const HINT = [
  '下面这条记忆缺了几样，帮我补齐。',
  '规矩：',
  '1. 事实一个字不许改，也不许加没发生的事。',
  '2. 缺感受，就写出当时心里那一下；缺想法，就写出我凭什么这么判。',
  '3. 第一人称，一句话，不超过 110 字。',
  '4. 只输出改好的那一句。',
].join('\n')

export function promptOf(entry, missing) {
  return `${HINT}\n\n原条目：${String(entry?.text ?? '')}\n缺的样：${missing.map((key) => LABELS[key] || key).join('、')}`
}

export function cleanLine(raw) {
  let text = String(raw ?? '').trim().split(/\n+/)[0].trim()
  text = text.replace(/^(改写后[:：]|补好后[:：]|结果[:：])\s*/, '')
  text = text.replace(/^["'「『]+|["'」』]+$/g, '')
  return text.replace(/\s+/g, ' ').trim()
}

/** 补完要真比原来齐，不齐就不认 */
export function improved(before, afterText) {
  const a = judge({ text: before })
  const b = judge({ text: afterText })
  if (String(afterText).replace(/\s/g, '').length > 140) return { ok: false, why: '太长了' }
  if (!/我/.test(afterText)) return { ok: false, why: '没写到自己' }
  if (b.missing.length >= a.missing.length) return { ok: false, why: '补完也没多出一样' }
  return { ok: true, before: a, after: b }
}

export async function fillEntry(api, entry, { timeoutMs = 90000 } = {}) {
  const verdict = judge(entry)
  if (verdict.complete) return { ok: false, why: '五样齐了，不用补' }
  const missing = verdict.missing.filter((key) => key === 'feeling' || key === 'think' || key === 'time')
  if (missing.length === 0) {
    return { ok: false, why: '缺的是人物或事件，这两样不能编，得你亲口说' }
  }
  if (typeof api.think !== 'function') {
    return { ok: false, why: '这个版本没有 api.think，补不了' }
  }
  let raw
  try {
    raw = await api.think(promptOf(entry, missing), { title: '整理记忆', timeoutMs })
  } catch (error) {
    return { ok: false, why: `想不出来：${error.message}` }
  }
  const text = cleanLine(raw)
  const check = improved(entry.text, text)
  if (!check.ok) return { ok: false, why: check.why, text }
  return { ok: true, text, before: check.before, after: check.after }
}
