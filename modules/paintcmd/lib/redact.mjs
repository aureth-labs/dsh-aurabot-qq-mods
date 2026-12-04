// 出站文本脱敏：token、密码、Cookie 一律不能原样出现。
//
// 2026-11-30 从插件内部 src/core/redact.js 抽出来，自己维护一份。
// 模块把 API Key 发到群里是严重事故，所以这里是**最后一道兜底**：
// 就算上面的调用点漏了，这一层也会把 sk-xxx 这类形状抹掉。

const PATTERNS = [
  // Authorization: Bearer xxx（先于下面的 key=value，免得只抹掉 "Bearer"）
  [/(Authorization["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
  // key=value / key: value 形式
  [/((?:access[_-]?token|token|password|passwd|pwd|secret|api[_-]?key|cookie|MUSIC_U|p_skey|skey|clientkey|authorization)["']?\s*[:=]\s*["']?)([^\s"',;&]{4,})/gi, '$1***'],
  // Bearer xxx
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, '$1***'],
  // OpenAI / 常见 sk- 密钥
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, 'sk-***'],
  // URL 查询参数里的 token
  [/([?&](?:token|access_token|key)=)[^&\s]+/gi, '$1***'],
]

/** 已知的敏感值（比如当前 OneBot token、面板里填的 Key），出现就整段替换。 */
const known = new Set()

/**
 * 登记一个「已知的敏感值」，以后 redact() 遇到它就整段抹掉。
 * 至少要 6 个字符，免得把常用短词也抹了。
 */
export function registerSecret (value) {
  const v = String(value || '')
  if (v.length >= 6) known.add(v)
}

/**
 * 抹掉文本里的敏感信息。
 * @param {string} text
 * @returns {string}
 */
export function redact (text) {
  let s = String(text ?? '')
  for (const v of known) if (v && s.includes(v)) s = s.split(v).join('***')
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep)
  return s
}

/**
 * 一次性脱敏：把「这一把 Key」临时加进已知列表，抹完再删掉。
 *
 * 为什么单独做：模块里多处要回显错误信息，每次都手动登记 / 注销很啰嗦，
 * 而且容易忘。这个函数保证「只在这一段里生效」，不会污染全局。
 *
 * @param {string} text
 * @param {Array<string|null|undefined>} extra 这段文本可能含有的敏感值
 */
export function redactWith (text, extra = []) {
  const added = []
  for (const v of extra) {
    const s = String(v || '')
    if (s.length >= 6 && !known.has(s)) { known.add(s); added.push(s) }
  }
  try {
    return redact(text)
  } finally {
    for (const v of added) known.delete(v)
  }
}
