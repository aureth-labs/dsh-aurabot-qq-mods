// 认聊天里那句「跳舞」。单独放一份，好单独测，也免得入口文件里塞判断。

import { PRESETS } from './motion.mjs'

export const TRIGGERS = ['跳舞', '跳个舞', '跳一个', '跳一段', '跳支舞', '来支舞', '扭一个']

/** 返回 { motion } 或 null。motion 是空串表示用默认舞步。 */
export function parseAsk(text) {
  const clean = String(text || '').trim().replace(/[。.!！?？~～…]+$/, '').trim()
  for (const word of TRIGGERS) {
    if (clean === word) return { motion: '' }
    if (!clean.startsWith(word)) continue
    const rest = clean.slice(word.length).trim()
    if (!rest) return { motion: '' }
    const id = motionIdOf(rest)
    if (id) return { motion: id }
  }
  return null
}

export function motionIdOf(word) {
  const text = String(word || '').trim()
  if (!text) return ''
  if (PRESETS[text]) return text
  const hit = Object.entries(PRESETS).find(([, preset]) => preset.name === text)
  return hit ? hit[0] : ''
}
