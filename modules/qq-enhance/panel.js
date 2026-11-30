// 「QQ 增强」模块面板。
// 和其它模块一致：改设置只写草稿，按「保存设置」才落盘。
const { useState, useEffect } = React

return function QqEnhancePanel({ settings, draftSettings, setSettings, save, toast }) {
  const d = draftSettings || settings || {}
  const v = (k, def) => (d[k] === undefined ? def : d[k])
  const set = (k, val) => setSettings({ [k]: val })

  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(false)

  const load = async () => {
    setLoading(true)
    try {
      const r = await call('/status')
      setStatus(r && r.ok ? r : null)
    } catch (e) {
      setStatus(null)
    }
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  const row = (label, hint, control) => h(ui.Row, { label, hint }, control)
  const sw = (key, hint) => h(ui.Row, { label: labelOf(key), hint }, h('input', {
    type: 'checkbox',
    checked: Boolean(v(key, true)),
    onChange: (e) => set(key, e.target.checked),
  }))
  const num = (key, opts = {}) => h('input', {
    className: 'ab-input', type: 'number',
    min: opts.min, max: opts.max, step: opts.step || 1,
    style: { width: 110 },
    value: v(key, opts.def || 0),
    onChange: (e) => set(key, e.target.value === '' ? '' : Number(e.target.value)),
  })

  const labelOf = (k) => ({
    enabled: '总开关',
    videoEnabled: '视频理解',
    videoSaveFrames: '保存抽出的帧',
    forwardImagesEnabled: '合并转发捞图',
    nickHintEnabled: '群昵称提示',
    songStatusEnabled: '翻唱队列查询',
  }[k] || k)

  // 视频理解依赖的上游模块状态
  const vu = status && status.videoUnderstand
  const vuReady = Boolean(vu && vu.enabled !== false)
  const vuChannels = vu && vu.channels ? vu.channels : null

  const card = (title, desc, children) => h(ui.Card, { title, desc }, children)

  return h('div', null,
    h(ui.Card, {
      title: 'QQ 增强',
      desc: '这四件事原来都得改插件源码（升级就丢），现在做成独立模块。关掉某一项就回到上游默认行为。',
      right: h('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('span', { className: 'ab-small ab-muted' }, v('enabled', true) ? '启用' : '已停'),
        h('input', {
          type: 'checkbox', checked: Boolean(v('enabled', true)),
          onChange: (e) => set('enabled', e.target.checked),
        }),
      ),
    },
      h('div', { className: 'ab-small ab-muted', style: { marginTop: 8 } },
        `待处理 —— 视频 ${status ? status.pendingVideo : '-'} 条 · 转发 ${status ? status.pendingForward : '-'} 条`),
      h('div', { style: { marginTop: 8 } },
        h('button', { className: 'ab-btn', onClick: load, disabled: loading },
          loading ? '查询中…' : '刷新状态')),
    ),

    // —— 视频理解 ——
    h(ui.Card, {
      title: '视频理解',
      desc: '群里有人发视频时，交给上游「视频理解」模块处理：优先 B 站字幕（零模型开销）→ 没有字幕就 ASR 语音识别 → 都没拿到文字才抽帧让视觉模型看。结果会作为一段文字插到她这一轮的上下文里。',
    },
      vuReady
        ? h('div', { className: 'ab-small', style: { color: '#5ac47a', marginBottom: 8 } },
            '✅ 上游 video-understand 就绪'
            + (vuChannels
              ? ` · 视觉通道 ${vuChannels.visual?.channel || '?'}${vuChannels.visual?.ready ? '(就绪)' : '(未就绪)'}`
                + ` · ASR 通道 ${vuChannels.asr?.channel || '?'}${vuChannels.asr?.ready ? '(就绪)' : '(未就绪)'}`
              : ''))
        : h('div', { className: 'ab-small', style: { color: '#c47a5a', marginBottom: 8 } },
            '⚠️ 没找到上游「视频理解」模块，视频这一项不会生效。去「模块 → 已安装」里确认 video-understand 开着。'),

      sw('videoEnabled', '关掉后群友发视频只会显示「[视频]」三个字'),
      row('视频时长上限（秒）', '超过就跳过不处理，省 token。0 = 不限', num('videoMaxSeconds', { min: 0, max: 3600, def: 180 })),
      row('视频大小上限（MB）', '超过就跳过。0 = 不限', num('videoMaxMB', { min: 0, max: 2048, def: 200 })),
      sw('videoSaveFrames', '调试用：把抽出来的画面存到 modules-data/video-understand/frames/，方便看抽得对不对'),
    ),

    // —— 合并转发 ——
    h(ui.Card, {
      title: '合并转发捞图',
      desc: '群友发合并转发时，上游默认只给她一个文字占位符，转发里的图片看不到。开了这项会把里面的图片也捞出来交给她（最多 3 层转发、按你设的张数上限）。',
    },
      sw('forwardImagesEnabled', '关掉后只能看到转发的文字部分'),
      row('最多捞几张图', '太多会推高 token 成本，8 张大概是安全值', num('forwardMaxImages', { min: 1, max: 50, def: 8 })),
    ),

    // —— 群昵称提示 ——
    h(ui.Card, {
      title: '群昵称提示',
      desc: '有些人的群昵称本身就是一句话（比如「XX已邀请某人加入群聊」）。上游把她看到的昵称格式改成「」括起来了，但没告诉她那是昵称，她容易把昵称当成真发生的事。开了这项每轮加一句说明。',
    },
      sw('nickHintEnabled', '关掉就回到上游默认（不解释昵称）'),
    ),

    // —— 翻唱查询 ——
    h(ui.Card, {
      title: '翻唱队列查询',
      desc: '给她一个 qq_song_status 工具：问「唱到哪了」「还要多久」时能查正在唱什么、还排几首、最近唱完的几首。不开的话她只能靠猜。',
    },
      sw('songStatusEnabled', status && status.songToolReady === false
        ? '⚠️ 没检测到 song 模块，这项暂时无效'
        : '依赖「翻唱」模块；翻唱模块关着时这项自动失效'),
    ),

    // —— 保存 ——
    h('div', { style: { marginTop: 12, display: 'flex', gap: 8 } },
      h('button', {
        className: 'ab-btn ab-btn-primary',
        onClick: async () => {
          try { await save(); toast && toast('保存好了'); setTimeout(load, 300) }
          catch (e) { toast && toast('保存失败：' + (e?.message || e)) }
        },
      }, '保存设置'),
      h('button', { className: 'ab-btn', onClick: load }, '刷新状态'),
    ),
  )
}
