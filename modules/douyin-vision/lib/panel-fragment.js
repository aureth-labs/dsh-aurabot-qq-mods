    // [douyin-vision] panel start
// 抖音「画面」：刷视频 / 分享视频各截几张、隔几秒截一张（都自由填），以及「让她看一个视频」。
// 抖音模块的 panel.js 走的是模块列表页，这里放在内容平台 → 抖音这一页，主人调起来顺手。
// 删改时连 marker 一起改，douyin-vision 模块靠它判断在不在。
// [douyin-vision] 组件请勿改名：DouyinVision
function DouyinVision({ draft, setDraft, toast }) {
  const [probe, setProbe] = React.useState(null)
  const [busy, setBusy] = React.useState('')
  const [info, setInfo] = React.useState(null)
  React.useEffect(() => {
    let alive = true
    get('/ext/douyin-vision/douyin-vision/state')
      .then((r) => { if (alive) setInfo(r || null) })
      .catch(() => {})
    return () => { alive = false }
  }, [])
  const copyPath = (p) => {
    if (!p) return
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(p).then(() => toast('路径复制好了', 'ok'), () => toast('复制没成，手动选一下吧', 'err'))
    } else toast('这个浏览器不让复制，手动选一下吧', 'err')
  }
  const openPath = async (which) => {
    const r = await post('/ext/douyin-vision/douyin-vision/reveal', { which })
    toast((r && r.message) || ((r && r.ok) ? '打开了' : '没打开'), (r && r.ok) ? 'ok' : 'err')
  }
  const pathRow = (label, hint, p, which, ok) => h(Row, { label, hint },
    h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
      h('span', { className: 'ab-small', style: { color: ok === false ? 'var(--ab-err, #e5534b)' : 'inherit' } }, ok === false ? '缺补丁 · ' : (ok ? '在 · ' : '')),
      h('code', { className: 'ab-small', title: p || '', style: { maxWidth: 430, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p || '（还没探测到）'),
      h(Btn, { small: true, disabled: !p, onClick: () => copyPath(p) }, '复制'),
      h(Btn, { small: true, disabled: !p, onClick: () => openPath(which) }, '打开')))
  const read = (k, dflt) => { const v = Number(getPath(draft, 'ext.douyin.' + k)); return Number.isFinite(v) ? v : dflt }
  const write = (k, v) => setDraft(setPath(draft, 'ext.douyin.' + k, v))
  // 张数、秒数都自己填：打字的时候不夹（免得 1 打完想打成 12 被弹回去），失焦时再夹回合法范围
  const numRow = (k, label, hint, dflt, lo, hi, unit) => h(Row, { label, hint },
    h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
      h('input', {
        className: 'ab-input sm', type: 'number', min: lo, max: hi, step: 1,
        style: { width: 88 },
        value: String(read(k, dflt)),
        onChange: (e) => {
          const raw = e.target.value
          if (raw === '') return
          const n = Number(raw)
          if (Number.isFinite(n)) write(k, Math.round(n))
        },
        onBlur: () => {
          const n = Number(getPath(draft, 'ext.douyin.' + k))
          write(k, !Number.isFinite(n) ? dflt : Math.max(lo, Math.min(hi, Math.round(n))))
        },
      }),
      h('span', { className: 'ab-small ab-muted' }, unit)))
  const runProbe = async () => {
    if (busy) return
    setBusy('probe')
    setProbe({ pending: true })
    try {
      const r = await post('/douyin/probe')
      setProbe(r || { ok: false, message: '没回应' })
      toast((r && r.message) || ((r && r.ok) ? '看完了' : '没看成'), r && r.ok ? 'ok' : 'err')
    } catch (e) {
      setProbe({ ok: false, message: String((e && e.message) || e) })
      toast('看视频出错：' + String((e && e.message) || e), 'err')
    }
    setBusy('')
  }
  const last = probe && !probe.pending ? probe : null
  return h(Card, { title: '画面', desc: '她刷视频、看你私信里分享的视频时，截几张画面送给模型看。张数和间隔都按你的填法来；改完点这一页下面的「保存设置」' },
    numRow('shotsBrowse', '刷视频：每个视频截几张', '0 = 不看画面，只读标题和热评；最多 8 张（模型一轮的上限）', 3, 0, 8, '张'),
    numRow('shotGapSec', '刷视频：几秒截一张', '1～60 秒。停留时间不够就少截，不硬凑', 10, 1, 60, '秒'),
    numRow('shotsShare', '分享的视频：截几张', '抖音私信里发来的视频，打开后截几张（私信画面那张另算）；0 = 只看封面', 3, 0, 8, '张'),
    numRow('shotGapShareSec', '分享的视频：几秒截一张', '1～60 秒。拍完会切回私信页再回话', 3, 1, 60, '秒'),
    numRow('shotsTotal', '一轮最多带几张（合计）', '1～8 张。刷多个视频时按视频轮流取，加起来超过就不带了', 8, 1, 8, '张'),
    h(Row, { label: '看她给你分享一个视频', hint: '让她真去推荐里挑一个没看过的、按上面的设置看完，把这个视频用抖音私信分享给你，再在私信里用她自己的口气跟你聊两句' },
      h(Btn, { small: true, onClick: runProbe, disabled: !!busy }, busy === 'probe' ? '她正在看…' : '让她看一个视频')),
    probe && probe.pending ? h('div', { className: 'ab-small ab-muted', style: { marginTop: 6 } }, '她正在刷推荐、看视频、组织语言，几十秒吧…') : null,
    last ? h('div', { style: { marginTop: 8 } },
      h('div', { className: 'ab-small' },
        last.ok
          ? ('看了《' + (last.title || last.awemeId || '一个视频') + '》，' + (last.frames || 0) + ' 张画面' + (last.shared ? '，已经分享到抖音私信' : '') + (last.sent ? '，也在私信里跟你说了' : ''))
          : ('没看成：' + (last.message || '原因不明'))),
      last.text ? h('div', { className: 'ab-small', style: { marginTop: 6, padding: '8px 10px', borderRadius: 8, background: 'var(--ab-fill, rgba(127,127,127,.08))', whiteSpace: 'pre-wrap' } }, last.text) : null,
      h('div', { className: 'ab-flex', style: { gap: 8, flexWrap: 'wrap', marginTop: 8 } },
        ...((last.images || []).map((src, i) => h('img', {
          key: i, src, alt: '画面截图', style: { maxWidth: 200, maxHeight: 200, borderRadius: 8, border: '1px solid var(--ab-line)' },
        }))))) : null,
    h('div', { className: 'ab-small ab-muted', style: { marginTop: 14 } }, '补丁落在哪（插件升级会换掉这两个文件，douyin-vision 模块会把补丁补回去）'),
    pathRow('后台带图', 'Aurabot 插件的 hub.js：后台轮次收不收得到截图就看这里', info && info.file, 'hub', info ? Boolean(info.ok) : null),
    pathRow('面板这块', '面板前端 client.js：这张卡片本身就写在它里面', info && info.panel && info.panel.file, 'panel', info && info.panel ? Boolean(info.panel.ok) : null))
}
// [douyin-vision] panel end
