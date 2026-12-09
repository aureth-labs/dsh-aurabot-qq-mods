// 把已装的模块列出来，对着能力表一格一格查。
import { DIMENSIONS, hitsDimension } from './catalog.mjs'

/** 从内核里取模块列表，取不到就老实返回空 */
export function moduleList(api) {
  let raw
  try {
    raw = api.core?.modules?.status?.()
  } catch {
    return { ok: false, why: '接不上模块内核，查不了' }
  }
  if (!raw) return { ok: false, why: '模块内核没给出状态' }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.items) ? raw.items : Array.isArray(raw.modules) ? raw.modules : []
  const items = list.map((item) => {
    if (typeof item === 'string') return { id: item, enabled: true }
    const id = String(item?.id ?? item?.name ?? item?.module ?? '').trim()
    const state = String(item?.status ?? item?.state ?? '').toLowerCase()
    const enabled = item?.enabled !== false && state !== 'off' && state !== 'stopped' && state !== 'disabled'
    return { id, enabled }
  }).filter((item) => item.id)
  return { ok: true, items }
}

/** 一格一格对：谁在这一格里，谁空着 */
export function scan(api) {
  const listed = moduleList(api)
  if (!listed.ok) return listed
  const rows = DIMENSIONS.map((dimension) => {
    const hits = listed.items.filter((item) => hitsDimension(item.id, dimension))
    return {
      key: dimension.key,
      label: dimension.label,
      hint: dimension.hint,
      symptom: dimension.symptom,
      fix: dimension.fix,
      modules: hits.map((item) => item.id),
      covered: hits.length > 0,
    }
  })
  return {
    ok: true,
    total: listed.items.length,
    rows,
    missing: rows.filter((row) => !row.covered),
  }
}

/** 一句能对外说的话：缺哪样、凭什么、先补哪条 */
export function answer(api, { maxTalk = 3 } = {}) {
  const result = scan(api)
  if (!result.ok) return { ok: false, message: result.why }

  const missing = result.missing
  if (missing.length === 0) {
    return {
      ok: true,
      missing,
      message: `八格都有人守着（一共 ${result.total} 个模块）。真正缺的不是格子，是我用得对不对。`,
    }
  }
  const head = missing.slice(0, Math.max(1, maxTalk))
  const lines = [`对着能力表查了 ${result.total} 个模块，空着 ${missing.length} 格：`]
  head.forEach((row, i) => {
    lines.push(`${i + 1}. ${row.label}（${row.hint}）——空着的时候会显出：${row.symptom}。先补：${row.fix}`)
  })
  if (missing.length > head.length) {
    lines.push(`剩下的还有：${missing.slice(head.length).map((row) => row.label).join('、')}`)
  }
  return { ok: true, missing, message: lines.join('\n'), head }
}

export function describeTable(api) {
  const result = scan(api)
  if (!result.ok) return { ok: false, message: result.why }
  const lines = result.rows.map((row) => {
    const mark = row.covered ? '有' : '空'
    const who = row.covered ? row.modules.slice(0, 3).join('、') : '——'
    return `${mark}｜${row.label}（${row.hint}）｜${who}`
  })
  return { ok: true, rows: result.rows, message: lines.join('\n') }
}
