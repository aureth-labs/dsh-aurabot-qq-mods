// 冲突自检的纯逻辑：规则表、比对、分级。
//
// 全部是纯函数，不碰 api、不读写文件，方便单测。
//
// 起因（主人的原话）：
//   「让她检查所有模块是否有冲突，但她无法自行检查，
//    而且起床时间出现了 6 点和 7 点不一致的情况。」
//
// 这类冲突的共同点：**同一个语义有多个来源，彼此不知道对方存在。**
//   起床时间：speakUp.awakeFrom / real-life.wakeAt / purpose / autotelic / idle-state
//   主动发消息：speakUp / purpose / proactive-fill / livin / rss-reader / bili-dynamic
//   记忆写入：memory / memory-grade / history-vault
//
// 所以自检的核心不是「读配置」，而是「按语义分组，组内比对」。

/** 严重程度：error 一定有问题，warn 可能有问题，info 只是提示。 */
export const LEVELS = ['error', 'warn', 'info']

/**
 * 时间类配置的语义组。
 *
 * 每个组里的字段描述同一件事，值不一致就是冲突。
 * path 是「配置里的位置」，用点号表示层级。
 */
export const TIME_GROUPS = [
  {
    id: 'wake',
    label: '起床时间',
    fields: [
      { path: 'ext.real-life.wakeAt', label: '生理模块的起床时间', kind: 'clock' },
      { path: 'speakUp.awakeFrom', label: '主动搭话的醒着起点（小时）', kind: 'hour' },
      { path: 'ext.purpose.awakeFrom', label: '目的引擎的醒着起点', kind: 'hour' },
      { path: 'ext.autotelic.awakeFrom', label: '自驱引擎的醒着起点', kind: 'hour' },
      { path: 'ext.idle-state.awakeFrom', label: '待机说明的醒着起点', kind: 'hour' },
    ],
  },
  {
    id: 'sleep',
    label: '睡觉时间',
    fields: [
      { path: 'ext.real-life.sleepAt', label: '生理模块的睡觉时间', kind: 'clock' },
      { path: 'speakUp.awakeTo', label: '主动搭话的醒着终点（小时）', kind: 'hour' },
      { path: 'ext.purpose.awakeTo', label: '目的引擎的醒着终点', kind: 'hour' },
      { path: 'ext.autotelic.awakeTo', label: '自驱引擎的醒着终点', kind: 'hour' },
      { path: 'ext.idle-state.awakeTo', label: '待机说明的醒着终点', kind: 'hour' },
    ],
  },
]

/**
 * 主动发消息的模块。多个同时开会互相抢额度、抢时机。
 */
export const PROACTIVE_MODULES = [
  { path: 'speakUp.enabled', label: '主动搭话', quota: 'speakUp.maxPerDay' },
  { path: 'ext.purpose.enabled', label: '目的引擎', quota: 'ext.purpose.maxPerDay' },
  { path: 'ext.proactive-fill.enabled', label: '主动补一句', quota: 'ext.proactive-fill.daily' },
  { path: 'ext.livin.enabled', label: '过日子', quota: 'ext.livin.dailyMax' },
  { path: 'ext.rss-reader.enabled', label: '订阅推送', quota: 'ext.rss-reader.shareLimit' },
  { path: 'ext.bili-dynamic.enabled', label: 'B站动态', quota: 'ext.bili-dynamic.maxPerDay' },
  { path: 'ext.autonomy.enabled', label: '自主生活', quota: 'ext.autonomy.dailyMax' },
]

/** 写记忆的模块。多个同时开会重复记。 */
export const MEMORY_WRITERS = [
  { path: 'memory.enabled', label: '插件记忆（主库）' },
  { path: 'ext.memory-grade.enabled', label: '记忆总库' },
  { path: 'ext.history-vault.enabled', label: '跨会话记忆' },
  { path: 'ext.cross-chat-memory.enabled', label: '跨聊天近况' },
]

/** 按点路径读配置值。 */
export function getPath(obj, path) {
  const parts = String(path || '').split('.')
  let cur = obj
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[p]
  }
  return cur
}

