// panel.js —— 「我的世界服务器分身」面板。
// 由面板宿主动态执行：拿到 React、h（createElement）、ui（自带组件）、call（调模块路由），
// 最后 return 一个 React 组件。
//
// 布局：状态卡（总开关 + 聊天监听）在最上面，然后是按引导顺序的步骤卡：
//   ① 连接服务器（含可选折叠的自动检测）→ ② 接话方式 → ③ 权限与操作 → ④ 死亡播报 → ⑤ 试一试 → 最近记录。
// 设置项由这个面板自己渲染（index.mjs 的 settings 是空的），改动要点「保存设置」才生效。

const { useState, useEffect, useCallback } = React

const dot = (ok) => h('span', {
  style: {
    display: 'inline-block', width: 8, height: 8, borderRadius: 4, marginRight: 6,
    background: ok ? '#16a34a' : '#ef4444',
  },
})

const mono = (text) => h('span', { style: { fontFamily: 'Consolas, monospace', fontSize: 12 } }, text)

const titleOf = (text) => h('span', { style: { fontSize: 18, fontWeight: 700, letterSpacing: '0.2px', lineHeight: 1.35 } }, text)

const MODE_LABEL = { smart: '智能接话', wake: '只回应召唤', all: '每条都看' }

const CHAT_MODE_HELP = {
  all: '每条聊天都交给她判断：想接就接，不想接就沉默；被叫到名字一定会回。',
  smart: '只有被叫到名字、有人问她问题、聊到感兴趣的话题，或随机插话命中时才看。',
  wake: '只有叫她名字才理，其他聊天一律不看。',
}
const REPLY_MODE_HELP = {
  broadcast: '服务器里所有人都能看到她的回复。',
  direct: '只发给和她说话的那个人看。',
}

const NUMBER_KEYS = [
  'port', 'interjectChance', 'maxReplyChars', 'maxCommands', 'maxHistory', 'cooldownSec',
  'maxPerMinute', 'mergeMs', 'deathChance', 'deathCooldownSec', 'guestCommandCooldownSec', 'detectIntervalSec',
]

