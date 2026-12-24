// 游戏攻略 —— 面板（文件即函数体，拿到 React / h / ui / call）
// 主人在这里看收录统计、导入攻略文档 / JSON 数据、删除文件、配置并触发远程同步。

const { useState, useEffect, useCallback } = React

return function GameGuidePanel({ settings, save, toast }) {
  const [st, setSt] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [guideTitle, setGuideTitle] = useState('')
  const [guideText, setGuideText] = useState('')
  const [jsonName, setJsonName] = useState('')
  const [jsonText, setJsonText] = useState('')
  const [remoteUrl, setRemoteUrl] = useState(String((settings && settings.remoteUrl) || ''))
  const [confirmDel, setConfirmDel] = useState('')

  const load = useCallback(async () => {
    try {
      const r = await call('/state')
      if (r && r.ok) {
        setSt(r)
        setErr('')
      } else {
        setErr(String((r && r.message) || '读取失败'))
      }
    } catch (e) {
      setErr(String((e && e.message) || e))
    }
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => { setRemoteUrl(String((settings && settings.remoteUrl) || '')) }, [settings && settings.remoteUrl])

  const post = async (path, body) => {
    if (busy) return null
    setBusy(true)
    try {
      const r = await call(path, body || {})
      toast((r && r.message) || '好了')
      if (r && r.ok) await load()
      return r
    } catch (e) {
      toast('出错：' + String((e && e.message) || e))
      return null
    } finally {
      setBusy(false)
    }
  }

  const pickFile = (e, apply, maxMB, note) => {
    const f = e.target.files && e.target.files[0]
    if (!f) return
    if (f.size > maxMB * 1024 * 1024) {
      toast(`文件太大了：面板导入最多 ${maxMB}MB，请拆成几个文件`)
      e.target.value = ''
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      apply(String(reader.result || ''), f.name)
      toast(note.replace('{name}', f.name))
    }
    reader.onerror = () => toast('这个文件读不了')
    reader.readAsText(f, 'utf-8')
    e.target.value = ''
  }

  const onGuideFile = (e) => pickFile(e, (text, name) => {
    setGuideText(text)
    if (!guideTitle.trim()) setGuideTitle(name.replace(/\.[^.]+$/, ''))
  }, 2, '读了 {name}，点「保存攻略」就放进去')

  const onJsonFile = (e) => pickFile(e, (text, name) => {
    setJsonText(text)
    if (!jsonName.trim()) setJsonName(name.replace(/\.json$/i, ''))
  }, 2, '读了 {name}，点「导入 JSON」就放进去')

  const saveGuide = async () => {
    if (!guideText.trim()) return toast('正文还是空的：粘一段，或者选一个 .md / .txt 文件')
    const r = await post('/addGuide', { title: guideTitle, text: guideText })
    if (r && r.ok) { setGuideTitle(''); setGuideText('') }
  }

  const saveJson = async () => {
    if (!jsonText.trim()) return toast('JSON 还是空的：粘一段，或者选一个 .json 文件')
    const r = await post('/addJson', { name: jsonName, content: jsonText })
    if (r && r.ok) { setJsonName(''); setJsonText('') }
  }

  const saveRemote = async () => {
    try {
      await save({ remoteUrl: remoteUrl.trim() })
      toast(remoteUrl.trim() ? '远程地址已保存，点「同步远程」下载数据' : '已清空远程地址')
      await load()
    } catch (e) {
      toast('保存失败：' + String((e && e.message) || e))
    }
  }

  const fmtBytes = (n) => {
    if (!n) return '0 B'
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
    return `${(n / 1024 / 1024).toFixed(2)} MB`
  }

  const typeText = st && st.byType
    ? Object.entries(st.byType).map(([k, v]) => `${k} ${v}`).join(' / ') || '还没有任何条目'
    : '—'
  const files = st ? st.files : []

  const sample = [
    '{',
    '  "tasks": [',
    '    { "id": "port-delivery-1", "name": "云穹港送货任务", "aliases": ["送货"],',
    '      "location": "云穹港码头", "npc": "货栈老板", "goods": ["海盐 2 份"],',
    '      "steps": ["在码头找货栈老板接任务", "把货送到灯塔"] }',
    '  ],',
    '  "recipes": [',
    '    { "name": "海风炖鱼", "level": "厨艺 10 级", "ingredients": ["鲜鱼 1", "海盐 1"] }',
    '  ],',
    '  "levels": [',
    '    { "name": "厨艺等级在哪看", "where": "角色菜单 → 生活技能 → 厨艺" }',
    '  ]',
    '}',
  ].join('\n')

  return h('div', { className: 'ab-grid', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },

    h(ui.Card, {
      title: '游戏攻略库',
      desc: '主人放进来的任务/送货/菜谱/等级数据与攻略文档；她回答时只用这里的原文，不编。',
      right: h(ui.Btn, { small: true, onClick: load, disabled: busy }, '刷新'),
    },
      err
        ? h('p', { className: 'ab-note' }, '读不到状态：' + err)
        : !st
          ? h('p', { className: 'ab-muted' }, '读取中…')
          : h('div', null,
              h('p', { className: 'ab-small', style: { margin: '0 0 4px' } },
                `已收录 ${st.entries} 条（${typeText}） · 文件 ${files.length} 个 · 当前${st.enabled ? '已启用' : '已关闭（设置里可重新打开）'}`
              ),
              h('p', { className: 'ab-small ab-muted', style: { margin: 0 } },
                `数据目录：${st.dataDir}` + (st.lastSync ? ` · 上次远程同步：${st.lastSync}` : '')
              ),
            )
    ),

    h(ui.Card, { title: '导入攻略文档（.md / .txt）' },
      h('p', { className: 'ab-small ab-muted', style: { marginTop: 0 } },
        '适合整篇攻略、图文步骤说明；存进 guides/，标题取第一行 # 标题（没有就用文件名）。'
      ),
      h(ui.Row, { label: '标题' },
        h('input', {
          className: 'ab-input',
          style: { width: '100%' },
          value: guideTitle,
          onChange: (e) => setGuideTitle(e.target.value),
          placeholder: '如：云穹港送货任务全流程',
        })
      ),
      h(ui.Row, { label: '从文件读' },
        h('input', { type: 'file', accept: '.md,.txt,text/plain,text/markdown', onChange: onGuideFile })
      ),
      h('textarea', {
        className: 'ab-input',
        rows: 7,
        value: guideText,
        onChange: (e) => setGuideText(e.target.value),
        placeholder: '把攻略正文粘在这里（Markdown 或纯文本）…',
        style: { width: '100%', marginTop: '6px', boxSizing: 'border-box', resize: 'vertical' },
      }),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '8px' } },
        h(ui.Btn, { kind: 'primary', onClick: saveGuide, disabled: busy }, busy ? '忙着…' : '保存攻略'),
        h('span', { className: 'ab-small ab-muted' }, guideText ? `正文 ${guideText.length} 字` : '还没有正文'),
      ),
    ),

    h(ui.Card, { title: '导入 JSON 数据（tasks / recipes / levels / guides）' },
      h('p', { className: 'ab-small ab-muted', style: { marginTop: 0 } },
        '最外层是 JSON 对象，每个数组字段是一类条目；同一文件名会覆盖旧文件。单次最多 2MB。'
      ),
      h(ui.Row, { label: '文件名（可留空）' },
        h('input', {
          className: 'ab-input',
          style: { width: '100%' },
          value: jsonName,
          onChange: (e) => setJsonName(e.target.value),
          placeholder: '如：云穹港数据（存为 data/云穹港数据.json）',
        })
      ),
      h(ui.Row, { label: '从文件读' },
        h('input', { type: 'file', accept: '.json,application/json', onChange: onJsonFile })
      ),
      h('textarea', {
        className: 'ab-input',
        rows: 7,
        value: jsonText,
        onChange: (e) => setJsonText(e.target.value),
        placeholder: sample,
        style: { width: '100%', marginTop: '6px', boxSizing: 'border-box', resize: 'vertical', fontFamily: 'monospace' },
      }),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '8px' } },
        h(ui.Btn, { kind: 'primary', onClick: saveJson, disabled: busy }, busy ? '忙着…' : '导入 JSON'),
        h('span', { className: 'ab-small ab-muted' }, jsonText ? `JSON ${jsonText.length} 字` : '还没有内容'),
      ),
    ),

    h(ui.Card, { title: '数据格式' },
      h('pre', { className: 'ab-note', style: { whiteSpace: 'pre-wrap', margin: 0, fontSize: '12px' } }, sample),
      h('p', { className: 'ab-small ab-muted', style: { marginBottom: 0 } },
        '数组字段名：tasks 任务、recipes 菜谱、levels 等级/数值、guides 攻略；其它数组字段也会照常收进库。条目里的 name / title 当标题，aliases 可写别名，其余字段原样展示。'
      ),
    ),

    h(ui.Card, { title: '远程同步（可选）' },
      h('p', { className: 'ab-small ab-muted', style: { marginTop: 0 } },
        '填一个直接返回上述 JSON 的公网地址（只能 http/https，不能是内网/本机，不能带账号密码，不能是重定向）。填好后，在 QQ 私聊发「攻略同步」或在下面点「同步远程」。'
      ),
      h(ui.Row, { label: '远程数据地址' },
        h('input', {
          className: 'ab-input',
          style: { width: '100%' },
          value: remoteUrl,
          onChange: (e) => setRemoteUrl(e.target.value),
          placeholder: 'https://example.com/game-data.json',
        })
      ),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '8px', flexWrap: 'wrap' } },
        h(ui.Btn, { onClick: saveRemote, disabled: busy }, '保存地址'),
        h(ui.Btn, { onClick: () => post('/sync'), disabled: busy || !st || !st.remoteUrl }, '同步远程'),
        h('span', { className: 'ab-small ab-muted' }, '只下载 JSON，不上传任何聊天内容'),
      ),
    ),

    h(ui.Card, { title: '已导入文件' },
      files.length === 0
        ? h(ui.Empty, { icon: '📚', text: st ? '还没有文件：上面粘一篇攻略，或者导入 JSON' : '读取中…' })
        : h('div', null, files.map((f) => h('div', {
            key: f.path,
            className: 'ab-small',
            style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' },
          },
            h('span', { style: { flex: 1, wordBreak: 'break-all' } }, `${f.path}  ·  ${fmtBytes(f.size)}`),
            h(ui.Btn, {
              small: true,
              disabled: busy,
              onClick: async () => {
                if (confirmDel !== f.path) { setConfirmDel(f.path); return }
                setConfirmDel('')
                await post('/deleteFile', { path: f.path })
              },
            }, confirmDel === f.path ? '再点一次确认删' : '删除'),
          )))
    ),

    h(ui.Card, { title: '群聊怎么用' },
      h('p', { className: 'ab-small', style: { marginTop: 0 } },
        '群友直接问「XX 任务在哪接、要送什么货、菜谱怎么做、厨艺等级在哪看」，她会先调 game_guide_search 查库，再按命中的原文回答。'
      ),
      h('p', { className: 'ab-small ab-muted', style: { marginBottom: 0 } },
        '命令（仅主人）：QQ 私聊发「攻略同步」从远程地址同步；发「攻略状态」看收录条数和数据目录。'
      ),
    ),
  )
}
