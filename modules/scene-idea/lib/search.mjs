// 检索与排版：把「有啥风景好的场景」这种模糊问法，落到具体的几条上。
import { shortenQuote } from './memory.mjs'

/** 中文没有空格，按二元切分；英文和数字按词切。全是单字的查询原样保留。 */
export function tokenize(query) {
  const text = String(query || '')
    .toLowerCase()
    .replace(/[，。！？、；：,.!?;:'"“”‘’()（）[\]【】]/g, ' ')
    .trim()
  if (!text) return []
  const out = new Set()
  for (const chunk of text.split(/\s+/).filter(Boolean)) {
    if (/^[a-z0-9-]+$/.test(chunk)) {
      out.add(chunk)
      continue
    }
    const chars = [...chunk]
    if (chars.length === 1) out.add(chars[0])
    for (let i = 0; i < chars.length - 1; i++) out.add(chars[i] + chars[i + 1])
  }
  return [...out]
}

function haystack(scene) {
  return [
    scene.name,
    ...scene.tags,
    scene.place,
    scene.time,
    scene.weather,
    scene.light,
    scene.palette,
    ...scene.outfit,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

/** 命中名字/标签权重最高，地点次之，光和时间再次；记忆命中另外加。 */
export function scoreScene(scene, tokens = [], memoryWeight = 0) {
  const mem = memoryWeight && scene.memoryHits ? memoryWeight : 0
  if (!tokens.length) return mem
  const name = scene.name.toLowerCase()
  const tags = scene.tags.join(' ').toLowerCase()
  const rest = haystack(scene)
  let score = 0
  for (const t of tokens) {
    if (name.includes(t)) score += 6
    if (tags.includes(t)) score += 4
    else if (rest.includes(t)) score += 1
  }
  return score + mem
}

/**
 * 按关键词检索。查询为空就是「随便来几条」——按库里顺序取，保证每次结果稳定。
 * tone: any / real / fantasy；count 会被夹在 1~8。
 */
export function searchScenes(scenes = [], { query = '', tone = 'any', count = 3, memoryHits = null, memoryWeight = 3 } = {}) {
  // 记忆命中：贴在场景上再排序，不改原对象
  const withMem = memoryHits && memoryHits.size
    ? scenes.map((s) => (memoryHits.has(s.id) ? { ...s, memoryHits: memoryHits.get(s.id) } : s))
    : scenes
  const n = Number(count)
  const limit = Math.min(8, Math.max(1, Number.isFinite(n) ? n : 3))
  const pool = tone === 'any' ? withMem : withMem.filter((s) => s.kind === tone)
  const list = pool.length ? pool : withMem
  const tokens = tokenize(query)
  if (!tokens.length) {
    // 没有查询词时，记忆多的排前面，其余保持原顺序
    return [...list]
      .map((scene, i) => ({ scene, i, mem: scene.memoryHits ? scene.memoryHits.hits.length * memoryWeight : 0 }))
      .sort((a, b) => b.mem - a.mem || a.i - b.i)
      .slice(0, limit)
      .map((row) => row.scene)
  }
  const scored = list
    .map((scene) => ({ scene, score: scoreScene(scene, tokens, scene.memoryHits ? memoryWeight : 0) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
  if (!scored.length) return []
  return scored.slice(0, limit).map((row) => row.scene)
}

/** 一条场景拍成她看得懂的几行。hint=false 就不带提示词片段（她自己会写的时候用不上）。 */
export function formatScene(scene, { hint = true } = {}) {
  const lines = [`【${scene.name}】 ${scene.time || ''}${scene.weather ? ` · ${scene.weather}` : ''}`.trim()]
  if (scene.place) lines.push(`地点：${scene.place}`)
  const cam = [scene.camera.height, scene.camera.distance, scene.camera.framing].filter(Boolean).join('，')
  if (cam) lines.push(`机位：${cam}`)
  if (scene.light) lines.push(`光：${scene.light}`)
  if (scene.palette) lines.push(`配色：${scene.palette}`)
  if (scene.outfit.length) lines.push(`衣服：${scene.outfit.join(' / ')}`)
  if (scene.memoryHits?.quote) {
    const quote = shortenQuote(scene.memoryHits.quote)
    lines.push(`记得：${quote}`)
  }
  if (hint && scene.hint) lines.push(`可抄：${scene.hint}`)
  return lines.join('\n')
}

export function formatList(scenes = [], { title = '', hint = true } = {}) {
  if (!scenes.length) return '没找到对得上的场景。换个词试试，或者报个偏向：海边 / 夜 / 雨 / 室内 / 山。'
  const head = title ? `${title}（${scenes.length} 个）` : `给你 ${scenes.length} 个`
  return [head, '', ...scenes.map((s) => formatScene(s, { hint }))].join('\n\n')
}