return function Panel ({ settings, draftSettings, setSettings, save, toast }) {
  const [st, setSt] = useState(null)
  const [busy, setBusy] = useState('')
  const [cmd, setCmd] = useState('')
  const [say, setSay] = useState('')
  const [form, setForm] = useState(() => ({ ...(settings || {}) }))
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async (refresh) => {
    try {
      const r = await call('/status' + (refresh ? '?t=' + Date.now() : ''))
      if (r && r.ok) setSt(r)
    } catch (error) {
      // 面板不因为读状态失败而白屏
    }
  }, [])

  useEffect(() => {
    load(true)
    const timer = setInterval(() => load(false), 5000)
    return () => clearInterval(timer)
  }, [])

  // 保存后插件会刷新 settings，这里同步一次表单
  useEffect(() => { setForm({ ...(settings || {}) }) }, [JSON.stringify(settings || {})])

  // 刷新状态只安静地拉一次 /status，不弹「好了」的提示
  const refreshStatus = async () => {
    setRefreshing(true)
    try { await load(true) } finally { setRefreshing(false) }
  }

  const act = async (label, path, body) => {
    setBusy(label)
    try {
      const r = await call(path, body)
      toast((r && r.message) || (r && r.ok === false ? '没成功' : '好了'), r && r.ok === false ? 'err' : 'ok')
      load(true)
    } catch (error) {
      toast(String((error && error.message) || error), 'err')
    } finally {
      setBusy('')
    }
  }

  // ---- 服务器自动检测 ----
  const [scan, setScan] = useState(null)
  const [scanning, setScanning] = useState(false)
  const scanNow = async () => {
    setScanning(true)
    try {
      const r = await call('/detect')
      if (r && r.ok !== false) setScan(r)
      else toast((r && r.message) || '检测失败')
    } catch (error) {
      toast(String((error && error.message) || error))
    } finally {
      setScanning(false)
    }
  }
  const switchTo = async (dir) => {
    setBusy('switch')
    try {
      const r = await call('/switch', { dir })
      toast((r && r.message) || '已切换', r && r.ok === false ? 'err' : 'ok')
      load(true)
      scanNow()
    } catch (error) {
      toast(String((error && error.message) || error), 'err')
    } finally {
      setBusy('')
    }
  }
  useEffect(() => { scanNow() }, [])

  const rcon = (st && st.rcon) || {}
  const watch = st && st.watch
  const online = (st && st.online) || []
  const recent = (st && st.recent) || []
  const cfg = (st && st.settings) || {}

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }))

  // 和已保存的 settings 对比（按 key 排序，避免 key 顺序不同误报）
  const canonical = (obj) => JSON.stringify(Object.keys(obj || {}).sort().map((k) => [k, obj[k]]))
  const dirty = canonical(form) !== canonical(settings || {})

  const saveAll = async () => {
    setSaving(true)
    try {
      const patch = { ...form }
      for (const k of NUMBER_KEYS) {
        if (patch[k] === '' || patch[k] == null) delete patch[k]
        else patch[k] = Number(patch[k])
      }
      await save(patch)
    } catch (error) {
      toast(String((error && error.message) || error), 'err')
    } finally {
      setSaving(false)
    }
  }

  const resetForm = () => {
    setForm({ ...(settings || {}) })
    toast('改回保存时的值了')
  }

  // 设置区顶部/底部各放一个：改了是否保存一眼能看出来，底部长列表填完也不用滚回去
  const saveBar = () => h('div', {
    style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '2px 0' },
  },
    h('div', null,
      h('div', { style: { fontSize: 15, fontWeight: 700, color: 'var(--ab-text)' } }, '设置'),
      h('div', { className: 'ab-small', style: { color: dirty ? '#b45309' : undefined } },
        saving ? '保存中…' : dirty ? '● 有未保存的修改' : '改动已保存')),
    h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
      dirty ? h(ui.Btn, { small: true, disabled: saving, onClick: resetForm }, '撤销') : null,
      h(ui.Btn, { kind: 'primary', disabled: saving || !dirty, onClick: saveAll }, saving ? '保存中…' : '保存设置')))

  const row = (label, node) => h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0', flexWrap: 'wrap' } },
    h('span', { className: 'ab-small', style: { minWidth: 86, fontWeight: 600, color: 'var(--ab-text)' } }, label),
    node)

  // ---- 设置字段 ----
  const field = (label, node, hint, wide) => h('div', {
    style: {
      marginBottom: 16,
      ...(wide ? { gridColumn: wide === true ? '1 / -1' : 'span ' + wide } : {}),
    },
  },
    label ? h('label', { style: { display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--ab-text)', marginBottom: 4, lineHeight: 1.4 } }, label) : null,
    node,
    hint ? h('div', { className: 'ab-small ab-muted', style: { marginTop: 3, fontSize: 11.5, lineHeight: 1.5, opacity: .8 } }, hint) : null)

  const text = (key, label, hint, placeholder, wide) => field(label,
    h('input', {
      className: 'ab-input', style: { width: '100%' }, value: form[key] ?? '', placeholder,
      onChange: (e) => set(key, e.target.value),
    }), hint, wide)

  const secret = (key, label, hint) => field(label,
    h('input', {
      className: 'ab-input', style: { width: '100%' }, type: 'password', value: form[key] ?? '',
      placeholder: '已保存（不改就留空）',
      onChange: (e) => set(key, e.target.value),
    }), hint)

  const num = (key, label, hint, min, max, step) => field(label,
    h('input', {
      className: 'ab-input', type: 'number', min, max, step, style: { width: 140 }, value: form[key] ?? '',
      onChange: (e) => set(key, e.target.value === '' ? '' : Number(e.target.value)),
    }), hint)

  const area = (key, label, hint, rows = 3) => field(label,
    h('textarea', {
      className: 'ab-input', rows, style: { width: '100%' }, value: form[key] ?? '',
      onChange: (e) => set(key, e.target.value),
    }), hint)

  const sw = (key, label, hint) => h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, flexWrap: 'wrap' } },
    h(ui.Switch, { on: form[key] === true, onChange: () => set(key, !(form[key] === true)) }),
    h('span', { style: { fontSize: 12.5, fontWeight: 600, color: 'var(--ab-text)' } }, label),
    hint ? h('span', { className: 'ab-small ab-muted', style: { fontSize: 11.5, opacity: .8 } }, hint) : null)

  const sel = (key, label, options, hint) => field(label,
    h('select', {
      className: 'ab-input', style: { width: 240 }, value: form[key] ?? '',
      onChange: (e) => set(key, e.target.value),
    }, options.map((o) => h('option', { key: o.value, value: o.value }, o.label))), hint)

  const grid = (children) => h('div', {
    style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '0 24px' },
  }, children)

  // 并列的小组：每组占一列，宽屏自动铺满（auto-fit），不再留一大片空白
  const groups = (children) => h('div', {
    style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px 24px', alignItems: 'start' },
  }, children)

  const stack = (children) => h('div', {
    style: { display: 'flex', flexDirection: 'column', gap: 16 },
  }, children)

  const group = (title, hint, children) => h('div', {
    style: { borderLeft: '3px solid var(--ab-sea)', paddingLeft: 10, minWidth: 0 },
  },
    h('div', { style: { fontSize: 15, fontWeight: 700, color: 'var(--ab-text)', lineHeight: 1.45, letterSpacing: '0.2px' } }, title),
    hint ? h('div', { className: 'ab-small ab-muted', style: { fontSize: 11.5, lineHeight: 1.5, opacity: .8, marginTop: 2 } }, hint) : null,
    h('div', { style: { marginTop: 10 } }, children))

  // 只有内容、没有标题的小蓝条区域
  const bar = (children) => h('div', {
    style: { borderLeft: '3px solid var(--ab-sea)', paddingLeft: 10, minWidth: 0 },
  }, children)

  const recentList = recent.length
    ? h('div', { style: { marginTop: 6, maxHeight: 260, overflow: 'auto' } },
        recent.map((item, i) => h('div', {
          key: i + '-' + item.at,
          className: 'ab-small',
          style: { padding: '3px 0', borderBottom: '1px solid rgba(0,0,0,0.05)', color: item.dir === 'in' ? '#334155' : '#2563eb' },
        },
          h('span', { className: 'ab-muted' }, new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false }) + ' '),
          item.dir === 'in'
            ? h('span', null, (item.admin ? '👑 ' : '') + item.player + '：' + item.text)
            : item.dir === 'event'
              ? h('span', { style: { color: '#b45309' } }, '⚰ ' + item.text)
              : h('span', null, '→ ' + item.player + '：' + item.text))))
    : h('p', { className: 'ab-note' }, '还没有记录。游戏里有人说话、或者你在这里手动发一条，都会出现在这儿。')

  return h('div', { className: 'ab-grid' },
    // ================= 状态 =================
    h(ui.Card, {
      title: titleOf('🌊 我的世界分身'),
      right: h(ui.Btn, { small: true, disabled: refreshing, onClick: refreshStatus }, refreshing ? '刷新中…' : '刷新状态'),
    },
      h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          padding: '8px 10px', margin: '0 0 8px', borderRadius: 8,
          background: 'rgba(128,128,128,0.08)',
        },
      },
        h(ui.Switch, { on: form.enabled === true, onChange: () => set('enabled', !(form.enabled === true)) }),
        h('span', { style: { fontSize: 14, fontWeight: 700, color: 'var(--ab-text)' } }, form.enabled === true ? '总开关 · 开' : '总开关 · 关'),
        h('span', { className: 'ab-small ab-muted', style: { flex: 1, minWidth: 200 } },
          form.enabled === true ? '监听游戏聊天、接话和死亡播报' : '已关闭：不连服务器也不回应（/mc 命令仍可用）',
          st && Boolean(cfg.enabled) !== (form.enabled === true) ? '（有未保存的修改）' : ''),
        dirty ? h(ui.Btn, { kind: 'primary', small: true, disabled: saving, onClick: saveAll }, saving ? '保存中…' : '保存设置') : null),
      h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          padding: '6px 10px', margin: '0 0 8px', borderRadius: 8,
          background: 'rgba(128,128,128,0.05)',
        },
      },
        h(ui.Switch, { on: form.listen === true, onChange: () => set('listen', !(form.listen === true)) }),
        h('span', { style: { fontSize: 13.5, fontWeight: 700, color: 'var(--ab-text)' } }, form.listen === true ? '游戏内聊天监听 · 开' : '游戏内聊天监听 · 关'),
        h('span', { className: 'ab-small ab-muted', style: { flex: 1, minWidth: 200 } },
          form.listen === true ? '读服务器日志，参与游戏聊天和死亡播报' : '只执行命令，不读聊天也不主动说话',
          st && Boolean(cfg.listen) !== (form.listen === true) ? '（有未保存的修改）' : '')),
      h('div', { className: 'ab-small ab-muted', style: { margin: '0 0 6px', fontSize: 11.5, opacity: .8, lineHeight: 1.5 } },
        '第一次用？从上往下按 ① → ④ 填，改完记得点「保存设置」；着急的话先填 ① 里的 RCON 和日志路径，再点 ⑤ 试一试。'),
      row('接话', h('span', { className: 'ab-small' }, (MODE_LABEL[cfg.chatMode] || cfg.chatMode || '每条都看') + '（被叫到必回，其余可以自己沉默）')),
      row('死亡播报', h('span', { className: 'ab-small' }, cfg.eventsEnabled ? '开（有人死了会说一句）' : '关')),
      row('RCON', h('span', { className: 'ab-small' }, dot(rcon.connected), rcon.connected ? '已连接 ' : '未连接 ', mono((rcon.host || '') + ':' + (rcon.port || '')))),
      row('日志', h('span', { className: 'ab-small' },
        dot(Boolean(watch && watch.exists)),
        watch ? (watch.exists ? '正在跟随，已读 ' + watch.lines + ' 行' : '文件不存在') : '没在跟随（监听关着或没填路径）')),
      watch && !watch.exists ? h('div', { className: 'ab-small ab-muted', style: { wordBreak: 'break-all' } }, watch.path) : null,
      row('在线', h('span', { className: 'ab-small' }, online.length ? online.join('、') : '查不到 / 没人')),
      row('游戏内时间', h('span', { className: 'ab-small' }, (st && st.gameTime) || '查不到')),
      row('人格卡', h('span', { className: 'ab-small' }, (st && st.persona && st.persona.name) || '读取中…')),
      row('必回唤醒词', h('span', { className: 'ab-small' }, (cfg.wakeWords || []).join('、') || '没设置')),
      row('管理员', h('span', { className: 'ab-small' }, (cfg.admins || []).join('、') || '没设置')),
      st && st.lastError ? h('p', { className: 'ab-note' }, '⚠ ' + st.lastError) : null),

    // ================= ① 连接服务器 =================
    h(ui.Card, {
      title: titleOf('① 连接服务器'),
      desc: '先让模块连上你的服务器。在 server.properties 里确认 enable-rcon=true，填 rcon.port 和 rcon.password；聊天监听还要 logs/latest.log 的路径。',
    },
      groups([
        group('RCON 连接', '有了它才能执行命令。',
          grid([
            text('host', 'RCON 地址', 'server.properties 里的 rcon 设置', '127.0.0.1'),
            num('port', 'RCON 端口', 'server.properties 的 rcon.port', 1, 65535, 1),
            secret('password', 'RCON 密码', '已保存就不改；留空保留原密码'),
          ])),
        group('聊天日志', '纯 RCON 读不到聊天，只能靠服务器日志。',
          grid([
            text('logPath', '服务器日志路径', '服务器文件夹里的 logs/latest.log；自动检测换服时会替换这一项', undefined),
            text('serverName', '服务器名字', '只用于提示词'),
          ])),
        group('其他（可选）', '服务器不在本机时用外部转发 token；留空就关闭转入口。',
          grid([
            secret('ingestToken', '外部转发 token', '服务器端 POST /ingame 时用；留空关闭转入口'),
          ])),
      ])),

    // ================= 自动检测服务器（可选） =================
    h(ui.Card, {
      title: titleOf('自动检测服务器（可选）'),
      desc: '会替换：检测到正在跑的服后，会把「① 连接服务器」里的 日志路径、RCON 地址 / 端口 / 密码 和 服务器名字 一起更新成那套服的；找不到就保持不变。平时 RCON 连着且日志还在更新时不会扫。',
      collapsible: true,
      defaultOpen: false,
    },
      h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0', flexWrap: 'wrap' } },
        h('span', { style: { fontSize: 12.5, fontWeight: 600, color: 'var(--ab-text)' } }, '自动检测'),
        h(ui.Switch, {
          on: form.autoDetect === true,
          onChange: () => set('autoDetect', !(form.autoDetect === true)),
        }),
        h('span', { className: 'ab-small ab-muted' }, '换端时自动替换 RCON 和日志路径（改完点下方「保存设置」生效）'),
        h(ui.Btn, { small: true, disabled: scanning, onClick: scanNow }, scanning ? '检测中…' : '立即检测')),
      h('p', { className: 'ab-small ab-muted', style: { margin: '4px 0' } },
        '扫描服务器根目录，读每个服的 server.properties，用日志时间和 RCON 试连判断谁在跑；多个服共用 25575 时选日志最新的那个。自动切换只改 ① 的连接配置（host / port / password / 日志路径 / 服务器名字），其他设置不动。'),
      grid([
        num('detectIntervalSec', '自动检测间隔（秒）', '每隔多少秒检查一次（15~600）', 15, 600, 5),
        area('serverRoot', '服务器根目录', '一行一个；下面每个带 server.properties 的文件夹都会作为候选，自动切换会更新 ① 的 RCON 和日志路径', 3),
      ]),
      scan && scan.current
        ? h('div', { style: { margin: '4px 0' } },
            h('div', { className: 'ab-small' }, '当前：' + (scan.current.serverName || scan.current.logPath || '未设置') + '（' + scan.current.port + '）'),
            h('div', { className: 'ab-small ab-muted', style: { wordBreak: 'break-all' } }, '日志：' + (scan.current.logPath || '未设置')))
        : null,
      scan && scan.candidates && scan.candidates.length
        ? h('div', { style: { marginTop: 4 } },
            scan.candidates.map((c) => h('div', {
              key: c.dir,
              className: 'ab-small',
              style: { display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', borderBottom: '1px solid rgba(0,0,0,0.05)' },
            },
              h('span', { style: { flex: 1, fontWeight: c.current ? 600 : 400 } },
                (c.current ? '● ' : '') + c.name + '  ·  ' + c.port +
                (c.reachable ? ' · RCON 可连' : c.rconEnabled ? ' · 连不上' : ' · 未开 RCON')),
              h('span', { className: 'ab-muted' },
                c.logAgeMs == null ? '没有日志' : c.logAgeMs < 60_000 ? '日志刚刚更新' : '日志 ' + Math.round(c.logAgeMs / 60_000) + ' 分钟前'),
              h(ui.Btn, { small: true, disabled: !!busy || c.current, onClick: () => switchTo(c.dir) }, c.current ? '当前' : '切换'))))
        : h('p', { className: 'ab-note' }, scanning ? '正在扫描…' : '还没检测到带 server.properties 的服务器'),
      scan && scan.active ? h('p', { className: 'ab-small', style: { color: '#16a34a' } }, '检测到运行中：' + scan.active.name) : null),

    // ================= 保存按钮 =================
    saveBar(),

    // ================= ② 接话方式 =================
    h(ui.Card, {
      title: titleOf('② 接话方式'),
      desc: '跟着选就行～ 先定她在游戏里怎么接话，再告诉她叫什么名字。拿不准的保持默认。',
    },
      stack([
        group('她在游戏里怎么接话？', null,
          h('div', null,
            h(ui.Seg, {
              value: form.chatMode || 'all',
              options: [
                { value: 'all', label: '每条都看（推荐）' },
                { value: 'smart', label: '智能接话' },
                { value: 'wake', label: '只叫她才回' },
              ],
              onChange: (v) => set('chatMode', v),
            }),
            h('div', { className: 'ab-small ab-muted', style: { marginTop: 6, lineHeight: 1.5 } }, CHAT_MODE_HELP[form.chatMode || 'all']))),
        group('她的名字和话题', '这些决定她认不认得你、爱不爱接你的话；拿不准就保持默认。',
          grid([
            text('replyPrefix', '她的回复前面带什么前缀？', '例如 [你的名字] ，可以改成自己的名字；留空 = 不加前缀', '[你的名字] '),
            area('wakeWords', '叫她什么名字，她一定回？', '一行一个；被叫到名字就一定回', 2),
            area('nicknames', '还有别的称呼吗？（可选）', '一行一个；提到算在说她，但不一定回', 2),
            area('topics', '她喜欢聊什么？（可选）', '一行一个；聊到这些她更容易搭话', 3),
            num('interjectChance', '没人叫她时，她主动插话的概率（%）', '0～100，默认 12', 0, 100, 1),
          ])),
      ])),

    h(ui.Card, {
      title: titleOf('② 接话高级设置（可选）'),
      desc: '回复给谁看、写多长、冷却这些细节；不改也能正常用。',
      collapsible: true,
      defaultOpen: false,
    },
      h('div', { style: { marginBottom: 12 } },
        h('div', { style: { fontSize: 13.5, fontWeight: 700, color: 'var(--ab-text)', marginBottom: 4 } }, '她的回复给谁看？'),
        h(ui.Seg, {
          value: form.replyMode || 'broadcast',
          options: [
            { value: 'broadcast', label: '所有人可见' },
            { value: 'direct', label: '只回给说话的人' },
          ],
          onChange: (v) => set('replyMode', v),
        }),
        h('div', { className: 'ab-small ab-muted', style: { marginTop: 6, lineHeight: 1.5 } }, REPLY_MODE_HELP[form.replyMode || 'broadcast'])),
      groups([
        group('回复格式', '字数、一次最多几条命令、给模型看几条上下文。',
          grid([
            num('maxReplyChars', '每条最多字数', null, 20, 500, 10),
            num('maxCommands', '一次最多几条命令', null, 1, 8, 1),
            num('maxHistory', '给模型看最近几条聊天', null, 0, 30, 1),
            sw('useThink', '用她完整的记忆和人格', '带 QQ 记忆，慢一点'),
            text('personaId', '人格卡 id', '留空 = 用当前人格'),
          ])),
        group('频率与限流', '别刷屏：同一个人冷却、每分钟最多回应、连发消息合并。',
          grid([
            num('cooldownSec', '同一个人冷却秒数', '只限制普通接话；被叫到名字时不受限', 0, 600, 1),
            num('maxPerMinute', '每分钟最多回应次数', null, 1, 30, 1),
            num('mergeMs', '连续消息合并窗口（毫秒）', '同一人连发几条会合并成一次处理，0 = 不合并', 0, 5000, 100),
          ])),
      ])),

    // ================= ③ 权限与操作 =================
    h(ui.Card, {
      title: titleOf('③ 权限与操作'),
      desc: '决定谁可以让她帮忙、能帮什么忙。不清楚就保持默认：管理员能做更多，普通玩家只能申请安全操作。',
    },
      groups([
        group('游戏内管理员：谁可以让她执行较广的命令？', '管理员能执行较广的命令，但仍受禁止名单限制。',
          area('admins', '', '一行一个游戏内玩家名；留空 = 没有管理员。', 2)),
        group('普通玩家能做什么？', '普通玩家只能申请你列出这些安全操作，其他命令会被拦住。',
          area('guestCommands', '', '一行一个；内置支持 gamemode、tp、back、spawn、list、time query、home', 3)),
        group('谁能和她互动？', '留空 = 所有玩家都能聊；填了只回应名单里的玩家。',
          area('allowed', '', '一行一个；留空 = 所有人都能聊', 2)),
      ])),

    h(ui.Card, {
      title: titleOf('③ 权限高级设置（可选）'),
      desc: 'QQ 管理员、禁止命令、跨维度确认等；一般保持默认就可以。',
      collapsible: true,
      defaultOpen: false,
    },
      groups([
        group('QQ 管理员', '这些 QQ 号也可以用 /mc 命令控制服务器；主人永远可以。',
          area('qqAdmins', '', '一行一个 QQ 号；主人永远可以', 2)),
        group('普通玩家操作间隔与禁止命令', '防止普通玩家刷操作、禁止危险命令。',
          grid([
            num('guestCommandCooldownSec', '普通玩家操作间隔（秒）', null, 0, 600, 1),
            area('blockedCommands', '禁止执行的命令', '一行一个前缀；管理员也不能执行（QQ 主人 /mc cmd 除外）', 4),
          ])),
        group('跨维度传送', '传送到另一个维度前先确认；维度别名可加模组维度。',
          grid([
            sw('confirmCrossDimension', '跨维度 tp 先确认', '玩家说去下界/末地等另一个维度时先问一句'),
            area('dimensionAliases', '维度别名', '一行一个「别名=维度id」，可加模组维度', 5),
          ])),
      ])),

    // ================= ④ 死亡播报 =================
    h(ui.Card, {
      title: titleOf('④ 死亡播报'),
      desc: '游戏里有人死了，她会看死亡消息主动接一句。',
    },
      groups([
        group('死亡播报规则', '有人死了，她会不会接一句、多大概率、多久才再说一次。',
          grid([
            sw('eventsEnabled', '死亡时主动说话', '游戏里有人死了，她会调侃/关心一句'),
            num('deathChance', '死亡播报概率（%）', null, 0, 100, 5),
            num('deathCooldownSec', '同一玩家死亡播报间隔（秒）', null, 0, 3600, 10),
          ])),
      ])),

    saveBar(),

    // ================= ⑤ 试一试 =================
    h(ui.Card, { title: titleOf('⑤ 试一试'), desc: '直接走 RCON，不过模型、也不经过聊天判断。可以先用它执行 list 或让她说句话，确认已经连上了。' },
      bar(h('div', null,
        h('div', { style: { display: 'flex', gap: 8, margin: '6px 0', flexWrap: 'wrap' } },
        h('input', {
          className: 'ab-input', style: { flex: 1, minWidth: 220 }, value: cmd,
          placeholder: '服务器命令，例如 list / gamemode spectator 玩家名',
          onChange: (e) => setCmd(e.target.value),
          onKeyDown: (e) => { if (e.key === 'Enter' && cmd.trim()) act('exec', '/exec', { command: cmd }) },
        }),
        h(ui.Btn, { disabled: !!busy || !cmd.trim(), onClick: () => act('exec', '/exec', { command: cmd }) }, busy === 'exec' ? '执行中…' : '执行')),
      h('div', { style: { display: 'flex', gap: 8, margin: '6px 0', flexWrap: 'wrap' } },
        h('input', {
          className: 'ab-input', style: { flex: 1, minWidth: 220 }, value: say, placeholder: '让「她」在服务器里说一句话',
          onChange: (e) => setSay(e.target.value),
          onKeyDown: (e) => { if (e.key === 'Enter' && say.trim()) act('say', '/say', { text: say }) },
        }),
        h(ui.Btn, { disabled: !!busy || !say.trim(), onClick: () => act('say', '/say', { text: say }) }, busy === 'say' ? '发送中…' : '发送')),
        h('p', { className: 'ab-small ab-muted' }, '这些操作会真的发到游戏里；命令不经过「禁止执行的命令」名单（面板操作等同于主人亲自执行）。')))),

    // ================= 最近记录 =================
    h(ui.Card, { title: titleOf('最近在游戏里'), right: h(ui.Btn, { small: true, onClick: () => load(true) }, '刷新') },
      recentList))
}