/** 值是否「没设」（undefined / null / 空串 / -1 这种哨兵）。 */
export function isUnset(v) {
  if (v === undefined || v === null) return true
  if (typeof v === 'string' && !v.trim()) return true
  if (typeof v === 'number' && v < 0) return true
  return false
}

/**
 * 把时间值归一成 0–23 的小时数。
 *   'HH:MM' / 'HH' / 数字 / '06:00'
 * 解析不了返回 null。
 *
 * 特殊处理：23:59 和 24:00 都表示「到当天结束」，归一到 0（次日零点）。
 * 不这么处理的话，`real-life.sleepAt = "23:59"` 和 `speakUp.awakeTo = 24`
 * 会被判成冲突 —— 实际是同一个意思（真实踩过的误报）。
 */
export function toHour(v) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const n = Math.round(v)
    if (n < 0 || n > 24) return null
    return n % 24
  }
  const s = String(v ?? '').trim()
  const m = /^(\d{1,2})(?::(\d{1,2}))?$/.exec(s)
  if (!m) return null
  const h = Number(m[1])
  const min = m[2] !== undefined ? Number(m[2]) : 0
  if (h < 0 || h > 24 || min < 0 || min > 59) return null
  // 24:00 和 23:59 都算「到当天结束」→ 归到 0
  // 只认 23:59 这一个精确值，不扩大到 23:55~23:59（23:58 仍然是 23 点）
  if (h === 24 || (h === 23 && min === 59)) return 0
  return h % 24
}

/** 两个时间值是否「实质相同」。24 和 0 视为相同。 */
export function sameTime(a, b) {
  const ha = toHour(a)
  const hb = toHour(b)
  if (ha === null || hb === null) return false
  return ha === hb
}

/**
 * 检查一个时间组。返回冲突项。
 *
 * 规则：
 *   · 只有「设了值」的字段才参与比对（-1 / 空 表示跟随别人，不算冲突）
 *   · 设了值的字段之间，小时数不一致就是 error
 */
export function checkTimeGroup(group, config) {
  const set = []
  const unset = []
  for (const f of group.fields) {
    const v = getPath(config, f.path)
    if (isUnset(v)) { unset.push({ ...f, value: v }); continue }
    const hour = toHour(v)
    if (hour === null) {
      set.push({ ...f, value: v, hour: null, bad: true })
      continue
    }
    set.push({ ...f, value: v, hour })
  }

  const out = []
  // 解析不了的值
  for (const f of set.filter((x) => x.bad)) {
    out.push({
      level: 'warn',
      code: `${group.id}-unparsable`,
      title: `${group.label}：${f.label} 的值看不懂`,
      detail: `「${f.path}」的值是 ${JSON.stringify(f.value)}，解析不出小时数。`,
      fields: [f.path],
    })
  }

  // 值不一致
  const good = set.filter((x) => !x.bad)
  const hours = [...new Set(good.map((x) => x.hour))]
  if (hours.length > 1) {
    out.push({
      level: 'error',
      code: `${group.id}-mismatch`,
      title: `${group.label}不一致：出现了 ${hours.length} 个不同的值`,
      detail: good.map((x) => `「${x.label}」= ${JSON.stringify(x.value)}（${x.path}）`).join('\n'),
      fields: good.map((x) => x.path),
      hours,
    })
  }

  return out
}

/**
 * 检查主动发消息的模块是否互相抢。
 *
 * 规则：
 *   · 同时开 2 个以上 → warn（会抢时机、可能双发）
 *   · 同时开 3 个以上 → error（几乎一定会双发）
 *   · 每日配额加起来超过 30 → warn（太吵）
 */
