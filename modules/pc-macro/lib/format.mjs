// format.mjs —— 把宏翻译成人话
//
// 聊天里给主人看的文字都从这里出：一条宏截图式的概览、列表里的一行、回放完的收尾。

/** 毫秒 → "12.3 秒" / "1 分 05 秒"。 */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0))
  if (total < 60_000) return `${(total / 1000).toFixed(1)} 秒`
  const m = Math.floor(total / 60_000)
  const s = Math.round((total % 60_000) / 1000)
  return `${m} 分 ${String(s).padStart(2, '0')} 秒`
}

/** 时间戳 → "11-29 00:12"。当年不显示年份，跨年才显示。 */
export function formatTime(ts) {
  const n = Number(ts) || 0
  if (!n) return ''
  const d = new Date(n)
  const pad = (v) => String(v).padStart(2, '0')
  const year = d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}-`
  return `${year}${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 数一数里面有多少键、多少点击、多少滚轮。 */
export function countKinds(steps) {
  const list = Array.isArray(steps) ? steps : []
  let keys = 0
  let clicks = 0
  let wheels = 0
  let moves = 0
  for (const step of list) {
    const e = String(step && step.e)
    if (e === 'kd') keys++
    else if (e === 'md' || e === 'rd' || e === 'cd') clicks++
    else if (e === 'wu') wheels++
    else if (e === 'mm') moves++
  }
  return { keys, clicks, wheels, moves }
}

function fgLabel(fg) {
  const name = String(fg || '').trim()
  return name ? `当时前台是 ${name}` : '没记到前台程序'
}

/** 步数：store.get() 给的是事件数组，store.list() 给的是数量，两种都要吃得下。 */
export function stepCount(steps) {
  if (Array.isArray(steps)) return steps.length
  const n = Number(steps)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

/** 一条宏的完整概览。 */
export function describeMacro(macro) {
  if (!macro) return '没有这条宏'
  const stats = countKinds(Array.isArray(macro.steps) ? macro.steps : [])
  const parts = []
  if (stats.clicks) parts.push(`点击 ${stats.clicks} 次`)
  if (stats.keys) parts.push(`按键 ${stats.keys} 次`)
  if (stats.wheels) parts.push(`滚轮 ${stats.wheels} 次`)
  if (stats.moves) parts.push(`移动 ${stats.moves} 帧`)
  const lines = [
    `宏「${macro.name}」：${stepCount(macro.steps)} 步 / ${formatDuration(macro.durationMs)}`,
    `内容：${parts.length ? parts.join('、') : '空的'}`,
    `${fgLabel(macro.fg)}${macro.createdAt ? `，录于 ${formatTime(macro.createdAt)}` : ''}`,
  ]
  if (macro.runs) lines.push(`跑过 ${macro.runs} 次${macro.lastRunAt ? `，最后一次 ${formatTime(macro.lastRunAt)}` : ''}`)
  lines.push(macro.confirmedAt ? '状态：主人确认过，可以直接跑' : '状态：还没确认，第一次跑要回口令')
  return lines.join('\n')
}

/** 列表里的一行。 */
export function listLine(macro, index) {
  const stats = countKinds(Array.isArray(macro.steps) ? macro.steps : [])
  const bits = []
  if (stats.clicks) bits.push(`${stats.clicks} 次点击`)
  if (stats.keys) bits.push(`${stats.keys} 次按键`)
  if (stats.wheels) bits.push(`${stats.wheels} 次滚轮`)
  const mark = macro.confirmedAt ? '' : '（未确认）'
  return `${index}. ${macro.name}${mark} — ${stepCount(macro.steps)} 步 / ${formatDuration(macro.durationMs)}${bits.length ? `，${bits.join('、')}` : ''}`
}
