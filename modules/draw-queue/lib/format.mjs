const STATUS_LABEL = {
  pending: '待画',
  running: '正在画',
  done: '画好了',
  failed: '失败',
  cancelled: '已取消',
}

export function shortPrompt(text, max = 36) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

export function statusText(snapshot, { detailed = true } = {}) {
  if (!snapshot) return '画图队列还没准备好。'
  const c = snapshot.counts || {}
  const lines = [
    `画图队列${snapshot.paused ? '（已暂停）' : ''}：待画 ${c.pending || 0}，正在画 ${c.running || 0}，画好了 ${c.done || 0}${snapshot.undelivered ? `（待发回 ${snapshot.undelivered}）` : ''}，失败 ${c.failed || 0}，已取消 ${c.cancelled || 0}。`,
  ]
  if (snapshot.next) lines.push(`下一张：${snapshot.next}`)
  if (detailed && snapshot.tasks?.length) {
    lines.push('')
    for (const task of snapshot.tasks.slice(0, 12)) {
      lines.push(`${task.id}｜${STATUS_LABEL[task.status] || task.status}｜${shortPrompt(task.prompt)}${task.error ? `｜${task.error}` : ''}`)
    }
    if (snapshot.tasks.length > 12) lines.push(`……还有 ${snapshot.tasks.length - 12} 条，用面板或接口看全部。`)
  }
  if (!snapshot.tasks?.length) lines.push('队列是空的。')
  return lines.join('\n')
}

export function taskLine(task) {
  if (!task) return ''
  return `${task.id}（${STATUS_LABEL[task.status] || task.status}）${shortPrompt(task.prompt)}`
}
