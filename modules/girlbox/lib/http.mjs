// 写接口用的小工具：读请求体、读查询参数、回内容。
//
// 2026-11-30 自己实现，替代插件核心里的 http 小工具 —— 后者虽然写在官方
// API.md 里，但能力扫描会把它算作「插件内部对象」（plugin-internals），
// 上架时会被标成「插件升级后可能失效」。改用标准 http API 就没有这个包袱。

/**
 * 读请求体（JSON）。
 * 解析失败返回 {}，不抛错 —— 前端传坏了不该让整个接口 500。
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {{maxBytes?:number}} [o]
 * @returns {Promise<object>}
 */
export async function readBody (req, o = {}) {
  const max = o.maxBytes ?? 8 * 1024 * 1024
  return await new Promise((resolve) => {
    if (!req || typeof req.on !== 'function') return resolve({})
    // 有些框架已经把 body 解析好了
    if (req.body && typeof req.body === 'object') return resolve(req.body)
    const chunks = []
    let total = 0
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    req.on('data', (c) => {
      total += c.length
      if (total > max) { finish({}); try { req.destroy() } catch (e) {} return }
      chunks.push(c)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) return finish({})
      try { finish(JSON.parse(text)) } catch (e) { finish({}) }
    })
    req.on('error', () => finish({}))
    // 保险：连接断了也要 resolve
    req.on('aborted', () => finish({}))
  })
}

/**
 * 读查询参数（`?a=1&b=2`）。
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {Record<string,string>}
 */
export function readQuery (req) {
  const out = {}
  try {
    const u = new URL(String((req && req.url) || '/'), 'http://x')
    for (const [k, v] of u.searchParams) out[k] = v
  } catch (e) { /* 解析不了就当没参数 */ }
  return out
}

/**
 * 回一段内容。
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string|Buffer} body
 * @param {string} [type]
 */
export function sendRaw (res, status, body, type = 'text/plain; charset=utf-8') {
  try {
    if (!res || res.writableEnded) return
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8')
    res.writeHead(status, { 'content-type': type, 'content-length': buf.length })
    res.end(buf)
  } catch (e) { /* 已经发过了 */ }
}

/** 回 JSON。 */
export function sendJson (res, status, obj) {
  sendRaw(res, status, JSON.stringify(obj), 'application/json; charset=utf-8')
}
