// 跟协议端要转发正文：get_forward_msg 的参数名各家不一样（id / message_id / res_id），
// 这里按协议端常见顺序逐个试、记住能用的那个，并做缓存、去重和自检。
//
// 只用插件给的 OneBot 出口（api.core.onebot / api.onebot），不直接连任何外部网址。

export const PARAMS = ['id', 'message_id', 'res_id']

// 协议端没实现这个接口时的典型报错。命中就直说「不支持」，不用再换参数名重试。
export const UNSUPPORTED_RE = /unknown action|unsupported|not ?implemented|no such action|invalid action|api[_ ]?not[_ ]?found|不支持|未实现|没有这个接口|未知的?\s*api/i
const TIMEOUT_RE = /timeout|timed out|超时/i

const nodesOf = (result) => {
  if (Array.isArray(result?.messages)) return result.messages
  if (Array.isArray(result?.data?.messages)) return result.data.messages
  if (Array.isArray(result?.message)) return result.message
  return []
}

export function createGateway({ core, onebot, options }) {
  const cache = new Map()
  const inflight = new Map()
  const state = { calls: 0, goodParam: '', lastOkAt: 0, lastError: '' }

  const ttlMs = () => options().cacheMinutes * 60_000

  const call = async (action, params, timeoutMs = 15000) => {
    state.calls++
    if (core?.onebot?.call) return core.onebot.call(action, params, { timeoutMs })
    if (typeof onebot === 'function') return onebot(action, params)
    throw new Error('插件没有提供 OneBot 出口')
  }

  /** 参数名顺序：手动指定就只用它；自动则把上次成功的排最前。 */
  const paramOrder = () => {
    const chosen = options().idParam
    if (chosen !== 'auto') return [chosen]
    const base = options().protocol === 'lagrange' ? ['message_id', 'id', 'res_id'] : PARAMS
    return [...new Set([state.goodParam, ...base].filter(Boolean))]
  }

  const remember = (id, nodes, param) => {
    state.goodParam = param
    state.lastOkAt = Date.now()
    state.lastError = ''
    cache.set(id, { at: Date.now(), nodes, param })
    if (cache.size > 200) cache.delete(cache.keys().next().value)
  }

  /**
   * 拿到一条转发的节点。
   * ref 是 { id }、{ nodes } 或两者都有；{ nodes } 直接返回，不再问协议端。
   */
  async function fetchNodes(ref, { timeoutMs = 15000, fresh = false } = {}) {
    if (Array.isArray(ref?.nodes) && ref.nodes.length) {
      return { ok: true, nodes: ref.nodes, param: 'inline', empty: false }
    }
    const id = ref?.id === undefined || ref?.id === null ? '' : String(ref.id)
    if (!id) return { ok: false, nodes: [], empty: false, error: '这条转发没有 ID' }

    const hit = cache.get(id)
    if (!fresh && hit && Date.now() - hit.at < ttlMs()) {
      return { ok: true, nodes: hit.nodes, param: hit.param, cached: true, empty: false }
    }
    if (inflight.has(id)) return inflight.get(id)

    const job = (async () => {
      let lastError = ''
      let empty = null
      for (const param of paramOrder()) {
        try {
          const nodes = nodesOf(await call('get_forward_msg', { [param]: id }, timeoutMs))
          if (nodes.length) {
            remember(id, nodes, param)
            return { ok: true, nodes, param, empty: false }
          }
          // 接口回了但一条消息都没有：可能真的空，也可能是这个参数名不对，换下一个试。
          empty = { ok: true, nodes: [], param, empty: true }
        } catch (error) {
          lastError = String(error?.message || error || '')
          if (UNSUPPORTED_RE.test(lastError)) {
            state.lastError = lastError
            return { ok: false, nodes: [], empty: false, unsupported: true, error: lastError }
          }
        }
      }
      if (empty) return empty
      state.lastError = lastError
      return { ok: false, nodes: [], empty: false, unsupported: false, error: lastError || '拉取转发失败' }
    })()

    inflight.set(id, job)
    try {
      return await job
    } finally {
      inflight.delete(id)
    }
  }

  /** 协议端自检：问版本、拿一个肯定不存在的 ID 探接口在不在。 */
  async function probe() {
    const out = { version: null, versionName: '', api: 'unknown', unsupported: false, error: '' }
    try {
      const version = await call('get_version_info', {}, 8000)
      out.version = version || null
      out.versionName = [version?.app_name, version?.app_version].filter(Boolean).join(' ')
    } catch (error) {
      out.error = String(error?.message || error || '')
    }

    const probeId = `aurabot-probe-${Date.now().toString(36)}`
    try {
      await call('get_forward_msg', { id: probeId }, 8000)
      out.api = 'ok'
    } catch (error) {
      const message = String(error?.message || error || '')
      out.error = message
      if (TIMEOUT_RE.test(message)) out.api = 'timeout'
      else if (UNSUPPORTED_RE.test(message)) {
        out.api = 'unsupported'
        out.unsupported = true
      } else out.api = 'ok' // 接口因为 ID 不存在而报错，说明它是存在的
    }
    return out
  }

  /** 拿一条真实转发逐个参数试，告诉主人现在哪个参数名能用。 */
  async function probeParam(ref, { timeoutMs = 8000 } = {}) {
    const id = ref?.id === undefined || ref?.id === null ? '' : String(ref.id)
    if (!id) return []
    const results = []
    for (const param of PARAMS) {
      try {
        const nodes = nodesOf(await call('get_forward_msg', { [param]: id }, timeoutMs))
        results.push({ param, ok: nodes.length > 0, count: nodes.length, empty: nodes.length === 0 })
        if (nodes.length) remember(id, nodes, param)
      } catch (error) {
        const message = String(error?.message || error || '')
        results.push({ param, ok: false, error: message, unsupported: UNSUPPORTED_RE.test(message) })
      }
    }
    return results
  }

  const stats = () => ({ ...state, cached: cache.size })

  return { fetchNodes, probe, probeParam, stats }
}
