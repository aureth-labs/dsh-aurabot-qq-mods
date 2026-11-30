// 「撤回」模块面板。
// 和其它模块一致：改设置只写草稿，按「保存设置」才落盘。
const { useState, useEffect } = React

return function RecallerPanel({ settings, draftSettings, setSettings, save, toast }) {
  const d = draftSettings || settings || {}
  const v = (k, def) => (d[k] === undefined ? def : d[k])
  const set = (k, val) => setSettings({ [k]: val })

  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState(null)

  const row = (label, hint, control) => h(ui.Row, { label, hint }, control)
  const num = (key, opts = {}) => h('input', {
    className: 'ab-input', type: 'number',
    min: opts.min, max: opts.max, step: 1,
    style: { width: 100 },
    value: v(key, opts.default || 0),
    onChange: (e) => set(key, e.target.value === '' ? '' : Number(e.target.value)),
  })

  // 测试：能不能拉到历史、能不能认出机器人自己发的
  const doTest = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const r = await call('/probe')
      setTestResult(r || { ok: false, message: '没拿到结果' })
    } catch (e) {
      setTestResult({ ok: false, message: e.message || '测试失败' })
    } finally { setTesting(false) }
  }

  return h('div', null,
    h(ui.Card, {
      title: '撤回',
      right: h(ui.Switch, { on: v('enabled', true) !== false, onChange: (val) => set('enabled', val) }),
      desc: '群里发「撤」或「撤回」，就把机器人刚发的消息撤掉。全局生效——不管是哪个模块发的都能撤。',
    },
      row('谁能撤回', '默认只认主人。群友想自己撤就改成「谁都能」或指定几个群',
        h(ui.Select, {
          value: v('whoCanRecall', 'owner'),
          onChange: (val) => set('whoCanRecall', val),
          width: 240,
          options: [
            { value: 'owner', label: '只有主人' },
            { value: 'all', label: '谁都能撤' },
            { value: 'groups', label: '指定的群谁都能撤' },
          ],
        })),
      v('whoCanRecall') === 'groups'
        ? row('允许的群号', '这些群里谁都能发「撤」', h('textarea', {
            className: 'ab-textarea', rows: 3, style: { flex: '2 1 260px' },
            placeholder: '一行一个群号',
            value: String(v('groups', '') || ''),
            onChange: (e) => set('groups', e.target.value),
          }))
        : null,
      row('一次最多撤几条', '指令里写「撤5」也不会超过这个数', num('maxCount', { min: 1, max: 10, default: 3 })),
      row('拉多少条历史去找', '越大越能撤到更早的，但也越慢。默认 20 够用', num('historyCount', { min: 5, max: 50, default: 20 })),
    ),

    h(ui.Card, {
      title: '怎么用',
      desc: '在群里直接发，不用加斜杠。',
      right: h(ui.Btn, { small: true, disabled: testing, onClick: doTest }, testing ? '检测中…' : '检测环境'),
    },
      h('div', { className: 'ab-small', style: { lineHeight: 1.9 } },
        h('div', null, '撤             撤回机器人最近发的 1 条'),
        h('div', null, '撤回           同上'),
        h('div', null, '撤3            往前撤最近 3 条'),
        h('div', null, '撤回 2         同上（带空格也行）'),
        h('div', null, '引用一条消息 + 撤   撤你引用的那一条（最精确）'),
      ),
      testResult ? h('div', {
        className: testResult.ok ? 'ab-note' : 'ab-note err',
        style: { marginTop: 8, wordBreak: 'break-all' },
      }, (testResult.ok ? '✔ ' : '✘ ') + String(testResult.message || '')) : null,
      h('div', { className: 'ab-small ab-muted', style: { marginTop: 8, lineHeight: 1.8 } },
        h('div', null, '· 只能撤**机器人自己发的**消息（QQ 不允许撤别人的）'),
        h('div', null, '· 只能撤 **2 分钟内**的（QQ 的硬限制，改不了）'),
        h('div', null, '· 撤不到时不吭声，不刷屏'),
        h('div', null, '· 引用一条消息再说「撤」，就撤那一条（不管是不是机器人发的，试试才知道）'),
      ),
    ),
  )
}
