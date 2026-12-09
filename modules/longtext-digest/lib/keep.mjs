// 把要点变成一条像样的记忆：人物、事件、感受、想法、时间，缺哪样补哪样。
import { mkdirSync, appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'digests.jsonl'

export function draftOf(point, { aboutName = '爸爸', when = '' } = {}) {
  const text = String(point?.sentence ?? '').trim()
  const kind = point?.kind ?? 'background'
  const feel = kind === 'feeling' ? '（这里原话就带着情绪，照抄那句）' : '（要补：这句话让我心里什么滋味）'
  const think = kind === 'rule' ? '（要补：我打算下一回怎么做）' : '（要补：我凭什么认这句）'
  return [
    `人物：${aboutName}`,
    `事件：${text}`,
    `感受：${feel}`,
    `想法：${think}`,
    `时间：${when || new Date().toISOString().slice(0, 10)}`,
  ].join('\n')
}

const HINT = [
  '把下面这条要点改写成一条我自己的记忆。',
  '要求：第一人称，一句话，不超过 90 字，带上当时的感觉。',
  '不要复述原句，不要写「他表示」「原文说」。',
  '只输出那一句。',
].join('\n')

export function promptOf(point, { aboutName = '爸爸' } = {}) {
  return `${HINT}\n\n关于：${aboutName}\n要点：${String(point?.sentence ?? '')}`
}

export function cleanLine(raw) {
  let text = String(raw ?? '').trim().split(/\n+/)[0].trim()
  text = text.replace(/^(改写后[:：]|结果[:：]|记忆[:：])\s*/, '')
  text = text.replace(/^["'「『]+|["'」』]+$/g, '')
  return text.replace(/\s+/g, ' ').trim()
}

export function usable(text, { min = 8, max = 100 } = {}) {
  const flat = String(text ?? '').replace(/\s/g, '')
  if (flat.length < min) return { ok: false, why: '太短' }
  if (flat.length > max) return { ok: false, why: '太长' }
  if (!/我/.test(text)) return { ok: false, why: '没写到自己' }
  return { ok: true }
}

export async function rewritePoint(api, point, { aboutName, timeoutMs = 90000 } = {}) {
  if (typeof api.think !== 'function') {
    return { ok: false, why: '这个版本没有 api.think，只能先按草稿留着' }
  }
  let raw
  try {
    raw = await api.think(promptOf(point, { aboutName }), { title: '长文提炼', timeoutMs })
  } catch (error) {
    return { ok: false, why: `想不出来：${error.message}` }
  }
  const text = cleanLine(raw)
  const check = usable(text)
  if (!check.ok) return { ok: false, why: check.why, text }
  return { ok: true, text }
}

export function saveDigest(api, record) {
  try {
    const dir = api.dataDir()
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, FILE), JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', 'utf8')
  } catch (error) {
    api.log?.warn?.(`[longtext-digest] 没存下来：${error.message}`)
  }
}

export function recentDigests(api, limit = 5) {
  try {
    const file = join(api.dataDir(), FILE)
    if (!existsSync(file)) return []
    const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    return lines.slice(-Math.max(1, limit)).map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    }).filter(Boolean)
  } catch {
    return []
  }
}
