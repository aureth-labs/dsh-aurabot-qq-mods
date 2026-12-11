/**
 * 面板：「系统」分组里的「Gitee 备份同步」。
 * 只做一件事：模块 + 记忆的增量快照（单槽位 current + 去重块）。
 * 全量备份已停用，界面里不再出现备份仓 / 查看云端备份 / 备份列表。
 */
const { useState, useEffect } = React

const MODE_LABEL = { slim: '模块+记忆', full: '全量', config: '仅配置/模块', memory: '仅记忆' }
const size = (n) => {
  const v = Number(n) || 0
  if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB'
  if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB'
  return Math.ceil(v / 1024) + ' KB'
}
const when = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

return function Panel({ settings, save, toast }) {
  const [state, setState] = useState(null)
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

  const loadSnaps = async () => {
    setBusy('snaps')
    try {
      // 传 body 走 POST，绕开宿主 GET 的 20 秒超时
      const r = await call('/snapshot/list', {})
      if (r.ok) setSnaps(r.items || [])
      else toast(r.message)
    } catch (e) {
      toast('刷新快照失败：' + (e?.message || e), 'err')
    } finally { setBusy('') }
  }

  const createSnap = async () => {
    if (!confirm('生成模块 + 记忆的增量快照，只推变化块到 Gitee 快照仓？\n\n仓库里只保留一份 current 清单，旧清单会被覆盖。')) return
    setBusy('snap-create')
    try {
      // GET 只有 20 秒超时，打包 + git push 远超；必须传 body 走 POST
      const r = await call('/snapshot/create', {})
      toast(r.message, r.ok ? 'ok' : 'err')
      if (r.ok) { loadSnaps(); load() }
    } catch (e) {
      toast('增量快照请求失败：' + (e?.message || e), 'err')
    } finally { setBusy('') }
  }

  const restoreSnap = async () => {
    if (!confirm(`用当前快照恢复？\n\n恢复模式：${MODE_LABEL[mode]}\n重启 DSH 后生效；原文件会留在 backups/pre-restore-*。`)) return
    setBusy('snap-restore')
    try {
      const r = await call('/snapshot/restore', { id: 'current', mode })
      toast(r.message, r.ok ? 'ok' : 'err')
    } catch (e) {
      toast('恢复请求失败：' + (e?.message || e), 'err')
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
  const snap = snaps && snaps[0]

  return h(ui.Card, {
    title: 'Gitee 备份同步',
    desc: '只做模块 + 记忆的增量快照：单槽位 current + 内容去重块，每天自动推送。全量备份已停用。',
  },
    ready
      ? h('div', { className: 'ab-small ab-muted' }, `增量快照仓：${remote.owner}/${remote.repo} · 分支 ${remote.branch} · 令牌已保存`)
      : h('div', { className: 'ab-note warn', style: { marginBottom: 10 } }, '还没配置快照仓。在下方填 Gitee 用户名、快照仓库名和私人令牌（要 repo 权限），保存即可。'),

    !ready ? h('div', null,
      h('div', { className: 'ab-flex', style: { marginTop: 8 } },
        field('owner', 'Gitee 用户名', '如 winston021'),
        field('repo', '增量快照仓库名', '如 aurabot-backup2-snap'),
        field('branch', '分支', 'master')),
      h('div', { className: 'ab-flex', style: { marginTop: 8 } },
        field('token', '私人令牌', '要 repo 权限', 'password'),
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

    h('div', { style: { marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--ab-line)' } },
      h('div', { className: 'ab-flex', style: { alignItems: 'center', gap: 8 } },
        h('div', { className: 'ab-small', style: { flex: 1, minWidth: 0 } },
          h('b', null, '增量快照'),
          h('span', { className: 'ab-muted' }, ' · 仓库只有一份 current 清单 + 去重块，每天自动推送')),
        h(ui.Btn, { small: true, disabled: Boolean(busy) || !ready, onClick: loadSnaps }, busy === 'snaps' ? '读取中…' : '刷新快照'),
        h(ui.Btn, { small: true, kind: 'primary', disabled: Boolean(busy) || !ready, onClick: createSnap }, busy === 'snap-create' ? '生成中…' : '生成并推送')),
      snaps === null
        ? h('div', { className: 'ab-muted ab-small', style: { marginTop: 8 } }, '点「刷新快照」查看远端 current 快照。')
        : snaps.length === 0
          ? h('div', { className: 'ab-muted ab-small', style: { marginTop: 8 } }, '还没有快照。点「生成并推送」创建第一份。')
          : h('div', { style: { marginTop: 8 } }, snaps.map((s) => h('div', {
              key: s.id,
              className: 'ab-flex',
              style: { alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--ab-line)', gap: 8 },
            },
              h('span', { className: 'ab-small', style: { flex: 1, minWidth: 0 } },
                `当前快照 · ${when(s.createdAt)}`,
                h('span', { className: 'ab-muted' }, ` · ${size(s.bytes)} · ${s.files} 个文件 · 新增 ${s.newChunks || 0} 块`)),
              h(ui.Btn, { small: true, kind: 'primary', disabled: Boolean(busy), onClick: restoreSnap },
                busy === 'snap-restore' ? '恢复中…' : `恢复（${MODE_LABEL[mode]}）`))))),

    h('div', { className: 'ab-small ab-muted', style: { marginTop: 12, lineHeight: 1.8 } },
      h('div', null, '全量备份（每日 zip 推送）已停用；这里只管模块代码、模块状态、人格、记忆库和聊天流水的增量快照，不含媒体与浏览器资料。'),
      h('div', null, '恢复模式：模块+记忆 / 仅配置模块 / 仅记忆，都在同一份 current 快照里按模式挑文件。'),
      h('div', null, '本地镜像放在 ~/.aurabot/gitee-snapshots/（在插件数据目录外，不会被打进快照）；空间紧可以删掉，下次自动重建。'),
      h('div', null, 'QQ 命令：快照推送 / 快照列表 / 快照恢复 --mode slim --yes。')))
}
