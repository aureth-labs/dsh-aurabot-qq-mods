// 把设置里的“一行一个”触发词和聊天文字归一化后做整句匹配。

const TRAILING_PUNCTUATION = /[\s。.!！?？,，、~～…]+$/u

export function normalizeTriggerText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TRAILING_PUNCTUATION, '')
    .trim()
    .toLowerCase()
}

export function parseWordList(value) {
  const words = []
  const seen = new Set()
  for (const part of String(value ?? '').split(/[\n\r,，]+/u)) {
    const word = normalizeTriggerText(part)
    if (!word || seen.has(word)) continue
    seen.add(word)
    words.push(word)
  }
  return words
}

export function matchTrigger(text, pauseWords, resumeWords) {
  const value = normalizeTriggerText(text)
  if (!value) return null
  if (pauseWords.includes(value)) return 'pause'
  if (resumeWords.includes(value)) return 'resume'
  return null
}
