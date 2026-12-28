/**
 * lib/bing.mjs —— 从 cn.bing.com 的搜索结果页里抠出 标题 / 链接 / 摘要（纯函数，好测）。
 */

const ENT = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', ensp: ' ', emsp: ' ' }

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, k) => (ENT[k.toLowerCase()] != null ? ENT[k.toLowerCase()] : m))
}

export function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

/** 解析 Bing 搜索结果页 → [{title, url, snippet}]（最多 limit 条） */
export function parseBingHtml(html, limit = 6) {
  const out = []
  const chunks = String(html || '').split(/<li class="b_algo"/i).slice(1)
  for (const chunk of chunks) {
    const block = chunk.split(/<\/li>/i)[0]
    const h = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block)
    if (!h) continue
    const url = decodeEntities(h[1])
    const title = stripTags(h[2])
    const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block)
    const snippet = p ? stripTags(p[1]) : ''
    if (title) out.push({ title, url, snippet })
    if (out.length >= limit) break
  }
  return out
}

export function bingUrl(term) {
  return 'https://cn.bing.com/search?q=' + encodeURIComponent(term) + '&setlang=zh-Hans&cc=CN'
}
