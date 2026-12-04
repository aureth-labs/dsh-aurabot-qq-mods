// 「画图」模块自己的面板（用户模块版）。
// 面板会这样执行：拿到 React / h / ui / call，最后 return 一个组件。
//
// ⚠ 关于「保存」：插件把 settings 分成两份给我们 ——
//   settings      = 已经保存到配置里的值
//   draftSettings = 面板上正在改、还没保存的值
// 改的时候必须写 draftSettings（走 setSettings），这样插件的「有改动还没保存」提示条
// 和「保存设置」按钮才会出现；直接调 save() 是**立刻写盘**，等于没有确认那一步
// （2026-11-27 用户反馈的「改完就自动保存了」就是这个问题）。
const { useState, useEffect } = React

return function PaintCmdPanel({ settings, draftSettings, setSettings, save, toast }) {
  // 界面一律读草稿，改也写草稿；只有「获取模型 / 测试」这类一次性动作才读草稿的当前值传给后端
  const d = draftSettings || settings || {}
  const v = (k, def) => (d[k] === undefined ? def : d[k])
  const set = (k, val) => setSettings({ [k]: val })
  const [gal, setGal] = useState(null)
  const shown = Math.min(50, Math.max(1, Number(v('galleryShown', 20)) || 20))
  // 图片地址：call() 走的是 /aurabot/api/ext/paintcmd，但 <img> 得自己拼绝对地址
  const [imageBase, setImageBase] = useState('/aurabot/api/ext/paintcmd/gallery/image')
  const load = async () => {
    try {
      const r = await call('/gallery?limit=' + shown)
      setGal(r && r.ok ? r : { items: [], total: 0, dir: '' })
    } catch (e) {
      setGal({ items: [], total: 0, dir: '' })
    }
  }
  useEffect(() => { load() }, [shown])
  useEffect(() => {
    // 模块自己告诉我们图片地址（换了挂载点也不会写死）
    call('/info').then((r) => { if (r && r.imageBase) setImageBase(r.imageBase) }).catch(() => {})
  }, [])
  // ★ 自动学习条数：/learn 返回真实的学习记录（手写词典另算）
  const [learnCount, setLearnCount] = useState(null)
  const loadLearn = async () => {
    try {
      const r = await call('/learn')
      setLearnCount(r && r.ok ? (Number(r.count) || 0) : 0)
    } catch (e) { setLearnCount(0) }
  }
  useEffect(() => { loadLearn() }, [])
  // ★ WD14 交叉校验的探测结果（面板「测一下」按钮写这里）
  const [wdProbe, setWdProbe] = useState('')
  const del = async (file) => {
    if (!confirm('删掉这张画？\n' + file)) return
    try {
      const r = await call('/gallery/delete', { file })
      toast(r.message || (r.ok ? '删掉了' : '删除失败'))
      load()
    } catch (e) { toast('删不掉：' + e.message) }
  }

  // ---- 获取模型 ----
  // 用面板上「当前正在编辑」的地址 / Key 去试，不用先保存
  const [models, setModels] = useState([])
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsErr, setModelsErr] = useState('')
  const fetchModels = async () => {
    setModelsBusy(true); setModelsErr(''); setModels([])
    try {
      const r = await call('/models', { baseUrl: v('baseUrl', ''), apiKey: v('apiKey', '') })
      if (!r || r.ok === false) { setModelsErr((r && r.message) || '拉取失败'); return }
      setModels(r.models || [])
      if (!(r.models || []).length) setModelsErr('这个服务没返回任何模型，可以直接手填模型名')
    } catch (e) { setModelsErr(e.message || '拉取失败') } finally { setModelsBusy(false) }
  }

  // ---- 测试生图 ----
  // 拿面板上当前这套配置真画一张，只报成功/失败；不发 QQ、不存图库、不切备用。
  // busy 里存正在测的那个 key（'' = 主接口，'fb3' = 备用 3），按钮各自显示「测试中…」
  const [testing, setTesting] = useState('')
  const [testResult, setTestResult] = useState({})
  const doTest = async (key, payload) => {
    setTesting(key)
    setTestResult((prev) => ({ ...prev, [key]: null }))
    try {
      const r = await call('/test', payload)
      setTestResult((prev) => ({ ...prev, [key]: r || { ok: false, message: '没拿到结果' } }))
      toast((r && r.message) || (r && r.ok ? '测试成功' : '测试失败'), r && r.ok ? 'ok' : 'err')
    } catch (e) {
      setTestResult((prev) => ({ ...prev, [key]: { ok: false, message: e.message || '测试失败' } }))
      toast(e.message || '测试失败', 'err')
    } finally { setTesting('') }
  }
  /** 一行测试结果（成功绿 / 失败红），没测过就不显示。 */
  const testLine = (key) => {
    const r = testResult[key]
    if (!r) return null
    return h('div', {
      className: r.ok ? 'ab-small' : 'ab-note err',
      style: { margin: '4px 0 8px', color: r.ok ? '#2ea043' : undefined, wordBreak: 'break-all' },
    }, (r.ok ? '✔ ' : '✘ ') + String(r.message || ''))
  }

  // ---- 备用接口（按顺序试，各带各的 Key）----
  // 每条占一个固定槽位（slot 1~9），Key 存在 fallbackKeys[slot] 里：
  // 上移 / 下移只改数组顺序，槽位跟着条目走，Key 不会错位；删掉中间一条也不影响别人。
  const MAX_FB = 9
  const fallbacks = Array.isArray(v('fallbacks', [])) ? v('fallbacks', []) : []
  const fallbackKeys = (v('fallbackKeys', {}) && typeof v('fallbackKeys', {}) === 'object') ? v('fallbackKeys', {}) : {}
  const slotOf = (e, i) => {
    const n = Math.round(Number(e && e.slot) || 0)
    return n >= 1 && n <= MAX_FB ? n : Math.min(MAX_FB, i + 1)
  }
  const setFallbacks = (list) => set('fallbacks', list)
  const setOne = (i, key, val) => setFallbacks(fallbacks.map((e, j) => (j === i ? { ...(e || {}), [key]: val } : e)))
  const moveOne = (i, delta) => {
    const j = i + delta
    if (j < 0 || j >= fallbacks.length) return
    const list = fallbacks.slice()
    const t = list[i]; list[i] = list[j]; list[j] = t
    setFallbacks(list)
  }
  const setFbKey = (slot, val) => {
    // ⚠ 必须连 Set 标记一起改：插件给密码字段回传的是「空串 + xxxSet 标记」，
    // 保存后服务器把 slot 的值清空、把 slotSet 置 true。如果草稿里只改了值、
    // slotSet 还是旧的 false，那「草稿 === 基线」永远不成立 → 保存条一直亮着（2026-11-27 的 bug）。
    // 规则：填了非空 → Set 置 true；清空 → 不翻回 false（服务器那边空串 = 保留原值）。
    const next = { ...fallbackKeys, [String(slot)]: val }
    if (String(val || '').trim()) next[String(slot) + 'Set'] = true
    set('fallbackKeys', next)
  }
  const delOne = (i) => {
    // 删条目时把它的 Key 一起清掉（传 null = 明确清空），Set 标记跟着置 false
    const slot = slotOf(fallbacks[i], i)
    set('fallbackKeys', { ...fallbackKeys, [String(slot)]: null, [String(slot) + 'Set']: false })
    setFallbacks(fallbacks.filter((_, j) => j !== i))
  }
  const nextSlot = () => {
    const used = new Set(fallbacks.map((e, i) => slotOf(e, i)))
    for (let n = 1; n <= MAX_FB; n++) if (!used.has(n)) return n
    return 0
  }

  const hasOwn = Boolean(String(v('baseUrl', '')).trim() && String(v('model', '')).trim())
  const row = (label, hint, control) => h(ui.Row, { label, hint }, control)

  /**
   * 一排两个开关（小控件专用）。
   *
   * 为什么手写而不是用两个 ui.Row：ui.Row 是 flex，label 固定 200px、控件区 flex:1
   * 撑满剩余宽度。开关只有 40px 宽，于是右边留一大块空白——就是面板「偏乱、右边空旷」的来源。
   *
   * ⚠ 不能用 repeat(auto-fit, ...)：实测 1400px 下会涨到 3 列、1600px 下 4 列，
   *   每列被压窄、标签挤成两行，比原来更乱。
   * 所以这里**显式固定 2 列**，窄屏由媒体查询掉成 1 列。
   * 不需要额外 CSS 文件：判断 window 宽度就够了（面板本来就在浏览器里跑）。
   */
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 760 : false)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => setNarrow(window.innerWidth < 760)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const pair = (items) => h('div', {
    style: {
      display: 'grid',
      gridTemplateColumns: narrow ? '1fr' : `repeat(${Math.min(items.length, 2)}, minmax(0, 1fr))`,
      gap: narrow ? '8px 0' : '0 40px',
      padding: '10px 0',
      borderTop: '1px solid var(--ab-line, rgba(128,128,128,.22))',
    },
  }, items.map(([label, hint, ctl], i) => h('div', {
    key: i,
    style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, minWidth: 0 },
  },
  h('div', { style: { flex: '1 1 auto', minWidth: 0, paddingTop: 5 } },
    h('b', { style: { display: 'block', fontSize: 13 } }, label),
    hint ? h('small', { className: 'ab-muted', style: { display: 'block', fontSize: 11, lineHeight: 1.5, marginTop: 2 } }, hint) : null),
  // 控件靠自己这一列的右边：左右两列各有一个稳定的「开关列」，不会看着飘
  h('div', { style: { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 6, paddingTop: 2 } }, ctl),
  )))

  /** 小节标题（把一长串设置切成几组，看着不累）。 */
  const sect = (title, note) => h('div', { style: { margin: '18px 0 2px', paddingTop: 4 } },
    h('div', { style: { fontSize: 12, fontWeight: 600, letterSpacing: '.4px', opacity: .65 } }, title),
    note ? h('div', { className: 'ab-small ab-muted', style: { marginTop: 2 } }, note) : null)

  const inp = (key, opts = {}) => h('input', {
    className: 'ab-input',
    style: { flex: '2 1 300px' },
    value: v(key, opts.default || '') ?? '',
    placeholder: opts.placeholder || '',
    type: opts.type || 'text',
    autoComplete: opts.type === 'password' ? 'off' : undefined,
    onChange: (e) => set(key, e.target.value),
  })

  return h('div', null,
    h(ui.Card, {
      // 标题就叫「总开关」：它右上角那个开关就是模块总开关。
      // 之前标题叫「画图」、下面又有一行「总开关」，两个开关功能完全一样，
      // 看着像两回事（2026-11-29 用户指出）。现在只留标题这一个。
      title: '总开关',
      right: h(ui.Switch, { on: v('enabled', true) !== false, onChange: (val) => set('enabled', val) }),
      desc: '白名单群里发「画图 描述」直接出图，不经过人格、不花对话 token。「画图」后面要空格。',
    },
      !hasOwn ? h('div', { className: 'ab-note' }, '留空就借用「生图」页（开关互不影响）') : null,

      // ===== 开关组：小开关两两并排，右边不再留空白 =====
      // 「开画时说一句」放在这里：它是每次画图都会触发的一句话，属于最基本的开关级设置。
      sect('开关'),
      pair([
        ['开画时说一句', '留空 = 不说',
          h('input', {
            className: 'ab-input', style: { flex: '0 1 260px', minWidth: 160 },
            value: v('notice', '在画了喵') ?? '',
            placeholder: '在画了喵（留空 = 不说话）',
            onChange: (e) => set('notice', e.target.value),
          })],
        ['健康模式', v('healthMode') === true ? '画完先检测内容，违规就拦下（只检群聊）' : '画好直接发；开着多花 3~8 秒',
          h(ui.Switch, { on: v('healthMode') === true, onChange: (val) => set('healthMode', val) })],
      ]),
      pair([
        ['允许按需生成 GIF', '说「动图」才走 GIF；更慢更费额度',
          h(ui.Switch, { on: v('allowGif') === true, onChange: (val) => set('allowGif', val) })],
        ['允许参考图改画', '带图或引用图时照着原图改；出图沿用原图比例',
          h(ui.Switch, { on: v('img2img') !== false, onChange: (val) => set('img2img', val) })],
      ]),
      pair([
        ['允许私聊使用', '关掉后私聊谁都不能用（含主人）；具体谁能用看下面白名单',
          h(ui.Switch, { on: v('private', true) !== false, onChange: (val) => set('private', val) })],
        ['失败后把原因说出来', '失败时回具体原因；关掉只写日志',
          h(ui.Switch, { on: v('failNotice', true) !== false, onChange: (val) => set('failNotice', val) })],
      ]),

      // ===== 风格（放在接口前面：它决定「画成什么样」，比接口地址更常改）=====
      sect('风格'),
      row('固定风格', '加在描述前面；留空借用「生图」页', inp('stylePrompt', { placeholder: '例如：日系二次元，柔和光线' })),

      // ===== 接口 =====
      sect('接口', '留空就借用「生图」页'),
      row('服务地址', 'OpenAI 兼容，一般以 /v1 结尾；留空借用「生图」页', inp('baseUrl', { placeholder: 'https://api.example.com/v1' })),
      row('API Key', '只存本机；留空借用「生图」页', h('input', {
        className: 'ab-input', style: { flex: '2 1 300px' }, type: 'password', autoComplete: 'off',
        placeholder: d.apiKeySet ? '已保存（不改就留空）' : '留空 = 用「生图」页的',
        // 同 setFbKey：填了新 Key 要把 apiKeySet 一起置 true，否则保存后草稿和基线对不上
        value: v('apiKey', '') ?? '',
        onChange: (e) => {
          const val = e.target.value
          setSettings(val.trim() ? { apiKey: val, apiKeySet: true } : { apiKey: val })
        },
      })),
      row('模型', '画图用的模型名；留空借用「生图」页',
        h('div', { style: { flex: '2 1 300px', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
          h('input', {
            className: 'ab-input', style: { flex: '1 1 220px' }, placeholder: 'gpt-image-1',
            value: v('model', '') ?? '', onChange: (e) => set('model', e.target.value),
          }),
          h(ui.Btn, { small: true, onClick: fetchModels, disabled: modelsBusy }, modelsBusy ? '拉取中…' : '获取模型'))),
      models.length ? h('div', { style: { margin: '0 0 8px' } },
        h('div', { className: 'ab-small ab-muted', style: { marginBottom: 4 } }, '点一个直接填进「模型」：'),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
          models.map((name) => h('button', {
            key: name, type: 'button', className: 'ab-btn sm', title: name,
            onClick: () => set('model', name),
          }, name)))) : null,
      modelsErr ? h('div', { className: 'ab-note warn', style: { marginBottom: 8 } }, modelsErr) : null,
      // 主接口不提供「测试生图」：想验主接口，直接在群里发一句「画图 一只猫」就行
      // （那才是真实链路，还能顺便看「在画了喵」和出图效果）。只有备用接口需要单独测。
      pair([
        ['默认构图', '指令写 方图/竖图/横图/宽幅 可临时改', h(ui.Select, {
          value: v('shape', 'portrait'), onChange: (val) => set('shape', val),
          options: [
            { value: 'square', label: '方图 1:1' }, { value: 'portrait', label: '竖图 2:3' },
            { value: 'landscape', label: '横图 3:2' }, { value: 'wide', label: '宽幅 16:9' },
          ],
        })],
        ['同一人间隔', '防连点刷额度；0 = 不限', h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
          h('input', {
            className: 'ab-input', type: 'number', min: 0, max: 120, style: { width: 80 },
            value: v('cooldownSec', 5), onChange: (e) => set('cooldownSec', Number(e.target.value)),
          }), h('span', { className: 'ab-muted', style: { fontSize: 12 } }, '秒'))],
      ]),

      // ===== 出图行为 =====
      // 这里只管「让 AI 参与扩写」的几个开关；
      // 固定风格已移到「风格」小节、开画时说一句已移到「开关」小节（2026-11-29 用户要求）
      sect('出图行为'),

      // —— 第 1 排：扩写开关 + 扩写结果 ——
      // 这两个是一件事的两面（开不开扩写 / 扩写了要不要报出来），并排最直观。
      // 「把扩写结果发出来」只在扩写开着时才有意义，关着时该位置留空。
      v('aiExpand') === true
        ? pair([
            ['让 AI 先扩写提示词', '先扩成详细英文 tag；多花 2~5 秒，成品 tag 自动跳过',
              h(ui.Switch, { on: v('aiExpand') === true, onChange: (val) => set('aiExpand', val) })],
            ['把扩写结果发出来', '能看到实际发给模型的是什么',
              h(ui.Switch, { on: v('aiExpandNotice', true) !== false, onChange: (val) => set('aiExpandNotice', val) })],
          ])
        : pair([
            ['让 AI 先扩写提示词', '先扩成详细英文 tag；多花 2~5 秒，成品 tag 自动跳过',
              h(ui.Switch, { on: v('aiExpand') === true, onChange: (val) => set('aiExpand', val) })],
          ]),

      // —— 第 2 排：自动学习 + 搜索兜底 ——
      // 「搜索兜底」是「自动学习」的一个子选项（学不到时上哪找），紧跟它最合理。
      // 自动学习要扩写开着才启用；搜索兜底要两个都开着才有意义。
      (v('aiExpand') === true && v('aiLearn') === true)
        ? pair([
            ['自动学习角色外观', '不认识的角色自动查资料写进词典',
              h(ui.Switch, { on: v('aiLearn') === true, onChange: (val) => set('aiLearn', val) })],
            ['搜索兜底', '百科查不到时用搜索引擎（必应）',
              h(ui.Switch, { on: v('aiLearnSearch', true) !== false, onChange: (val) => set('aiLearnSearch', val) })],
          ])
        : pair([
            ['自动学习角色外观', '不认识的角色自动查资料写进词典',
              h(ui.Switch, { on: v('aiLearn') === true, onChange: (val) => set('aiLearn', val), ...(v('aiExpand') === true ? {} : { disabled: true }) })],
          ]),

      // —— 第 3 排：分析时联网 + 词典条数 ——
      // 2026-12-02：「识图」指令删了，功能并进「分析」，这个开关也改成「分析时」。
      pair([
        ['分析时联网查证', '角色认不出才联网复核；多花 10~20 秒',
          h(ui.Switch, { on: v('identifySearch') === true, onChange: (val) => set('identifySearch', val) })],
        ['词典条数', `手写 + 自动学的，最多 30 行`, h('span', { className: 'ab-small ab-muted' },
          (() => {
            const manual = String(v('aiExpandDict', '') || '').split('\n').filter(Boolean).length
            const auto = learnCount === null ? '…' : learnCount
            return manual + (learnCount === null ? '' : ' + ' + auto) + ' 条'
          })())],
      ]),

      // —— 第 4 排：分析结果自动撤回 ——
      // 2026-12-02：「识图」删了，两个撤回开关并成一个（分析现在同时回 tag 和说明）。
      row('分析结果自动撤回', '分析发出来的内容过一会儿撤掉',
        h('div', { className: 'ab-flex', style: { gap: 8, alignItems: 'center' } },
          h(ui.Switch, { on: v('analyzeRecall') === true, onChange: (val) => set('analyzeRecall', val) }),
          v('analyzeRecall') === true
            ? h('div', { className: 'ab-flex', style: { gap: 6, alignItems: 'center' } },
                h('input', {
                  className: 'ab-input', type: 'number', min: 0, max: 115, style: { width: 90 },
                  value: v('recallSec', 100),
                  onChange: (e) => set('recallSec', Math.max(0, Math.min(115, Number(e.target.value) || 0))),
                }),
                h('span', { className: 'ab-muted' }, '秒'),
                h(ui.Btn, { small: true, onClick: () => set('recallSec', 100) }, '设为 100'))
            : null)),

      // —— 第 5 排：分析时先回一句「正在识别」（2026-12-02 使用者要求）——
      // 分析要 20~40 秒，没反馈用户会以为没触发、又发一遍。
      row('分析时先说一句', '让人知道指令收到了；留空 = 不说',
        h('div', { className: 'ab-flex', style: { gap: 8, alignItems: 'center', flex: '2 1 320px' } },
          h(ui.Switch, {
            on: v('analyzeNotice') !== false,
            onChange: (val) => set('analyzeNotice', val),
          }),
          h('input', {
            className: 'ab-input', style: { flex: '1 1 200px' },
            placeholder: '正在识别，请稍等...',
            disabled: v('analyzeNotice') === false,
            value: String(v('analyzeNoticeText', '正在识别，请稍等...') ?? ''),
            onChange: (e) => set('analyzeNoticeText', e.target.value),
          }))),

      v('aiExpand') === true
        ? row('自定义词典', '一行一条「词 = 怎么理解」，优先级最高。例：大肥鱼 = 圆润可爱的女孩',
            h('textarea', {
              className: 'ab-textarea', rows: 5, style: { flex: '2 1 300px' },
              placeholder: '大肥鱼 = 圆润可爱的女孩，不是鱼\n某角色 = 官方英文名',
              value: String(v('aiExpandDict', '') || ''),
              onChange: (e) => set('aiExpandDict', e.target.value),
            }))
        : null,

      // ===== 使用范围 / 存图 =====
      sect('使用范围与存图'),
      row('允许的群号', '这些群成员都能用；留空 = 全部已允许的群', h('textarea', {
        className: 'ab-textarea', rows: 3, style: { flex: '2 1 260px' },
        placeholder: '一行一个群号，留空 = 全部',
        value: v('groups', '') ?? '', onChange: (e) => set('groups', e.target.value),
      })),
      row('允许私聊的 QQ', '留空 = 所有人（会被陌生人刷额度）；填了只认这些人和主人', h('textarea', {
        className: 'ab-textarea', rows: 3, style: { flex: '2 1 260px' },
        placeholder: '一行一个 QQ 号，留空 = 所有人',
        value: v('privateUsers', '') ?? '', onChange: (e) => set('privateUsers', e.target.value),
      })),
      row('存图目录', '留空 = imagegen/paintcmd；填绝对路径单独放', inp('dir', { placeholder: '留空，或例如 E:\\Aurabot\\imagegen-paint' })),

      // 「识图时联网查证」已经和「搜索兜底」并排放到上面了（都是联网相关），
      // 这里不再单独开一个「识图」小节（2026-11-29 使用者要求合并）。

      // ===== 指令速查（放在最后，一眼能看到全部能发什么）=====
      // 2026-11-29 使用者要求把画图所有指令都列在这个位置。
      // 格式和「今日老婆」一致：一条一行，命令和说明之间两个空格，说明尽量短。
      h('div', { style: { marginTop: 18, paddingTop: 12, borderTop: '1px solid var(--ab-line, rgba(128,128,128,.22))' } },
        h('div', { style: { fontSize: 12, fontWeight: 600, letterSpacing: '.4px', opacity: .65, marginBottom: 6 } }, '指令'),
        h('div', { className: 'ab-small', style: { lineHeight: 2, fontFamily: 'ui-monospace, Consolas, monospace' } },
          h('div', null, h('b', null, '画图 描述'), '  ', h('span', { className: 'ab-muted' }, '画一张图（带图或引用图可改画）')),
          h('div', null, h('b', null, '分析'), '  ', h('span', { className: 'ab-muted' }, '反推提示词 + 说清图里是什么')),
        ),
        h('div', { className: 'ab-small ab-muted', style: { marginTop: 6, lineHeight: 1.8 } },
          h('div', null, '「分析」必须带图，单独发不触发；后面可跟补充提问，如「分析 这是谁」。'),
          h('div', null, '「识图」已于 2026-12-02 并入「分析」，不用再单独发。'),
        ),
      ),

      // 撤回已拆成独立模块（id: recaller），这里不再有相关设置和说明（2026-11-29）
      h('div', { className: 'ab-small ab-muted', style: { marginTop: 14, lineHeight: 1.8 } },
        h('div', null, '白名单群里谁都能发；私聊看上面「允许私聊的 QQ」。'),
        h('div', null, '撤回用独立模块：发「撤」或「撤3」。'),
        h('div', null, '存图和「生图」页分开，目录在上面的「存图目录」改。'),
      ),
    ),

    // ---- WD14 交叉校验（2026-12-02 加）----
    h(ui.Card, { title: '分析精度：WD14 交叉校验', desc: '用专门的动漫图识别模型先确认事实，再让视觉模型补细节，能明显压掉「凭空编标签」' },
      row('开启交叉校验', '会多花 10~25 秒（公共算力排队）；关掉就纯靠视觉模型',
        h(ui.Switch, { on: v('wdTagger') === true, onChange: (val) => set('wdTagger', val) })),

      v('wdTagger') === true
        ? h('div', null,
            row('识别模型', 'v3 系列更新更准；老版 v2 兼容性好',
              h('select', {
                className: 'ab-input', style: { flex: '2 1 240px' },
                value: String(v('wdModel', '') || ''),
                onChange: (e) => set('wdModel', e.target.value),
              }, [
                h('option', { value: 'SmilingWolf/wd-swinv2-tagger-v3' }, 'SwinV2 v3（推荐）'),
                h('option', { value: 'SmilingWolf/wd-convnext-tagger-v3' }, 'ConvNeXt v3（细节强）'),
                h('option', { value: 'SmilingWolf/wd-vit-tagger-v3' }, 'ViT v3（轻快）'),
                h('option', { value: 'SmilingWolf/wd-v1-4-moat-tagger-v2' }, 'MoAt v2'),
                h('option', { value: 'SmilingWolf/wd-v1-4-swinv2-tagger-v2' }, 'SwinV2 v2'),
                h('option', { value: 'SmilingWolf/wd-v1-4-convnext-tagger-v2' }, 'ConvNeXt v2'),
                h('option', { value: 'SmilingWolf/wd-v1-4-convnextv2-tagger-v2' }, 'ConvNeXtV2 v2'),
                h('option', { value: 'SmilingWolf/wd-v1-4-vit-tagger-v2' }, 'ViT v2'),
              ])),
            pair([
              ['通用标签阈值', '越低标签越多、越容易误判',
                h('input', {
                  className: 'ab-input', type: 'number', min: 0, max: 1, step: 0.05, style: { width: 90 },
                  value: v('wdGeneralThreshold', 0.35),
                  onChange: (e) => set('wdGeneralThreshold', Math.max(0, Math.min(1, Number(e.target.value) || 0))),
                })],
              ['角色阈值', '越高越保守，默认 0.85',
                h('input', {
                  className: 'ab-input', type: 'number', min: 0, max: 1, step: 0.05, style: { width: 90 },
                  value: v('wdCharacterThreshold', 0.85),
                  onChange: (e) => set('wdCharacterThreshold', Math.max(0, Math.min(1, Number(e.target.value) || 0))),
                })],
            ]),
            pair([
              ['补回标签的门槛', 'WD 确认到这个分数以上的标签，模型漏了会自动补上',
                h('input', {
                  className: 'ab-input', type: 'number', min: 0, max: 1, step: 0.05, style: { width: 90 },
                  value: v('wdFactMinScore', 0.5),
                  onChange: (e) => set('wdFactMinScore', Math.max(0, Math.min(1, Number(e.target.value) || 0))),
                })],
              ['超时（秒）', '公共算力排队时可能很慢，超时就跳过校验',
                h('input', {
                  className: 'ab-input', type: 'number', min: 5, max: 120, style: { width: 90 },
                  value: Math.round((v('wdTimeoutMs', 60000) || 60000) / 1000),
                  onChange: (e) => set('wdTimeoutMs', Math.max(5, Math.min(120, Number(e.target.value) || 60)) * 1000),
                })],
            ]),
            pair([
              ['角色候选门槛', '低于这个置信度的候选不列出来（默认 0.3）',
                h('input', {
                  className: 'ab-input', type: 'number', min: 0, max: 1, step: 0.05, style: { width: 90 },
                  value: v('wdCharMinScore', 0.3),
                  onChange: (e) => set('wdCharMinScore', Math.max(0, Math.min(1, Number(e.target.value) || 0))),
                })],
              ['最多列几个角色', '一张图可能有多个人物（默认 3）',
                h('input', {
                  className: 'ab-input', type: 'number', min: 1, max: 10, step: 1, style: { width: 90 },
                  value: v('wdCharMaxCount', 3),
                  onChange: (e) => set('wdCharMaxCount', Math.max(1, Math.min(10, Number(e.target.value) || 3))),
                })],
            ]),
            row('自定义服务地址', '留空用官方 Space；自建/镜像时填这里',
              h('input', {
                className: 'ab-input', style: { flex: '2 1 300px' }, placeholder: 'https://smilingwolf-wd-tagger.hf.space',
                value: String(v('wdBase', '') || ''),
                onChange: (e) => set('wdBase', e.target.value),
              })),
            h('div', { className: 'ab-flex', style: { gap: 8, alignItems: 'center', marginTop: 8 } },
              h(ui.Btn, {
                small: true,
                onClick: async () => {
                  setWdProbe('测试中…（最长等 60 秒）')
                  try {
                    const r = await call('/wd-probe', {})
                    setWdProbe(r?.message || '没有返回')
                  } catch (e) { setWdProbe('测不通：' + String(e.message || e).slice(0, 80)) }
                },
              }, '测一下'),
              wdProbe ? h('span', { className: 'ab-small ab-muted' }, wdProbe) : null),
          )
        : null,

      h('div', { className: 'ab-small ab-muted', style: { marginTop: 10, lineHeight: 1.8 } },
        h('div', null, '它是什么：SmilingWolf 的 WD14 反推模型，专门认动漫图。'),
        h('div', null, '为什么有用：它给每个标签都带置信度，不会像视觉大模型那样「看着像就编」。'),
        h('div', null, '实测：同一张图，它会报 角色=gumi(98%)、分级=敏感，大模型则常把画风词也编出来。'),
        h('div', null, '注意：只认英文名，中文角色名（如「初音未来」）认不出，这部分靠视觉模型和联网补。'),
      ),
    ),

    // ---- 备用接口 / 自动切换 ----
    h(ui.Card, { title: '生图失败自动切换', desc: '主接口连不上或报错时按顺序换这里；一般填另一家服务商' },
      row('生图失败自动切换', '主接口连不上或报错时按顺序换；备用会收到描述和参考图',
        h(ui.Switch, { on: v('fallbackEnabled') === true, onChange: (val) => set('fallbackEnabled', val) })),
      h('div', { className: 'ab-label', style: { margin: '12px 0 8px' } }, h('b', null, '备用接口与模型（从上到下为优先级）')),
      fallbacks.length === 0 ? h(ui.Empty, { text: '还没配备用接口。点下面的「添加」加一条。' }) : null,
      fallbacks.map((e, i) => {
        const slot = slotOf(e, i)
        const keySet = Boolean((fallbackKeys[String(slot) + 'Set']) || fallbackKeys[String(slot)])
        return h('div', { key: slot, className: 'ab-note', style: { marginBottom: 8 } },
          h('div', { className: 'ab-flex', style: { gap: 6, marginBottom: 6, alignItems: 'center' } },
            h('b', null, '备用 ' + (i + 1)),
            h(ui.Btn, { small: true, disabled: i === 0, onClick: () => moveOne(i, -1) }, '上移'),
            h(ui.Btn, { small: true, disabled: i === fallbacks.length - 1, onClick: () => moveOne(i, 1) }, '下移'),
            h(ui.Btn, { small: true, onClick: () => delOne(i) }, '删除')),
          row('服务地址', '', h('input', {
            className: 'ab-input', style: { flex: '2 1 300px' }, placeholder: 'https://example.com/v1',
            value: (e && e.baseUrl) || '', onChange: (ev) => setOne(i, 'baseUrl', ev.target.value),
          })),
          row('API Key', '这家自己的 Key，只存本机', h('input', {
            className: 'ab-input', style: { flex: '2 1 300px' }, type: 'password', autoComplete: 'off',
            placeholder: keySet ? '已保存（不改就留空）' : '这家服务商的 Key',
            value: (fallbackKeys[String(slot)] || ''), onChange: (ev) => setFbKey(slot, ev.target.value),
          })),
          row('模型', '', h('input', {
            className: 'ab-input', style: { flex: '2 1 300px' }, placeholder: '模型名称',
            value: (e && e.model) || '', onChange: (ev) => setOne(i, 'model', ev.target.value),
          })),
          // 单独测这一条备用（用它自己的地址 / Key / 模型）
          h('div', { className: 'ab-flex', style: { gap: 8, marginTop: 4 } },
            h(ui.Btn, {
              small: true,
              disabled: testing === 'fb' + slot,
              onClick: () => doTest('fb' + slot, {
                slot,
                fbBaseUrl: (e && e.baseUrl) || '',
                fbModel: (e && e.model) || '',
                fbApiKey: fallbackKeys[String(slot)] || '',
              }),
            }, testing === 'fb' + slot ? '测试中…' : '测试生图')),
          testLine('fb' + slot))
      }),
      h(ui.Btn, {
        small: true,
        onClick: () => {
          if (fallbacks.length >= MAX_FB) { toast('最多 ' + MAX_FB + ' 个备用接口', 'err'); return }
          const slot = nextSlot()
          if (!slot) { toast('槽位用完了，先删一个', 'err'); return }
          setFallbacks([...fallbacks, { slot, baseUrl: '', model: '' }])
        },
      }, '＋ 添加备用接口 / 模型'),
      h('div', { className: 'ab-small ab-muted', style: { marginTop: 8 } },
        '填这家的地址 / Key / 模型（不能用主接口那把 Key）'),
      (!hasOwn && v('fallbackEnabled') === true)
        ? h('div', { className: 'ab-note warn', style: { marginTop: 8 } }, '主接口留空时先借用「生图」页，再走下面的备用。') : null,
    ),

    h(ui.Card, {
      title: '画图的作品' + (gal ? '（显示最近 ' + gal.items.length + ' 张 / 共 ' + gal.total + ' 张）' : ''),
      desc: '用「画图 …」指令画出来的图都存在本机，不会自动删。',
      right: h('div', null,
        h(ui.Btn, { small: true, onClick: load }, '刷新'),
        h(ui.Btn, { small: true, onClick: async () => { try { const r = await call('/open-folder'); toast(r.message || '打开了') } catch (e) { toast('打不开文件夹') } } }, '打开文件夹')),
    },
      row('面板显示最近', '最多 50 张；只影响显示', h('input', {
        className: 'ab-input', type: 'number', min: 1, max: 50, style: { width: 90 },
        value: v('galleryShown', 20),
        onChange: (e) => set('galleryShown', Math.min(50, Math.max(1, Number(e.target.value) || 20))),
      })),
      gal && gal.dir ? h('div', { className: 'ab-small ab-muted', style: { margin: '4px 0 8px', wordBreak: 'break-all' } }, '存图目录：' + gal.dir) : null,
      !gal ? h(ui.Empty, { text: '加载中…' })
        : gal.items.length === 0 ? h(ui.Empty, { icon: '🎨', text: '还没画过。去白名单群里说一句「画图 白发红瞳美少女」试试。' })
          : h('div', { className: 'ab-shots' }, gal.items.map((it) => h('div', { key: it.file, className: 'ab-shot' },
            h('a', { href: imageBase + '?file=' + encodeURIComponent(it.file), target: '_blank', rel: 'noreferrer' },
              h('img', { src: imageBase + '?file=' + encodeURIComponent(it.file), alt: it.prompt || '画作', loading: 'lazy' })),
            h('div', { className: 'cap', title: it.prompt }, (it.prompt ? '「' + it.prompt + '」' : '画作')),
            h('button', { type: 'button', className: 'ab-btn sm danger x', title: '删除', onClick: () => del(it.file) }, '✕'),
          ))),
    ),
  )
}
