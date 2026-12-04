/**
 * 面板：「系统」分组里的「Gitee 备份同步」。
 * 这里只负责点按钮和显示，所有真正干活的事都在 index.mjs 的接口里。
 */
const { useState, useEffect } = React

const stamp = (dir) => {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(String(dir || ''))
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : String(dir || '')
}
const size = (n) => {
  const v = Number(n) || 0
  if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB'
  if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB'
  return Math.ceil(v / 1024) + ' KB'
}
const MODE_LABEL = { slim: '模块+记忆', full: '全量', config: '仅配置/模块', memory: '仅记忆' }

return function Panel({ settings, save, toast }) {
  const [state, setState] = useState(null)
  const [items, setItems] = useState(null)
  const [snaps, setSnaps] = useState(null)
  const [mode, setMode] = useState('slim')
  const [busy, setBusy] = useState('')
  const [form, setForm] = useState({ owner: '', repo: '', branch: '', token: '' })

  const load = async () => {
    const s = await call('/state')
    if (s.ok) {
      setState(s)
      setForm((f) => ({ ...f, owner: f.owner || s.remote.owner || '', repo: f.repo || s.remote.repo || '', branch: f.branch || s.remote.branch || '' }))
    } else {
      toast(s.message)
    }
  }
  useEffect(() => { load() }, [])

  const list = async () => {
    setBusy('list')
    try {
      const r = await call('/list')
      if (r.ok) setItems(r.items || [])
      else toast(r.message)
    } finally { setBusy('') }
  }

  const loadSnaps = async () => {
    setBusy('snaps')
    try {
      const r = await call('/snapshot/list')
      if (r.ok) setSnaps(r.items || [])
      else toast(r.message)
    } finally { setBusy('') }
  }

  const createSnap = async () => {
    if (!confirm('生成一份瘦身备份，并按内容分块只推 Gitee 上还没有的块？\n\n会跳过 xhs/edge-profile 浏览器缓存；第一次会慢一些，之后只传变化块。')) return
    setBusy('snap-create')
    try {
      const r = await call('/snapshot/create')
      toast(r.ok ? r.message : r.message, r.ok ? 'ok' : 'err')
      if (r.ok) { loadSnaps(); load() }
    } finally { setBusy('') }
  }

  const restoreSnap = async (s) => {
    if (!confirm(`用增量快照「${s.id}」恢复？\n\n当前选择：${MODE_LABEL[mode]}\n重启 DSH 后生效；原文件会留在 backups/pre-restore-*。`)) return
    setBusy('snap-restore' + s.id)
    try {
      const r = await call('/snapshot/restore', { id: s.id, mode })
      toast(r.ok ? r.message : r.message, r.ok ? 'ok' : 'err')
      if (r.ok) load()
    } finally { setBusy('') }
  }

  const run = async (kind, name, dir) => {
    if (kind === 'restore' && !confirm(`用云端「${stamp(dir)}」的备份恢复这台电脑？\n\n恢复模式：${MODE_LABEL[mode]}\n重启 DSH 后生效，原来的文件留在 backups/pre-restore-*。`)) return
    setBusy(kind + (dir || ''))
    try {
      const r = await call(kind === 'restore' ? '/restore' : '/pull', { name: dir, mode })
      toast(r.ok ? r.message : r.message, r.ok ? 'ok' : 'err')
      if (r.ok) load()
    } finally { setBusy('') }
  }

  const push = async () => {
    if (!confirm('把本机最新备份推到 Gitee？（不会重新打包）')) return
    setBusy('push')
    try {
      const r = await call('/push')
      toast(r.ok ? (r.message || '推好了') : r.message, r.ok ? 'ok' : 'err')
      load()
    } finally { setBusy('') }
  }

  const field = (key, label, placeholder, type) => h('div', { style: { flex: 1, minWidth: 0 } },
    h('div', { className: 'ab-small ab-muted', style: { marginBottom: 2 } }, label),
    h('input', {
      className: 'ab-input', type: type || 'text', placeholder,
      value: form[key],
      onChange: (e) => setForm({ ...form, [key]: e.target.value }),
    }))

  const remote = state && state.remote
  const ready = remote && remote.owner && remote.repo && remote.hasToken

  return h(ui.Card, {
    title: 'Gitee 备份同步',
    desc: '插件只支持把备份推到 Gitee。这个模块补上另一半：把仓库里的备份拉回来、直接恢复。',
  },
    ready
      ? h('div', { className: 'ab-small ab-muted' }, `${remote.owner}/${remote.repo} · 分支 ${remote.branch} · 令牌已保存${state.snapshot ? ' · 快照仓 ' + state.snapshot.repo : ''}`)
      : h('div', { className: 'ab-note warn', style: { marginBottom: 10 } }, '还没读到 Gitee 配置。先去「系统 → 备份」的「云备份」里填好用户名、仓库名和令牌，或在这里单独填一份。'),

    !ready ? h('div', null,
      h('div', { className: 'ab-flex', style: { marginTop: 8 } },
        field('owner', 'Gitee 用户名', '如 your-name'),
        field('repo', '仓库名', '如 aurabot-backup'),
        field('branch', '分支', 'master')),
      h('div', { className: 'ab-flex', style: { marginTop: 8 } },
        field('token', '令牌', '要 repo 权限', 'password'),
        h(ui.Btn, {
          small: true, kind: 'primary',
          onClick: async () => { await save({ ...form, token: form.token || undefined }); toast('存好了'); setForm({ ...form, token: '' }); load() },
        }, '保存')) ) : null,

    state && state.pending
      ? h('div', { className: 'ab-note warn', style: { marginTop: 10 } },
        `已暂存一份备份（${state.pending.files} 个文件），重启 DSH 后换上。再拉一份会替换它。`)
      : null,

    h('div', { className: 'ab-flex', style: { marginTop: 12, alignItems: 'center', gap: 8 } },
      h('span', { className: 'ab-small ab-muted' }, '恢复模式'),
      h('select', {
        className: 'ab-select', value: mode, 'aria-label': '恢复模式',
        onChange: (e) => setMode(e.target.value),
      }, Object.keys(state?.modes || MODE_LABEL).map((k) => h('option', { key: k, value: k }, MODE_LABEL[k])))),

    h('div', { className: 'ab-flex', style: { marginTop: 12 } },
      h(ui.Btn, { small: true, kind: 'primary', disabled: busy === 'list' || !ready, onClick: list }, busy === 'list' ? '读取中…' : '查看云端备份'),
      h(ui.Btn, { small: true, disabled: busy === 'push' || !ready, onClick: push }, busy === 'push' ? '推送中…' : '立即推送本机最新备份')),

    items === null
      ? h('div', { className: 'ab-muted ab-small', style: { marginTop: 8 } }, '点「查看云端备份」列出仓库 backups/ 里的备份（只读目录，不下载文件）。')
      : items.length === 0
        ? h('div', { className: 'ab-muted ab-small', style: { marginTop: 8 } }, '仓库里还没有备份。')
        : h('div', { style: { marginTop: 10 } }, items.map((it) => h('div', {
            key: it.dir,
            className: 'ab-flex',
            style: { alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--ab-line)', gap: 8 },
          },
            h('span', { className: 'ab-small', style: { flex: 1, minWidth: 0 } },
              stamp(it.dir),
              h('span', { className: 'ab-muted' }, it.zip.indexOf('aurabot-config-') === 0 ? ' · 仅配置' : ' · 完整备份'),
              it.parts.length > 1 ? h('span', { className: 'ab-muted' }, ` · ${it.parts.length} 卷`) : null,
              it.complete === false ? h('span', { className: 'ab-muted', style: { color: 'var(--ab-err, #d33)' } }, ' · 分卷不全') : null),
            h(ui.Btn, { small: true, disabled: Boolean(busy), onClick: () => run('pull', null, it.dir) }, busy === 'pull' + it.dir ? '下载中…' : '只下载'),
            h(ui.Btn, { small: true, kind: 'primary', disabled: Boolean(busy) || it.complete === false, onClick: () => run('restore', null, it.dir) }, busy === 'restore' + it.dir ? '拉取中…' : '拉回并恢复')))),

    h('div', { style: { marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--ab-line)' } },
      h('div', { className: 'ab-flex', style: { alignItems: 'center', gap: 8 } },
        h('div', { className: 'ab-small', style: { flex: 1, minWidth: 0 } },
          h('b', null, '增量快照'),
          h('span', { className: 'ab-muted' }, ' · 只传变化块，不再重复上传整包')),
        h(ui.Btn, { small: true, disabled: Boolean(busy) || !ready, onClick: loadSnaps }, busy === 'snaps' ? '读取中…' : '刷新快照'),
        h(ui.Btn, { small: true, kind: 'primary', disabled: Boolean(busy) || !ready, onClick: createSnap }, busy === 'snap-create' ? '生成中…' : '生成并推送')),
      snaps === null
        ? h('div', { className: 'ab-muted ab-small', style: { marginTop: 8 } }, '点「刷新快照」查看远端增量快照。')
        : snaps.length === 0
          ? h('div', { className: 'ab-muted ab-small', style: { marginTop: 8 } }, '还没有增量快照。第一次「生成并推送」会慢一些，之后只传变化块。')
          : h('div', { style: { marginTop: 8 } }, snaps.map((s) => h('div', {
              key: s.id,
              className: 'ab-flex',
              style: { alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--ab-line)', gap: 8 },
            },
              h('span', { className: 'ab-small', style: { flex: 1, minWidth: 0 } },
                stamp(s.id),
                h('span', { className: 'ab-muted' }, ` · ${size(s.bytes)} · ${s.files} 个文件 · 新增 ${s.newChunks || 0} 块`)),
              h(ui.Btn, { small: true, kind: 'primary', disabled: Boolean(busy), onClick: () => restoreSnap(s) },
                busy === 'snap-restore' + s.id ? '恢复中…' : `恢复（${MODE_LABEL[mode]}）`))))),

    h('div', { className: 'ab-small ab-muted', style: { marginTop: 12, lineHeight: 1.8 } },
      h('div', null, '「只下载」把合并好的 zip 放到模块目录，不动当前数据；「拉回并恢复」交给插件的暂存流程，重启 DSH 才生效。'),
      h('div', null, '恢复模式：模块+记忆只换模块、人格和记忆，不含媒体；全量替换全部内容（浏览器资料仍会剔除）；仅配置/模块不碰记忆库；仅记忆保留当前配置，只回滚记忆和会话。'),
      h('div', null, '镜像放在 ~/.aurabot/gitee-mirror（在插件数据目录外，不会被下次备份打进 zip）；空间紧可以删掉，下次自动重下。'),
      h('div', null, 'QQ 命令：备份列表 / 备份拉取 1 / 备份恢复 1 --yes / 备份推送 / 快照推送 / 快照列表 / 快照恢复 1 --mode slim --yes（slim / full / config / memory）'),
      h('div', { style: { marginTop: 10 } },
        '上面「备份」是云端仓库里的备份；「增量快照」是只传变化块的版本，两者各自独立，恢复时用哪个就点哪个，不需要先下载。'),
      state && state.local && state.local.length
        ? h('div', { style: { marginTop: 4 } },
          `本机 backups 目录另有 ${state.local.length} 份：` + state.local.slice(0, 3).map((b) => b.name + '（' + size(b.bytes) + '）').join('、')
          + (state.local.length > 3 ? ' 等' : '') + '。这些是这台电脑自己打的包，和上面的云端备份、快照不是一回事，恢复用不到它们。')
        : null))
}
