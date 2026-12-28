// 纯文本工具：不碰网络、进程和文件，方便单测。

/** 游戏此刻在不在存档里（不是标题画面、也不是正在加载）。 */
export function inSaveGame(text) {
  const s = String(text ?? '')
  if (!s.trim()) return false
  return !/还没(有)?进入存档|在标题画面|正在加载/.test(s)
}

/** 内容过长时截掉尾巴，留个说明。状态原文动辄几万字。 */
export function trimText(text, limit = 8000) {
  const s = String(text ?? '')
  if (s.length <= limit) return s
  return `${s.slice(0, limit)}\n……（还有 ${s.length - limit} 字没显示，已截断）……`
}

export function toolSignature(tool) {
  const props = tool?.inputSchema?.properties || {}
  const need = new Set(tool?.inputSchema?.required || [])
  return Object.keys(props).map((k) => (need.has(k) ? k : `${k}?`)).join(', ')
}

function firstSentence(description, max = 100) {
  const s = String(description ?? '').replace(/\s+/g, ' ').trim()
  const m = s.match(/^[^。.\n]+[。.]?/)
  return (m ? m[0] : s).slice(0, max)
}

/**
 * 把游戏模组的 tools/list 变成一段她能读的说明。
 * 不带关键词时附上模组自己的行动要点（太长，截前 4500 字）。
 */
export function buildHelp(tools, instructions, query = '') {
  const list = Array.isArray(tools) ? tools : []
  const q = String(query ?? '').trim().toLowerCase()
  const matched = q
    ? list.filter((t) => `${t.name}\n${t.description || ''}`.toLowerCase().includes(q))
    : list
  if (q && matched.length === 0) {
    return { ok: false, message: `没有找到包含「${q}」的动作。可以不带关键词看全部。` }
  }
  const parts = []
  if (!q && instructions) parts.push(trimText(String(instructions).trim(), 4500))
  parts.push(`## 动作（${matched.length}/${list.length}）`)
  for (const t of matched) {
    const desc = q
      ? String(t.description || '').replace(/\s+/g, ' ').trim().slice(0, 280)
      : firstSentence(t.description, 110)
    parts.push(`- ${t.name}(${toolSignature(t)})：${desc}`)
  }
  return { ok: true, message: trimText(parts.join('\n'), 16000) }
}

/** 给 QQ 命令用的短摘要：时间、钱、体力、地点、有没有动作在跑。 */
export function summarizeState(text) {
  const picked = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    if (/^(【正在执行】|【本次游玩|时间：|金钱：|地点：|你站在 |当前界面)/.test(t)) picked.push(t)
  }
  return [...new Set(picked)]
    .slice(0, 12)
    .map((l) => (l.length > 300 ? `${l.slice(0, 300)}…` : l))
    .join('\n')
}

/** /星露谷听令 动作 <动作名> [JSON 参数] 的参数解析。 */
export function parseActionAndArgs(tail) {
  const s = String(tail ?? '').trim()
  if (!s) {
    return { error: '要写动作名。比如：/星露谷听令 动作 water_crops  或  /星露谷听令 动作 water_crops {"max":5}（先用 /星露谷听令 帮助 看全部动作）' }
  }
  const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s+([\s\S]*))?$/.exec(s)
  if (!m) return { error: '动作名只能由字母、数字、下划线组成，比如 water_crops。' }
  const action = m[1]
  const rest = (m[2] ?? '').trim()
  if (!rest) return { action, args: {} }
  let args
  try {
    args = JSON.parse(rest)
  } catch {
    return { error: '参数要是 JSON 对象，比如 {"max":5}。' }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { error: '参数要是 JSON 对象，比如 {"max":5}。' }
  }
  return { action, args }
}

/** 把异常翻成她看得懂、能照着下一步做的话。 */
export function describeError(error, { port = 18080, timeoutSeconds = 120 } = {}) {
  const code = error?.code
  if (code === 'timeout' || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return `等了 ${timeoutSeconds} 秒没等到游戏回话。动作可能还在游戏里继续：先别重复执行，用 stardew_status 看看状态；如果状态里没有“正在执行”，再决定要不要重来。`
  }
  if (code === 'offline') {
    return `连不上游戏（127.0.0.1:${port}）。确认《星露谷物语》已经用 SMAPI 启动、装了 BlindWhaleFarmer 模组并且读档进了农场；也可以在 QQ 私聊发「/星露谷听令 启动」。`
  }
  return `游戏那边出错了：${String(error?.message || error).slice(0, 300)}`
}
