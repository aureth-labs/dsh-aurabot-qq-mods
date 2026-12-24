// 读取面板接口请求体的小工具：不依赖宿主内部对象（不碰 core 接口），避免申请 plugin-internals。

/** 读 JSON 请求体。测试里可直接用 { __body: {...} } 传入。 */
export async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  if (req && Object.prototype.hasOwnProperty.call(req, '__body')) return req.__body || {}
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') return {}
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > maxBytes) throw new Error(`请求体太大了（最多 ${Math.round(maxBytes / 1024 / 1024)}MB）`)
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('请求体不是合法的 JSON')
  }
}
