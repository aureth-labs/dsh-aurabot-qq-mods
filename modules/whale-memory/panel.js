// 澜的独立记忆模型 · 简易面板
// 全局：React / h / ui / call
const { useState } = React

return function Panel({ settings, save, toast }) {
  const [health, setHealth] = useState(null)
  const [stats, setStats] = useState(null)
  const [busy, setBusy] = useState('')

  const refresh = async () => {
    setBusy('refresh')
    try {
      const [h, s] = await Promise.all([call('/health'), call('/stats')])
      setHealth(h)
      setStats(s)
    } catch (e) {
      toast('读取失败：' + e.message)
    }
    setBusy('')
  }

  const flush = async () => {
    setBusy('flush')
    try {
      const r = await call('/flush', {})
      toast(r.ok ? '已整理当前缓冲' : (r.message || '整理失败'))
      refresh()
    } catch (e) { toast('整理失败：' + e.message) }
    setBusy('')
  }

  if (!stats && busy !== 'refresh') refresh()

  return h(ui.Card, { title: '澜的独立记忆模型 · 适配层' },
    h('p', { className: 'ab-note' }, '默认 feel 只补感受和没聊完的事；shadow 只镜像；primary 才每轮注入召回。切换前先关掉 history-vault 的备忘注入。'),
    h('div', { className: 'ab-note', style: { margin: '8px 0' } },
      health?.ok
        ? `服务在线 · 记忆 ${stats?.memories ?? '?'} 条 · 消息流水 ${stats?.message_log ?? '?'} 条 · 待整理 ${Object.keys(stats?.pending || {}).length} 人`
        : '服务未连上（先启动独立记忆模型的 tools/whale_memory_service.py）'),
    h(ui.Btn, { onClick: refresh, style: { marginRight: 8 } }, busy === 'refresh' ? '读取中……' : '刷新状态'),
    h(ui.Btn, { onClick: flush, style: { marginRight: 8 } }, busy === 'flush' ? '整理中……' : '立即整理缓冲'),
    h('p', { className: 'ab-note', style: { marginTop: 10 } },
      '当前模式：' + (settings.mode || 'shadow') + ' · 写入：' + (settings.write ? '开' : '关') + ' · 注入：' + (settings.inject ? '开' : '关')),
  )
}
