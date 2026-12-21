// 共用的可取消重试小工具。测试可注入 sleep，避免真的等待。

export const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function retryWithBackoff(run, {
  maxRetries = 0,
  baseDelayMs = 350,
  maxDelayMs = 4000,
  sleep = defaultSleep,
  signal = null,
  onRetry = null,
} = {}) {
  const limit = Math.max(0, Math.min(8, Number(maxRetries) || 0))
  let lastError
  for (let attempt = 0; attempt <= limit; attempt++) {
    if (signal?.aborted) throw signal.reason || new Error('已取消')
    try {
      return await run(attempt)
    } catch (error) {
      lastError = error
      if (attempt >= limit || error?.retryable !== true) throw error
      if (signal?.aborted) throw signal.reason || error
      const hinted = Number(error?.retryAfterMs)
      const backoff = Number.isFinite(hinted) && hinted > 0 ? hinted : baseDelayMs * (2 ** attempt)
      const wait = Math.max(0, Math.min(maxDelayMs, backoff))
      if (typeof onRetry === 'function') {
        try { onRetry({ attempt: attempt + 1, maxRetries: limit, waitMs: wait, code: error.code || '' }) } catch {}
      }
      await sleep(wait)
    }
  }
  throw lastError
}

