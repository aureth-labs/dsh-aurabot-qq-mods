// 测试用的小工具：拼假的 MCP 回复、假 fetch。

export const SAMPLE_STATE = [
  '时间：第1年秋3日 17:30（Wed），天气：下雨，明天天气：刮风',
  '金钱：10858g  体力：176/270  生命：100/100  今日运气：+0.02',
  '',
  '## 位置',
  '地点：Beach（棕榈镇海滩），室外，地图大小 104x50',
  '你站在 (31,36)，面朝下',
  '',
  '## 背包',
  '0: 铜喷壶（水 29/55）',
].join('\n')

export const TITLE_STATE = '游戏还没有进入存档（在标题画面或正在加载）。请玩家先读取存档。'

export function jsonResponse(payload, { status = 200, contentType = 'application/json' } = {}) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => raw,
  }
}

/**
 * handler 收到 { url, init, body }，返回 result（自动包成 JSON-RPC 回复）、
 * 一个响应对象（jsonResponse 的结果）或者直接抛错。
 */
export function fakeFetch(handler) {
  const calls = []
  const impl = async (url, init) => {
    const body = JSON.parse(init.body)
    const entry = { url, init, body }
    calls.push(entry)
    const r = await handler(entry)
    if (r && typeof r === 'object' && 'ok' in r && typeof r.text === 'function') return r
    return jsonResponse({ jsonrpc: '2.0', id: body.id, result: r })
  }
  impl.calls = calls
  return impl
}

/** 只认几个常用工具的最小 MCP 假服务器。 */
export function simpleServer({ state = SAMPLE_STATE, action = '成功：做完了', initialize, tools } = {}) {
  return fakeFetch(({ body }) => {
    if (body.method === 'initialize') {
      return initialize ?? { protocolVersion: '2025-06-18', serverInfo: { name: 'dsh-stardew-blind-whale-farmer' }, instructions: '要点：先看状态再行动。' }
    }
    if (body.method === 'tools/list') {
      return {
        tools: tools ?? [
          { name: 'get_state', description: '读取当前游戏状态。', inputSchema: { type: 'object', properties: { full: { type: 'boolean' }, section: { type: 'string' } } } },
          { name: 'water_crops', description: '给本地点所有需要浇水的作物浇水。', inputSchema: { type: 'object', properties: { max: { type: 'number' } } } },
          { name: 'cancel_action', description: '中止正在执行的长动作。', inputSchema: { type: 'object', properties: {} } },
        ],
      }
    }
    if (body.method === 'tools/call') {
      const name = body.params?.name
      if (name === 'get_state') return { content: [{ type: 'text', text: state }] }
      return { content: [{ type: 'text', text: action }] }
    }
    return {}
  })
}
