// 把她自己的记忆接进来：记忆里提过的地点，会让对应场景在这次推荐里往前排，并附一句「记得……」。
// 只读主人指定的那个文件，不碰数据库，也不改记忆。

/** 记忆文件可以是 { items: [{text, importance}] }、裸数组、或者一行一条的纯文本。 */
export function parseMemories(text) {
  const raw = String(text || '').trim()
  if (!raw) return []
  if (raw.startsWith('{') || raw.startsWith('[')) {
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((t) => ({ text: t, importance: 0 }))
    }
    const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : []
    return list
      .map((it) => (typeof it === 'string' ? { text: it, importance: 0 } : {
        text: String(it?.text ?? it?.content ?? '').trim(),
        importance: Number.isFinite(Number(it?.importance)) ? Number(it.importance) : 0,
      }))
      .filter((m) => m.text)
  }
  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((t) => ({ text: t, importance: 0 }))
}

/**
 * 一条记忆对上哪些场景。用场景的 memoryKeys（具体词，2~4 字）比，避免「花」「夜」这种单字乱撞。
 * 返回 Map<sceneId, { hits, quote, importance }>，quote 取最重要那条记忆的原文。
 */
export function matchMemories(scenes = [], memories = []) {
  const out = new Map()
  if (!scenes.length || !memories.length) return out
  for (const mem of memories) {
    const text = String(mem.text || '')
    if (!text) continue
    for (const scene of scenes) {
      const keys = scene.memoryKeys?.length ? scene.memoryKeys : []
      const hit = keys.filter((k) => k && text.includes(k))
      if (!hit.length) continue
      const prev = out.get(scene.id)
      const importance = Number(mem.importance) || 0
      if (!prev) {
        out.set(scene.id, { hits: [...hit], quote: text, importance })
      } else {
        const mergedHits = new Set([...prev.hits, ...hit])
        const better = importance > prev.importance
        out.set(scene.id, {
          hits: [...mergedHits],
          quote: better ? text : prev.quote,
          importance: better ? importance : prev.importance,
        })
      }
    }
  }
  return out
}

/** 记忆原文截短给输出用，太长会把她要回的话撑爆。 */
export function shortenQuote(text, max = 42) {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max)}…`
}
