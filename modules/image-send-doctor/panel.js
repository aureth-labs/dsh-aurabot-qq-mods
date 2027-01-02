// 生图发送医生面板：上面是结论，下面是日志和发送动作。
// 契约：源码在受限作用域里执行（注入 React / h / ui / call / toast），最后 return 一个组件。
return function ImageSendDoctorPanel(props) {
  const toast = props.toast
  const [report, setReport] = React.useState(null)
  const [dirs, setDirs] = React.useState(null)
  const [busy, setBusy] = React.useState('')

  const load = (minutes) => {
    setBusy(minutes ? 'wide' : 'load')
    const q = minutes ? '?minutes=' + encodeURIComponent(minutes) : ''
    call('/report' + q)
      .then((r) => {
        if (r && r.ok) {
          setReport(r.report || null)
          setDirs(r.dirs || null)
        } else if (toast) {
          toast((r && r.message) || '读取报告失败', 'err')
        }
      })
      .catch((e) => {
        if (toast) toast(e.message || '读取报告失败', 'err')
      })
      .then(() => setBusy(''))
  }

  React.useEffect(() => {
    load()
  }, [])

  const clear = async () => {
    setBusy('clear')
    try {
      const r = await call('/clear')
      if (r && r.ok) {
        if (toast) toast('动作记录清掉了', 'ok')
        load()
      } else if (toast) {
        toast((r && r.message) || '清空失败', 'err')
      }
    } catch (e) {
      if (toast) toast(e.message || '清空失败', 'err')
    }
    setBusy('')
  }

  const clock = (t) => {
    const d = new Date(Number(t) || Date.now())
    const pad = (n) => String(n).padStart(2, '0')
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
  }

  const verdict = (report && report.verdict) || null
  const events = (report && report.events) || []
  const attempts = (report && report.attempts) || []
  const stats = (report && report.stats) || null

  const head = h(ui.Card, { title: '生图发送医生', desc: '查她画的图卡在哪一步：生成、存盘、发送、网关。只读日志和网关状态，不发消息、不重画。' },
    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
      h(ui.Btn, { small: true, kind: 'primary', onClick: () => load(), disabled: busy === 'load' }, busy === 'load' ? '读取中…' : '刷新'),
      h(ui.Btn, { small: true, onClick: () => load(180), disabled: busy === 'wide' }, busy === 'wide' ? '读取中…' : '看最近 3 小时'),
      h(ui.Btn, { small: true, onClick: clear, disabled: busy === 'clear' }, '清空发送动作记录')),
    report
      ? h('div', { className: 'ab-small ab-muted', style: { lineHeight: 1.9, marginTop: 6 } },
          h('div', null, '时间：' + clock(report.at) + '　回看：' + report.minutes + ' 分钟　网关：' + report.gateway + '（' + (report.gatewayLabel || report.gateway) + '）'),
          stats ? h('div', null, '窗口内：生成 ' + stats.generated + ' 次，存盘 ' + stats.saved + ' 次，发送动作 ' + stats.attempts + ' 次，异常日志 ' + stats.failures + ' 条') : null,
          dirs ? h('div', null, '日志目录：' + dirs.logsDir + (dirs.days && dirs.days.length ? '（有 ' + dirs.days.join('、') + '）' : '')) : null)
      : h('div', { className: 'ab-small ab-muted', style: { marginTop: 6 } }, '还没读到报告。'))

  const verdictCard = verdict
    ? h(ui.Card, { title: '结论：' + verdict.title, desc: verdict.advice || '' },
        verdict.detail ? h('div', { className: 'ab-small', style: { lineHeight: 1.8 } },
          h('div', null, '依据：' + verdict.detail)) : null)
    : null

  const eventCards = events.length
    ? h(ui.Card, { title: '相关日志（' + events.length + ' 条，最近在下）', desc: '从 aurabot-YYYY-MM-DD.log 里挑出来的生图/发送/网关事件。' },
        h('div', { className: 'ab-small', style: { lineHeight: 1.85 } },
          events.slice().reverse().slice(0, 40).map((e, i) =>
            h('div', { key: 'e' + i, style: { marginTop: 4 } },
              h('strong', null, (e.time || clock(e.t)) + ' [' + (e.label || e.category) + '] '),
              h('span', { className: 'ab-muted' }, String(e.text || '').slice(0, 240))))))
    : null

  const attemptCards = attempts.length
    ? h(ui.Card, { title: '发送动作（' + attempts.length + ' 次，最近在下）', desc: '来自最终发给 QQ 的图片消息段；只记来源和大小，不存图片内容。' },
        h('div', { className: 'ab-small', style: { lineHeight: 1.85 } },
          attempts.slice().reverse().slice(0, 20).map((a, i) =>
            h('div', { key: 'a' + i, style: { marginTop: 4 } },
              h('strong', null, (a.time || clock(a.t)) + ' '),
              h('span', null, (a.chatId || '未知会话') + ' · ' + (a.count || 0) + ' 张 · ' + ((a.images || []).join('、') || '?'))),
              a.note ? h('span', { className: 'ab-muted' }, '「' + String(a.note).slice(0, 80) + '」') : null)))
    : null

  return h('div', {},
    head,
    verdictCard,
    eventCards,
    attemptCards,
    !events.length && !attempts.length
      ? h('div', { style: { marginTop: 12 } },
          h(ui.Card, { title: '没有相关记录', desc: report ? '这段时间没找到生图/发送日志，也没看到图片发送动作。可以点「看最近 3 小时」放宽。' : '先点刷新读一次报告。' }))
      : null,
    report && report.tips ? h('div', { className: 'ab-small ab-muted', style: { marginTop: 8 } }, report.tips) : null)
}
