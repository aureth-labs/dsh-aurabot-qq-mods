// BlindWhaleFarmer 模组的 MCP 服务器走本机 HTTP + JSON-RPC 2.0。
// 这一层只管协议：发请求、解 JSON / SSE、把 tools/call 的文字取出来。

export class McpError extends Error {
  constructor(message, code = 'mcp', cause) {
    super(message)
    this.name = 'McpError'
    this.code = code
    if (cause) this.cause = cause
  }
}

function unwrap(message) {
  if (!message || typeof message !== 'object') throw new McpError('游戏回了看不懂的内容', 'protocol')
  if (message.error) {
    const e = message.error
    const text = typeof e === 'string' ? e : (e.message || `MCP 错误 ${e.code ?? ''}`.trim())
    throw new McpError(text, 'rpc')
  }
  if (!('result' in message)) throw new McpError('游戏的回复里没有 result', 'protocol')
  return message.result
}

/**
 * 解一次 MCP 回复。平时是 application/json；
 * 动作走久了会改成 text/event-stream（data: {...}，中间夹 ": keep-alive" 注释行）。
 */
export function parseRpcResponse(text, contentType = '') {
  const raw = String(text ?? '')
  const looksSse = String(contentType).includes('text/event-stream') || /^\s*(data:|event:|:)/m.test(raw)
  if (!looksSse) {
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      throw new McpError('游戏的回复不是合法 JSON', 'protocol')
    }
    return unwrap(message)
  }
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data) continue
    let message
    try {
      message = JSON.parse(data)
    } catch {
      continue
    }
    if (message && ('result' in message || 'error' in message)) return unwrap(message)
  }
  throw new McpError('游戏的回复里没有结果（连接可能中途断了）', 'protocol')
}

/** tools/call 的 result.content：把 type=text 的拼成一段。 */
export function textOf(result) {
  return (Array.isArray(result?.content) ? result.content : [])
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

function wrapFetchError(error, timeoutMs) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return new McpError(`等了 ${Math.round(timeoutMs / 1000)} 秒没等到游戏回话`, 'timeout', error)
  }
  const code = error?.cause?.code || error?.code || ''
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || /fetch failed/i.test(String(error?.message || ''))) {
    return new McpError('连不上游戏（连接被拒绝或断开）', 'offline', error)
  }
  return new McpError(String(error?.message || error), 'network', error)
}

export class McpClient {
  constructor({ url, timeoutMs = 30000, fetchImpl = (u, init) => fetch(u, init) }) {
    this.url = url
    this.timeoutMs = timeoutMs
    this.fetchImpl = fetchImpl
    this.seq = 0
  }

  async request(method, params = {}, timeoutMs = this.timeoutMs) {
    const body = JSON.stringify({ jsonrpc: '2.0', id: ++this.seq, method, params })
    let res
    let raw
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      })
      raw = await res.text()
    } catch (error) {
      throw wrapFetchError(error, timeoutMs)
    }
    if (!res.ok) throw new McpError(`游戏模组回了 HTTP ${res.status}：${String(raw).slice(0, 200)}`, 'http')
    return parseRpcResponse(raw, res.headers?.get?.('content-type') || '')
  }

  async initialize(timeoutMs = 8000) {
    return this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'aurabot-stardew-command', version: '1.0.0' },
    }, timeoutMs)
  }

  async listTools(timeoutMs = 15000) {
    const result = await this.request('tools/list', {}, timeoutMs)
    return Array.isArray(result?.tools) ? result.tools : []
  }

  async callTool(name, args = {}, timeoutMs = this.timeoutMs) {
    const result = await this.request('tools/call', { name, arguments: args }, timeoutMs)
    return { text: textOf(result), isError: Boolean(result?.isError) }
  }
}
