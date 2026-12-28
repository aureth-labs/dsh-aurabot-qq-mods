export const SETTINGS_DEFAULTS = Object.freeze({
  autoRead: true,
  maxChars: 4000,
  timeoutMs: 10000,
  cookie: '',
})

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

export function normalizeCookie(value) {
  if (typeof value !== 'string') return ''
  const cookie = value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/^cookie\s*:\s*/i, '')
    .trim()
  if (!cookie) return ''
  return cookie.includes('=') ? cookie : `SESSDATA=${cookie}`
}

export function normalizeSettings(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    autoRead: source.autoRead !== false,
    maxChars: clampInt(source.maxChars, SETTINGS_DEFAULTS.maxChars, 500, 12000),
    timeoutMs: clampInt(source.timeoutMs, SETTINGS_DEFAULTS.timeoutMs, 2000, 30000),
    cookie: normalizeCookie(source.cookie),
  }
}

export function errorMessage(error) {
  if (error == null) return '未知错误'
  if (typeof error === 'string') return error
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return '请求超时或已取消'
  return typeof error.message === 'string' && error.message ? error.message : String(error)
}