export function checkProactive(config) {
  const out = []
  const on = []
  for (const m of PROACTIVE_MODULES) {
    if (getPath(config, m.path) === true) {
      const q = m.quota ? Number(getPath(config, m.quota)) : 0
      on.push({ ...m, quota: Number.isFinite(q) ? q : 0 })
    }
  }

  if (on.length >= 2) {
    const total = on.reduce((n, x) => n + (x.quota || 0), 0)
    out.push({
      level: on.length >= 3 ? 'error' : 'warn',
      code: 'proactive-overlap',
      title: `有 ${on.length} 个模块会主动发消息`,
      detail: [
        ...on.map((x) => `「${x.label}」开着${x.quota ? `，每天最多 ${x.quota} 条` : ''}`),
        total ? `加起来一天最多 ${total} 条` : '',
        '它们各自算自己的额度，不知道对方发过没有，可能同一时段连着发好几条。',
      ].filter(Boolean).join('\n'),
      fields: on.map((x) => x.path),
    })
  }

  return out
}

/** 检查写记忆的模块是否重复。 */
export function checkMemoryWriters(config) {
  const out = []
  const on = MEMORY_WRITERS.filter((m) => getPath(config, m.path) === true)
  if (on.length >= 3) {
    out.push({
      level: 'warn',
      code: 'memory-overlap',
      title: `有 ${on.length} 个模块在写记忆`,
      detail: [
        ...on.map((x) => `「${x.label}」开着（${x.path}）`),
        '它们各写各的库，同一条对话可能被记好几遍，检索时也会重复。',
      ].join('\n'),
      fields: on.map((x) => x.path),
    })
  }
  return out
}

/**
 * 检查「存储后端」冲突：插件主库是 sqlite，但模块配了 json（或反过来）。
 *
 * 这是 memory-grade 那条警告的根因：它的同步功能只支持 sqlite 后端。
 */
export function checkStorageBackend(config) {
  const out = []
  const gradeStorage = getPath(config, 'ext.memory-grade.storage')
  if (gradeStorage && String(gradeStorage) !== 'sqlite') {
    out.push({
      level: 'info',
      code: 'storage-json',
      title: `记忆总库用的是 ${gradeStorage} 存储`,
      detail: [
        `「ext.memory-grade.storage」= ${JSON.stringify(gradeStorage)}`,
        '它的「从插件记忆库同步」只支持 sqlite 后端，现在每次同步都会跳过并记一条警告。',
        '想让它真正工作：面板「记忆总库」页把存储引擎改成 SQLite；不用它的功能就关掉这个模块。',
      ].join('\n'),
      fields: ['ext.memory-grade.storage'],
    })
  }
  return out
}

/**
 * 跑全套检查。
 *
 * @param {object} config 整份配置
 * @returns {{ ok: boolean, errors: Array, warnings: Array, infos: Array, total: number }}
 */
export function checkAll(config = {}) {
  const all = []
  for (const g of TIME_GROUPS) all.push(...checkTimeGroup(g, config))
  all.push(...checkProactive(config))
  all.push(...checkMemoryWriters(config))
  all.push(...checkStorageBackend(config))

  return {
    ok: all.filter((x) => x.level === 'error').length === 0,
    errors: all.filter((x) => x.level === 'error'),
    warnings: all.filter((x) => x.level === 'warn'),
    infos: all.filter((x) => x.level === 'info'),
    total: all.length,
  }
}

/** 把结果渲染成人话（给她说 / 命令回执）。 */
export function render(result, { max = 8 } = {}) {
  if (!result || !result.total) return '没发现冲突。'
  const lines = []
  const push = (arr, tag) => {
    for (const x of arr.slice(0, max)) {
      lines.push(`【${tag}】${x.title}`)
      for (const l of String(x.detail || '').split('\n')) lines.push(`  ${l}`)
    }
  }
  push(result.errors, '要修')
  push(result.warnings, '留意')
  push(result.infos, '提示')
  const more = result.total - (result.errors.length + result.warnings.length + result.infos.length)
  if (more > 0) lines.push(`（还有 ${more} 项没列出）`)
  return lines.join('\n')
}

/** 一句话摘要。 */
export function summary(result) {
  if (!result) return '没检查'
  if (!result.total) return '没有冲突'
  const parts = []
  if (result.errors.length) parts.push(`${result.errors.length} 个要修`)
  if (result.warnings.length) parts.push(`${result.warnings.length} 个留意`)
  if (result.infos.length) parts.push(`${result.infos.length} 个提示`)
  return parts.join('、')
}
