    // [douyin-vision] panel start
// 抖音「画面」：刷视频 / 分享视频各截几张，以及就地试拍。抖音模块的 panel.js 走的是模块列表页，
// 这里放在内容平台 → 抖音这一页，主人调起来顺手。删改时连 marker 一起改，douyin-vision 模块靠它判断在不在。
// [douyin-vision] 组件请勿改名：DouyinVision
function DouyinVision({ draft, setDraft, toast }) {
  const [shot, setShot] = React.useState(null)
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
  const SHOT_PICKS = [0, 3, 5, 7]
  const pickRow = (k, label, hint, options, dflt) => h(Row, { label, hint },
    h('select', {
      className: 'ab-input sm', style: { width: 132 },
      value: String(read(k, dflt)),
      onChange: (e) => {
        const n = Number(e.target.value)
        if (Number.isFinite(n)) write(k, n)
      },
    }, options.map((o) => h('option', { key: o.value, value: String(o.value) }, o.label))))
  const tryShot = async () => {
    if (busy) return
    setBusy('shot')
    setShot({ pending: true })
    try {
      const want = read('shotsBrowse', 3)
      const r = await post('/douyin/debug/shot', { frames: want > 0 ? want : 1 })
      setShot(r || { ok: false, message: '没回应' })
      toast(r && r.ok ? ('拍好了 ' + r.count + ' 张（' + (r.kb || []).join('/') + ' KB）') : ((r && r.message) || '没拍到'), r && r.ok ? 'ok' : 'err')
    } catch (e) {
      setShot({ ok: false, message: String((e && e.message) || e) })
      toast('试拍出错：' + String((e && e.message) || e), 'err')
    }
    setBusy('')
  }
  return h(Card, { title: '画面', desc: '她刷视频、看到你私信里分享的视频时，截几张画面送给模型看。改完张数点这一页下面的「保存设置」，下一轮生效。' },
    pickRow('shotsBrowse', '刷视频：每个视频截几张', '0 = 不看画面，只读标题和热评；停留短就少截几张，凑不够不硬凑', SHOT_PICKS.map((n) => ({ value: n, label: n === 0 ? '0（不看画面）' : n + ' 张' })), 3),
    pickRow('shotsShare', '分享的视频：截几张', '抖音私信里发来的视频，打开后截几张（私信画面那张另算）', SHOT_PICKS.map((n) => ({ value: n, label: n === 0 ? '0（只看封面）' : n + ' 张' })), 3),
    pickRow('shotsTotal', '一轮最多带几张', '模型一轮最多收 8 张，多个视频轮流各给一张', [3, 5, 7, 8].map((n) => ({ value: n, label: n + ' 张' })), 7),
    h(Row, { label: '试拍', hint: '按上面的张数在「现在」这一页拍几张：不发给模型、不点赞不评论、不记成一轮' },
      h(Btn, { small: true, onClick: tryShot, disabled: !!busy }, busy === 'shot' ? '拍着…' : '试拍一下')),
    shot && shot.pending ? h('div', { className: 'ab-small ab-muted' }, '正在拍…') : null,
    shot && !shot.pending ? h('div', { style: { marginTop: 8 } },
      h('div', { className: 'ab-small' }, shot.ok ? ('拍了 ' + shot.count + ' 张，每张 ' + (shot.kb || []).join(' / ') + ' KB') : ('没拍到：' + (shot.message || '原因不明'))),
      h('div', { className: 'ab-flex', style: { gap: 8, flexWrap: 'wrap', marginTop: 8 } },
        ...((shot.images || []).map((src, i) => h('img', {
          key: i, src, alt: '画面截图', style: { maxWidth: 240, maxHeight: 240, borderRadius: 8, border: '1px solid var(--ab-line)' },
        }))))) : null,
    h('div', { className: 'ab-small ab-muted', style: { marginTop: 14 } }, '补丁落在哪（插件升级会换掉这两个文件，douyin-vision 模块会把补丁补回去）'),
    pathRow('后台带图', 'Aurabot 插件的 hub.js：后台轮次收不收得到截图就看这里', info && info.file, 'hub', info ? Boolean(info.ok) : null),
    pathRow('面板这块', '面板前端 client.js：这张卡片本身就写在它里面', info && info.panel && info.panel.file, 'panel', info && info.panel ? Boolean(info.panel.ok) : null))
}
// [douyin-vision] panel end
