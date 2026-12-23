// 消息归类与结果排版：和 QQ 无关的纯逻辑，单独放这里方便测试。

/** 直接说「签到」：群里任何人都可以这样触发。 */
export const SIGN_WORD = /^(签到|米游社签到|mys签到|原神签到|崩铁签到|绝区零签到|未定签到|星布谷地签到)$/
/** 自然语言请求：「帮我签到」「麻烦给我签到」。只认明确指向她的请求，避免接管群里的普通聊天。 */
export const SIGN_ASK = /^(帮我|给我|麻烦|能不能帮我|可以帮我|可以给我|能不能给我).{0,8}签到/
/** 主人私聊绑定：「绑定米游社」。 */
export const BIND_WORD = /^(绑定米游社|米游社绑定)$/
/** 自然语言绑定：「帮我绑定米游社」。 */
export const BIND_ASK = /^(帮我|给我|麻烦|能不能帮我|可以帮我|可以给我|能不能给我).{0,8}绑(定)?米游社/

/**
 * 判断一条消息是不是签到/绑定请求。
 * 允许前面带 `/` 或 `／`（群友可能顺手把命令写成 `/签到`）。
 * @returns {'sign'|'bind'|null}
 */
export function classifyMessage(text) {
  const t = String(text || '').trim().replace(/^[/／]\s*/, '')
  if (!t) return null
  if (BIND_WORD.test(t) || BIND_ASK.test(t)) return 'bind'
  if (SIGN_WORD.test(t)) return 'sign'
  if (SIGN_ASK.test(t)) return 'sign'
  return null
}

/** 一个账号的签到结果一行文字（发到 QQ 用）。 */
export function accountLine(qq, items, nickname) {
  const name = nickname || items.find((x) => x.nickname)?.nickname || qq
  const detail = items.map((x) => {
    if (x.ok) return x.already ? `${x.game}今天已签` : `${x.game}✓`
    return `${x.game}✗(${x.message || x.retcode || '失败'})`
  }).join(' ')
  return `${name}(${qq})：${detail || '没有可签的角色'}`
}

/**
 * 每日签到汇总：**一条消息**里放表头 + 每个账号一行。
 * 每日通知走 api.sendText 整条发，不走会按行拆气泡的 api.send，否则账号一多就是刷屏。
 * @param {Array<{qq:string, ok:number, total:number, error?:string, items:Array<object>}>} results
 * @param {Date} [when]
 */
export function dailyReportText(results, when = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  const ok = results.reduce((n, r) => n + r.ok, 0)
  const total = results.reduce((n, r) => n + r.total, 0)
  const head = `米游社签到（${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}）：${results.length} 个账号，${ok}/${total} 个游戏签好`
  const lines = results.map((r) => (r.error ? `${r.qq}：${r.error}` : accountLine(r.qq, r.items || [])))
  return [head, ...lines].join('\n')
}
