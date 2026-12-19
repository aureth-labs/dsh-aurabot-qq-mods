// 把外部来的文字压成一行：去掉控制字符、合并空白、按字符截断。
// 用 Array.from 数中文和 emoji，避免把一个字切成半个代理对。
export function oneLine(value, max = 200) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  return Array.from(text).slice(0, Math.max(0, Number(max) || 0)).join('')
}
