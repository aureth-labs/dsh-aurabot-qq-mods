// 记账本面板：本月汇总、最近流水、加一条。改完切一下标签页就生效。
const { useState, useEffect, useCallback } = React

const qs = (obj) => Object.entries(obj)
  .filter(([, v]) => String(v ?? '').trim() !== '')
  .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v).trim())}`)
  .join('&')

const money = (n) => {
  const v = Math.round(Number(n || 0) * 100) / 100
  return Number.isInteger(v) ? String(v) : v.toFixed(2)
}

return function Panel({ toast }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ amount: '', item: '', category: '', date: '', note: '' })
  const [balance, setBalance] = useState('')

  const load = useCallback(async () => {
    try {
      const r = await call('/state')
      if (r && r.ok) {
        setData(r)
        setError('')
      } else {
        setError((r && r.message) || '读不到流水')
      }
    } catch (e) {
      setError(e.message || String(e))
    }
  }, [])

  useEffect(() => { load() }, [load])

  const act = async (path, done) => {
    setBusy(true)
    try {
      const r = await call(path)
      toast?.((r && r.message) || (r && r.ok ? '好了' : '没成'))
      if (r && r.ok) {
        if (done) done()
        await load()
      }
    } catch (e) {
      toast?.(e.message || String(e))
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    if (!form.amount.trim() || !form.item.trim()) {
      toast?.('金额和项目都要填')
      return
    }
    await act('/add?' + qs(form), () => setForm({ amount: '', item: '', category: '', date: '', note: '' }))
  }

  const summary = (data && data.summary) || { count: 0, expense: 0, income: 0, categories: [] }
  const recent = (data && data.recent) || []
  const field = { className: 'ab-input', style: { minWidth: 0 } }

  const row = (item) => h('div', {
    key: item.id,
    className: 'ab-small',
    style: { padding: '4px 0', borderBottom: '1px solid var(--ab-line, #e5e7eb)', display: 'flex', gap: 8, flexWrap: 'wrap' },
  },
    h('span', { className: 'ab-muted' }, item.date),
    h('span', { style: { flex: 1, textAlign: 'left' } }, item.item),
    h('span', null, `${item.type === '收入' ? '+' : '-'}${money(item.amount)}`),
    item.category ? h('span', { className: 'ab-muted' }, item.category) : null,
    item.note ? h('span', { className: 'ab-muted', style: { wordBreak: 'break-all' } }, item.note) : null
  )

  return h('div', null,
    h(ui.Card, { title: '记账本' },
      error ? h('div', { className: 'ab-note' }, '读取失败：' + error) : null,
      h('div', { className: 'ab-muted ab-small', style: { marginBottom: 8 } },
        `${(data && data.month) || ''}：${summary.count} 笔，支出 ${money(summary.expense)}，收入 ${money(summary.income)}` +
        (data && data.balance != null ? `，余额 ${money(data.balance)}` : '')),
      recent.length ? recent.map(row) : h(ui.Empty, null, '还没有流水。'),
      h('div', { style: { display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' } },
        h('input', { ...field, placeholder: '金额', value: form.amount, style: { ...field.style, width: 80 },
          onChange: (e) => setForm({ ...form, amount: e.target.value }) }),
        h('input', { ...field, placeholder: '买了什么', value: form.item, style: { ...field.style, flex: 1 },
          onChange: (e) => setForm({ ...form, item: e.target.value }) }),
        h('input', { ...field, placeholder: '类别（可空）', value: form.category, style: { ...field.style, width: 110 },
          onChange: (e) => setForm({ ...form, category: e.target.value }) }),
        h('input', { ...field, placeholder: '日期（可空）', value: form.date, style: { ...field.style, width: 110 },
          onChange: (e) => setForm({ ...form, date: e.target.value }) }),
        h('input', { ...field, placeholder: '备注（可空）', value: form.note, style: { ...field.style, width: 140 },
          onChange: (e) => setForm({ ...form, note: e.target.value }) }),
        h(ui.Btn, { disabled: busy, onClick: add }, '记一笔')
      ),
      h('div', { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
        h('input', { ...field, placeholder: '余额', value: balance, style: { ...field.style, width: 110 },
          onChange: (e) => setBalance(e.target.value) }),
        h(ui.Btn, { disabled: busy, onClick: () => act('/balance?' + qs({ value: balance }), () => setBalance('')) }, '对余额'),
        h(ui.Btn, { disabled: busy, onClick: () => act('/remove') }, '删最后一条'),
        h(ui.Btn, { onClick: load }, '刷新')
      )
    ),
    h(ui.Card, { title: '按类别' },
      summary.categories && summary.categories.length
        ? summary.categories.map((c) => h('div', { key: c.category, className: 'ab-small', style: { display: 'flex', gap: 8 } },
            h('span', { style: { flex: 1 } }, c.category),
            h('span', null, money(c.total)),
            h('span', { className: 'ab-muted' }, `${c.count} 笔`)))
        : h(ui.Empty, null, '本月还没有支出。')
    )
  )
}
