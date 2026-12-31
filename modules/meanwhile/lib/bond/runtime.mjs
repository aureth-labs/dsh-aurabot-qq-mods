export function warningSink(api) {
  const last = new Map()
  return (key, e) => {
    if (Date.now() - (last.get(key) || 0) < 300000) return
    last.set(key, Date.now())
    api.log.warn('meanwhile ' + key + ' ' + (e.code || e.name))
  }
}

export async function ask(api, options, ms, task) {
  let timer
  try {
    return await Promise.race([api.ask(options,task), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('模型请求超时')), ms)
    })])
  } finally { clearTimeout(timer) }
}

// Track quoted strings and escapes so braces in replies do not end an object.
export function parseResult(raw, accept) {
  let start, depth = 0, quoted = false, escape = false, result = null
  const s = String(raw ?? '')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (escape) escape = false
      else if (c === '\\') escape = true
      else if (c === '"') quoted = false
    } else if (c === '{') {
      if (!depth++) start = i
    } else if (depth && c === '"') quoted = true
    else if (depth && c === '}' && !--depth) {
      try {
        const value = JSON.parse(s.slice(start, i + 1))
        if (accept(value)) result = value
      } catch (e) { if (!(e instanceof SyntaxError)) throw e }
    }
  }
  return result
}

export function dayStr(t) {
  const d = new Date(t)
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-')
}

export function cleanReply(text) {
  if (/^\s*[\[{]/.test(text)) {
    try { JSON.parse(text); return undefined }
    catch (e) { if (!(e instanceof SyntaxError)) throw e }
  }
  const cleaned = text.split(/(\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\n\x60]*\x60)/g)
    .map((part, i) => i % 2 ? part : part
      .replace(/<acp\b[^>]*>\s*m\d{4,6}\s*(?:<\/acp>)?/gi, '')
      .replace(/<\/?acp\s*>/gi, '')
      .replace(/^[ \t]*❌?\s*\[ACP\][^\n]*/gm, '')
      .replace(/<｜｜DSML｜｜([^ >]+)[^>]*>[\s\S]*?<\/｜｜DSML｜｜\1\s*>/g, '')
      .replace(/<\/?｜｜DSML｜｜[^>]*>/g, '')
      .replace(/<\/?(?:p|div|span|br|hr|b|i|u|em|strong|h[1-6]|ul|ol|li|blockquote|font)(?:\s[^<>]*)?\/?>/gi, '')
      .replace(/&nbsp;/g, ' ')).join('')
  return cleaned === text ? undefined : cleaned.trim() ? cleaned : null
}

