import test from 'node:test'
import assert from 'node:assert/strict'

import { McpClient, McpError, parseRpcResponse, textOf } from '../lib/mcp.mjs'
import { jsonResponse, fakeFetch } from './helpers.mjs'

test('parseRpcResponse：解普通 JSON 的 result', () => {
  const r = parseRpcResponse(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: 1 } }), 'application/json')
  assert.deepEqual(r, { ok: 1 })
})

test('parseRpcResponse：解 SSE，忽略 keep-alive 注释行', () => {
  const body = [
    ': keep-alive',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"成功：浇水"}]}}',
    '',
  ].join('\n')
  const r = parseRpcResponse(body, 'text/event-stream')
  assert.equal(textOf(r), '成功：浇水')
})

test('parseRpcResponse：JSON-RPC error 抛 McpError', () => {
  assert.throws(
    () => parseRpcResponse(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } })),
    (error) => error instanceof McpError && /Method not found/.test(error.message),
  )
})

test('McpClient：POST 到 /mcp，带 JSON-RPC 头和 body，返回工具调用文字', async () => {
  let seen
  const fetchImpl = fakeFetch(({ url, init, body }) => {
    seen = { url, init, body }
    return { content: [{ type: 'text', text: '成功：给 25 株作物浇水' }] }
  })
  const client = new McpClient({ url: 'http://127.0.0.1:18080/mcp', fetchImpl, timeoutMs: 5000 })
  const r = await client.callTool('water_crops', { max: 5 })
  assert.deepEqual(r, { text: '成功：给 25 株作物浇水', isError: false })
  assert.equal(seen.url, 'http://127.0.0.1:18080/mcp')
  assert.equal(seen.init.method, 'POST')
  assert.equal(seen.init.headers['content-type'], 'application/json')
  assert.equal(seen.body.method, 'tools/call')
  assert.equal(seen.body.params.name, 'water_crops')
  assert.deepEqual(seen.body.params.arguments, { max: 5 })
})

test('McpClient：isError 原样带回', async () => {
  const fetchImpl = fakeFetch(() => ({ isError: true, content: [{ type: 'text', text: '失败：体力不够' }] }))
  const client = new McpClient({ url: 'http://x/mcp', fetchImpl })
  const r = await client.callTool('water_crops', {})
  assert.equal(r.isError, true)
  assert.equal(r.text, '失败：体力不够')
})

test('McpClient：超时翻成 timeout，连不上翻成 offline', async () => {
  const timeout = new McpClient({
    url: 'http://x/mcp',
    fetchImpl: async () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }) },
    timeoutMs: 1000,
  })
  await assert.rejects(() => timeout.callTool('get_state'), (e) => e.code === 'timeout')

  const offline = new McpClient({
    url: 'http://x/mcp',
    fetchImpl: async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }) },
  })
  await assert.rejects(() => offline.callTool('get_state'), (e) => e.code === 'offline')
})

test('McpClient：HTTP 非 2xx 报 http 错误', async () => {
  const client = new McpClient({ url: 'http://x/mcp', fetchImpl: async () => jsonResponse('nope', { status: 500, contentType: 'text/plain' }) })
  await assert.rejects(() => client.request('tools/list'), (e) => e.code === 'http' && /500/.test(e.message))
})
