// 「女友盲盒」面板。
//
// 故意的：**不显示服务地址 / API Key / 模型**。
// 接口直接读「生图」页（imageGen）那套，本模块不存地址 / Key / 模型。
// 这里只放盲盒自己的东西：开关、群白名单、播报开关、冷却。
const { useState, useEffect } = React

return function GirlBoxPanel({ settings, draftSettings, setSettings, save, toast }) {
  const d = draftSettings || settings || {}
  const v = (k, def) => (d[k] === undefined ? def : d[k])
  const set = (k, val) => setSettings({ [k]: val })

  const [probe, setProbe] = useState(null)
  const [testing, setTesting] = useState(false)
  const doProbe = async () => {
    setTesting(true)
    setProbe(null)
    try {
      const r = await call('/probe')
      setProbe(r || { ok: false, message: '没拿到结果' })
    } catch (e) {
      setProbe({ ok: false, message: e.message || '检测失败' })
    } finally { setTesting(false) }
  }
  useEffect(() => { doProbe() }, [])

  // 图库
  const [gal, setGal] = useState(null)
  const loadGal = async () => {
    try {
      const r = await call('/gallery')
      setGal(r && r.ok ? r : { ok: false, images: [], total: 0 })
    } catch (e) { setGal({ ok: false, images: [], total: 0 }) }
  }
  useEffect(() => { loadGal() }, [])

  // 画风库信息
  const [styles, setStyles] = useState(null)
  useEffect(() => {
    (async () => {
      try { const r = await call('/styles'); if (r && r.ok) setStyles(r) } catch (e) {}
    })()
  }, [])

  const row = (label, hint, control) => h(ui.Row, { label, hint }, control)
  const num = (key, opts = {}) => h('input', {
    className: 'ab-input', type: 'number',
    min: opts.min, max: opts.max, step: 1,
    style: { width: 100 },
    value: v(key, opts.default || 0),
    onChange: (e) => set(key, e.target.value === '' ? '' : Number(e.target.value)),
  })

  return h('div', null,
    h(ui.Card, {
      title: '女友盲盒',
      right: h(ui.Switch, { on: v('enabled', true) !== false, onChange: (val) => set('enabled', val) }),
    },
      row('总开关', '关掉后没反应', h(ui.Switch, { on: v('enabled', true) !== false, onChange: (val) => set('enabled', val) })),
      row('开画时说一句', '先说画风再出图', h(ui.Switch, { on: v('noticeEnabled', true) !== false, onChange: (val) => set('noticeEnabled', val) })),
      row('固定二次元人物', '人物固定二次元；画法仍随机。关掉则全随机',
        h(ui.Switch, { on: v('animeBase') === true, onChange: (val) => set('animeBase', val) })),
      row('抽画师画风', styles ? `从 ${styles.artists} 个画师画风里抽` : '从画师画风库抽',
        h(ui.Switch, { on: v('useArtistStyle', true) !== false, onChange: (val) => set('useArtistStyle', val) })),
      row('抽基础画法', styles ? `从 ${styles.builtin} 种基础画法里抽` : '从基础画法库抽',
        h(ui.Switch, { on: v('useBaseStyle', true) !== false, onChange: (val) => set('useBaseStyle', val) })),
      (v('useArtistStyle', true) === false && v('useBaseStyle', true) === false)
        ? h('div', { className: 'ab-note warn', style: { margin: '4px 0 8px' } },
            '两个都关着没法抽画风，会自动当成两个都开（按 6:4 混合）。')
        : null,
      row('同一人两次间隔', '防刷屏；0 = 不限', h('div', { className: 'ab-flex', style: { gap: 6, alignItems: 'center' } },
        num('cooldownSec', { min: 0, max: 600, default: 10 }), h('span', { className: 'ab-muted' }, '秒'))),
      row('允许的群号', '一行一个；留空 = 全部已允许的群',
        h('textarea', {
          className: 'ab-textarea', rows: 4, style: { flex: '2 1 260px' },
          placeholder: '一行一个群号，留空 = 全部',
          value: String(v('groups', '') || ''),
          onChange: (e) => set('groups', e.target.value),
        })),
      row('允许私聊的 QQ', '留空 = 所有人（会被陌生人刷额度）；填了只认这些人和主人',
        h('textarea', {
          className: 'ab-textarea', rows: 3, style: { flex: '2 1 260px' },
          placeholder: '一行一个 QQ 号，留空 = 所有人',
          value: String(v('privateUsers', '') || ''),
          onChange: (e) => set('privateUsers', e.target.value),
        })),
      row('允许私聊使用', '关掉后私聊谁都不能用（含主人）；具体看上面的白名单',
        h(ui.Switch, { on: v('private', true) !== false, onChange: (val) => set('private', val) })),
    ),

    h(ui.Card, {
      title: '接口配置（共用「生图」页）',
      desc: '直接用「平台 → 生图」里的地址 / Key / 模型，改那边这里跟着变',
      right: h(ui.Btn, { small: true, disabled: testing, onClick: doProbe }, testing ? '检测中…' : '检测'),
    },
      probe
        ? h('div', {
            className: probe.ok ? 'ab-note' : 'ab-note err',
            style: { whiteSpace: 'pre-wrap', marginBottom: 8, wordBreak: 'break-all' },
          }, (probe.ok ? '✔ ' : '✘ ') + String(probe.message || ''))
        : h('div', { className: 'ab-small ab-muted' }, '正在检测…'),
      h('div', { className: 'ab-small ab-muted', style: { lineHeight: 1.8 } },
        h('div', null, '· 不依赖「画图」模块，盲盒可以单独用'),
        h('div', null, '· 「生图」页没填地址 / 模型 → 用不了'),
        h('div', null, '· 只出静态图，不出 GIF'),
      ),
    ),

    h(ui.Card, { title: '怎么用' },
      h('div', { className: 'ab-small', style: { lineHeight: 1.9 } },
        h('div', null, '女友盲盒  随机画风 + 随机人物，出一张全身图'),
      ),
      styles
        ? h('div', { className: 'ab-small ab-muted', style: { marginTop: 8, lineHeight: 1.8 } },
            h('div', null, `${styles.artists} 个画师画风 + ${styles.builtin} 种基础画法`),
            h('div', null, '约 6 成抽画师画风，4 成抽基础画法'),
            h('div', { style: { marginTop: 4 } },
              '分类：' + (styles.categories || []).slice(0, 6).map((c) => `${c.name}(${c.count})`).join('、')),
          )
        : null,
      h('div', { className: 'ab-small ab-muted', style: { marginTop: 8 } },
        '再叠加发色 / 瞳色 / 服装 / 场景 / 动作，基本不重样。'),
      h('div', { className: 'ab-small ab-muted', style: { marginTop: 4 } },
        '开画前会说画风；失败会带上真实原因。'),
    ),

    // ---- 存图 ----
    h(ui.Card, {
      title: '存图' + (gal ? '（共 ' + gal.total + ' 张）' : ''),
      desc: '存在本机不会自动删；默认在「生图」存图目录下建 girlbox 文件夹',
      right: h('div', null,
        h(ui.Btn, { small: true, onClick: loadGal }, '刷新'),
        h(ui.Btn, { small: true, onClick: async () => { try { const r = await call('/open-folder'); toast((r && r.message) || '打开了') } catch (e) { toast('打不开文件夹') } } }, '打开文件夹'),
      ),
    },
      row('存图目录', '留空 = 「生图」存图目录下的 girlbox；填绝对路径单独放', h('input', {
        className: 'ab-input', style: { flex: '2 1 300px' },
        placeholder: '留空，或例如 E:\\Aurabot\\imagegen-girlbox',
        value: String(v('dir', '') || ''),
        onChange: (e) => set('dir', e.target.value),
      })),
      gal && gal.dir ? h('div', { className: 'ab-small ab-muted', style: { margin: '4px 0 8px' } }, '当前：' + gal.dir) : null,
      row('面板显示最近', '最多 50 张；只影响显示', h('input', {
        className: 'ab-input', type: 'number', min: 1, max: 50, style: { width: 90 },
        value: v('galleryShown', 20),
        onChange: (e) => set('galleryShown', Math.min(50, Math.max(1, Number(e.target.value) || 20))),
      })),
      gal && Array.isArray(gal.images) && gal.images.length
        ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8, marginTop: 8 } },
            gal.images.map((f) => h('div', { key: f, style: { textAlign: 'center' } },
              h('img', {
                src: (gal.imageBase || '') + '?file=' + encodeURIComponent(f),
                alt: f, loading: 'lazy',
                style: { width: '100%', height: 110, objectFit: 'cover', borderRadius: 6, background: '#222' },
              }),
              h('div', { className: 'ab-small ab-muted', style: { fontSize: 10, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, f)
            )))
        : h(ui.Empty, { icon: '🎁', text: '还没有画过。在群里发一句「女友盲盒」试试。' }),
    ),
  )
}
