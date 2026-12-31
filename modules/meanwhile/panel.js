// Meanwhile 设置面板
const transport=call
let boundSave=''
const profileCall=async(path,body)=>{
  const r=await transport(path,body&&boundSave?{...body,_profile:boundSave}:body)
  if((path==='/state'||path==='/body/state')&&r?.profileId){
    if(boundSave&&r.profileId!==boundSave)throw Error('人格已切换，请关闭并重新打开面板。旧面板的写入已锁定。')
    boundSave=r.profileId
  }
  if(path==='/profiles'&&body?.action==='restore'&&(r?.ok||r?.rolledBack))boundSave=r.id
  return r
}
const BodyPanel=((call)=>{
const { useState, useEffect } = React
const { Card, Btn, Switch, Row, Select, Range, Empty } = ui

const MODULE_DESC =
  '让你的bot拥有真人一般的作息和生理状态！目前支持：任意昼夜作息睡眠与AI动态做梦、暂离/睡眠外发延迟排队补发、一日三餐饥饿与自主加餐、喝水与上厕所暂离、洗澡吹头发、28天生理周期（痛经怕冷与投喂哄人互动），以及全自动自主/日常自主/被动听令三模式。'

const PANEL_TABS = [
  { id: 'status', label: '📊 状态与互动' },
  { id: 'mode', label: '⚙️ 模式与防打扰' },
  { id: 'diet', label: '🍚 饮食与洗漱' },
  { id: 'sleep', label: '🌙 睡眠与做梦' },
  { id: 'period', label: '🌸 生理周期' },
  { id: 'debug', label: '🧪 调值与调试' },
]

function Bar({ label, rightText, percent, tone }) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)))
  const fill=({warn:'#e07a5f',danger:'#d9534f',pink:'#d96b98',blue:'#5b8def'})[tone]||'#4aa376'
  return h(
    'div',
    { style: { marginBottom: 10 } },
    h(
      'div',
      { className: 'ab-flex', style: { marginBottom: 4, fontSize: 13 } },
      h('b', null, label),
      h('div', { className: 'ab-spacer' }),
      h('span', { className: 'ab-small ab-muted' }, rightText)
    ),
    h(
      'div',
      {style:{height:8,borderRadius:99,background:'rgba(128,128,128,0.16)',overflow:'hidden',},},
      h('div',{style:{width:pct + '%',height:'100%',borderRadius:99,background:fill,transition:'width .25s ease',},})
    )
  )
}

// 设置允许暂时留空，实时调值则始终限制在有效范围内。
function NumControl({value,min,max,step=1,onChange,suffix='',fallback,editable=false}){
  const valid=Number.isFinite(Number(value))
  const num=valid?Number(value):min
  const slider=editable&&(!valid||value==='')?fallback:num
  function change(e){
    const raw=e.target.value
    if(editable)return onChange(raw===''?'':Number(raw))
    if(raw!==''&&Number.isFinite(Number(raw)))onChange(Math.max(min,Math.min(max,Number(raw))))
  }
  return h('div',{className:'ab-flex',style:{gap:8,alignItems:'center',width:'100%',maxWidth:320}},
    Range?h('div',{style:{flex:1,minWidth:120}},h(Range,{value:slider,min,max,step,onChange:v=>onChange(Number(v)),fmt:v=>v+suffix})):null,
    h('input',{type:'number',className:editable?'ab-input sm':'ab-input',
      style:{width:editable?76:72,textAlign:'center'},min,max,step,value:editable?(value??''):num,onChange:change}))
}
const CfgNum=({unit='',...props})=>h(NumControl,{...props,editable:true,suffix:unit})

const boxStyle = {padding:'10px 12px',borderRadius:8,border:'1px solid rgba(128,128,128,0.2)',background:'rgba(128,128,128,0.05)',marginBottom:10,}

const preStyle = {
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  fontSize: 12,
  lineHeight: 1.55,
  margin: '6px 0 0 0',
  padding: '8px 10px',
  borderRadius: 6,
  background: 'rgba(128,128,128,0.08)',
}

return function RealLifePanel({ periodLocked, settings = {}, draftSettings, setSettings, save, toast, reload }) {
  const [snap, setSnap] = useState(null)
  const [activeTab, setActiveTab] = useState('status')
  const [localCfgPatch, setLocalCfgPatch] = useState({})
  const [draftPatch, setDraftPatch] = useState({})
  const [notifyOwner, setNotifyOwner] = useState(false)
  const [foodName, setFoodName] = useState('')
  const [foodTemp, setFoodTemp] = useState('')
  const [foodPortion, setFoodPortion] = useState('full')
  const [showPreview, setShowPreview] = useState(true)

  const savedCfg = settings || {}
  const curCfg = draftSettings
    ? { ...settings, ...draftSettings }
    : { ...savedCfg, ...localCfgPatch }
  const hasCfgDirty = JSON.stringify(curCfg) !== JSON.stringify(savedCfg)

  const putCfg = (patch) => {
    if (typeof setSettings === 'function') {
      setSettings(patch)
    } else {
      setLocalCfgPatch((prev) => ({ ...prev, ...patch }))
    }
  }

  const saveCfgNow = async () => {
    if (!save) return
    await save(curCfg)
    setLocalCfgPatch({})
    load()
  }

  const resetCfgDraft = () => {
    if (typeof setSettings === 'function') {
      setSettings(savedCfg)
    } else {
      setLocalCfgPatch({})
    }
  }

  const toggleMaster = async (nextOn) => {
    putCfg({ enabled: nextOn })
    if (save) {
      await save({ ...curCfg, enabled: nextOn })
      setLocalCfgPatch({})
      load()
    }
  }

  const patchField = (key, val) => setDraftPatch((prev) => ({ ...prev, [key]: val }))
  const dirtyCount = Object.keys(draftPatch).length

  const safeCall = async (path, body) => {
    try {
      return await call(path, body)
    } catch (err) {
      toast(err?.message || '请求失败，请稍后再试', 'err')
      return null
    }
  }

  const load = async () => {
    try {
      const r = await call('/state',{})
      if (r && r.state) setSnap(r.state)
    } catch (e) {
      // 静默容错，避免切页瞬态弹错
    }
  }

  useEffect(() => {
    load()
    const timer = setInterval(load, 10_000)
    return () => clearInterval(timer)
  }, [])

  const doFeed = async (item, temp = '', portion = 'full') => {
    const name = String(item || '').trim()
    if (!name) return toast('先填一个食物或饮品名字', 'err')
    const r = await safeCall('/feed', { item: name, temp, portion, notifyOwner })
    if (!r) return
    if (r?.state) setSnap(r.state)
    if (r?.coldTriggered) {
      toast(`她正生理期，吃了冰凉的「${r.item}」小腹抽痛加重了！`, 'err')
    } else if (r?.warmComforted) {
      toast(`喂了热乎的「${r.item}」，她肚子舒服多了`, 'ok')
    } else {
      toast(`已投喂${r?.portionLabel || ''}「${r?.item || name}」`, 'ok')
    }
  }

  const doCare = async (method) => {
    const r = await safeCall('/care', { method, notifyOwner })
    if (!r) return
    if (r?.state) setSnap(r.state)
    toast(`已照顾「${r?.label || method}」，不适度 ${r?.beforeDiscomfort}→${r?.afterDiscomfort}`, 'ok')
  }

  const doScenario = async (preset) => {
    const r = await safeCall('/scenario', { preset })
    if (!r) return
    if (r?.state) setSnap(r.state)
    if (r?.anchorToSave && reload) reload()
    toast(r?.message || '已切换场景', 'ok')
  }

  const doGenerateDream = async () => {
    const r = await safeCall('/dream', {})
    if (!r) return
    if (r?.state) setSnap(r.state)
    toast(r?.message || '已生成新梦境', r?.ok ? 'ok' : 'err')
  }

  const sleepNow = async kind=>{
    const r=await safeCall('/sleep-now',{kind})
    if(!r)return
    if(r.state)setSnap(r.state)
    toast(r.message,r.ok?'ok':'err')
  }
  const doSettle = async () => {
    const r = await safeCall('/settle', {})
    if (!r) return
    if (r?.state) setSnap(r.state)
    setDraftPatch({})
    toast(r?.message || '已结算', 'ok')
  }

  const doFlushOutbound = async () => {
    const r = await safeCall('/outbound/flush', {})
    if (!r) return
    if (r?.state) setSnap(r.state)
    toast(r?.message || '已补发暂存外发', r?.ok ? 'ok' : 'err')
  }

  const doClearOutbound = async () => {
    const r = await safeCall('/outbound/clear', {})
    if (!r) return
    if (r?.state) setSnap(r.state)
    toast(r?.message || '已清空暂存外发', 'ok')
  }

  const saveManual = async () => {
    if (!dirtyCount) return toast('还没有改动任何数值', 'err')
    const r = await safeCall('/update', draftPatch)
    if (!r) return
    if (r?.state) setSnap(r.state)
    setDraftPatch({})
    if (r?.anchorToSave && reload) reload()
    toast(r?.message || '数值已保存生效', 'ok')
  }

  const quickUpdate = async (patch, okMsg) => {
    const r = await safeCall('/update', patch)
    if (!r) return
    if (r?.state) setSnap(r.state)
    setDraftPatch((prev) => {
      const next = { ...prev }
      for (const k of Object.keys(patch)) delete next[k]
      return next
    })
    toast(r?.message || okMsg || '已更新', 'ok')
  }

  const renderSaveHint = () =>
    hasCfgDirty
      ? h(
          'div',
          {className:'ab-flex',style:{marginTop:10,paddingTop:10,borderTop:'1px solid rgba(128,128,128,0.15)',gap:8,flexWrap:'wrap',},},
          h('span', { className: 'ab-small', style: { color: 'var(--ab-warn, #e07a5f)' } }, '● 当前分类有未保存的设置改动'),
          h('div', { className: 'ab-spacer' }),
          h(Btn, { small: true, kind: 'ghost', onClick: resetCfgDraft }, '撤销改动'),
          save ? h(Btn, { small: true, kind: 'primary', onClick: saveCfgNow }, '💾 保存设置') : null
        )
      : h('div', { className: 'ab-small ab-muted', style: { marginTop: 8 } }, '提示：修改后点「保存设置」（或按 Ctrl+S）即可即时热生效，无需重启。')

  // ---------------- 分类 1：状态与互动 ----------------
  const actions=(fn,list)=>list.map(([label,...args])=>
    h(Btn,{key:label,small:true,onClick:()=>fn(...args)},label))
  const renderStatusTab = () => {
    if (!snap) return h(Empty, { icon: '⏳', text: '正在读取她的身体状态…' })

    const cyc = snap.cycle || {}
    const mealQuota = snap.mealQuota || { used: 0, max: 3, remaining: 3 }
    const activeLocks = snap.activeLocks || []
    const queuedTotal = (snap.awayQueue?.length || 0) + (snap.missedWhileAsleep?.length || 0)

    const meters=[
      {key:'dietEnabled',label:`🍚 饱食度（${snap.hungerLabel}）`,percent:snap.satiety,tone:snap.hunger >= 75 ? 'danger' : snap.hunger >= 55 ? 'warn' : 'ok',
        rightText:()=>`饱食 ${snap.satiety}% | 饥饿 ${snap.hunger}/100 | 今日正餐配额 ${mealQuota.used}/${mealQuota.max} 顿 | 饭点 ${snap.mealsSchedule.breakfast}/${snap.mealsSchedule.lunch}/${snap.mealsSchedule.dinner}`,
        off:'🍚 饮食与饥饿已关闭（可在「🍚 饮食与洗漱」分类中开启）'},
      {key:'energyEnabled',label:'⚡ 精力值',percent:snap.energy,tone:snap.energy <= 22 ? 'danger' : snap.energy <= 40 ? 'warn' : 'blue',
        rightText:()=>`${snap.energy}/100` + (snap.sleep ? ` | 预计 ${snap.sleep.plannedWakeHm} 起床` : ''),
        off:snap.sleepEnabled !== false
                ? `🌙 定时作息睡眠：${snap.sleepSchedule?.sleepAt || '01:00'}~${snap.sleepSchedule?.wakeAt || '09:00'}（精力条已关闭，仅按作息表入睡）`
                : '🌙 睡眠与精力系统已关闭（可在「🌙 睡眠与做梦」分类中开启）'},
      {key:'bathroomEnabled',label:'💧 水分与膀胱充盈',percent:snap.bladder,tone:snap.bladder >= 80 ? 'warn' : 'blue',
        rightText:()=>`${snap.bladder}/100（≥82 会去洗手间）` +
                (snap.showerEnabled !== false ? ` | 今日洗澡：${snap.showeredToday ? '已洗完' : '计划 ' + snap.showerSchedule}` : ''),
        off:snap.showerEnabled !== false
                ? `🚿 今日洗澡：${snap.showeredToday ? '已洗完' : '计划 ' + snap.showerSchedule}（上厕所系统已关闭）`
                : '💧 如厕与洗澡暂离已关闭（可在「🍚 饮食与洗漱」分类中开启）'},
    ].map(({key,off,rightText,...props})=>snap[key]===false
      ?h('div',{key,className:'ab-small ab-muted',style:{marginBottom:8}},off)
      :h('div',{key},h(Bar,{...props,rightText:rightText()}),
        key==='dietEnabled'&&snap.cravings?.length>0&&
          h('div',{className:'ab-small ab-muted',style:{marginTop:-4,marginBottom:8}},'😋 此刻嘴馋：'+snap.cravings.join('、'))))
    const modeBadge =
      snap.mode === 'away' && snap.away
        ? `🚪 ${snap.away.label}（剩 ${snap.away.remainMin} 分钟）`
        : snap.mode === 'asleep' && snap.sleep
          ? `🌙 ${snap.sleep.stage?.label || '睡眠中'}（叫醒率 ${Math.round((snap.sleep.stage?.wakeChance || 0) * 100)}%）`
          : snap.groggyRemainMin > 0
            ? `😪 刚被吵醒迷糊中（${snap.groggyRemainMin}m）`
            : snap.afterglowRemainMin > 0
              ? '✨ 刚洗完澡香香松弛中'
              : '🟢 在线清醒'

    const autoModeLabel =
      snap.autonomyMode === 'free'
        ? '🤖 全自动自主模式'
        : snap.autonomyMode === 'passive'
          ? '🐾 被动听令模式'
          : '🏠 日常自主模式'

    return h(
      'div',
      { className: 'ab-grid' },
      h(
        Card,
        {
          title: '📊 此刻的身体与作息',
          desc: `${snap.wallClock} | ${autoModeLabel}${snap.autonomyMode !== 'free' && snap.ownerChatting ? '（💬 热聊陪伴保护中）' : ''} | ${snap.groupEnabled ? '👥 群聊已启用' : '🔒 仅私聊生效'} | 睡眠 ${snap.sleepSchedule?.sleepAt || '01:00'}~${snap.sleepSchedule?.wakeAt || '09:00'}`,
          right: h(
            'div',
            { className: 'ab-flex', style: { gap: 6, flexWrap: 'wrap' } },
            h('span', { className: 'ab-badge mine' }, modeBadge),
            h(Btn,{small:true,kind:'ghost',onClick:()=>sleepNow('nap')},'小睡'),
            h(Btn,{small:true,onClick:()=>sleepNow('night')},'正式就寝'),
            h(Btn, { small: true, kind: 'ghost', onClick: load }, '刷新')
          ),
        },
        activeLocks.length
          ? h(
              'div',
              { style: boxStyle },
              h(
                'div',
                { className: 'ab-flex', style: { gap: 8, flexWrap: 'wrap' } },
                h(
                  'span',
                  { style: { fontSize: 13 } },
                  '🔒 主人禁令生效中：' + activeLocks.map((l) => l.label + (l.remainMin ? `（剩 ${l.remainMin}m）` : '')).join(' · ')
                ),
                h('div', { className: 'ab-spacer' }),
                h(Btn, { small: true, onClick: () => quickUpdate({ clearLocks: true }, '已解除全部禁令') }, '🔓 一键解除全部禁令')
              )
            )
          : null,
        snap.mode !== 'awake' || snap.pendingAway || snap.pendingSleep || queuedTotal > 0 || (snap.outboundQueueCount || 0) > 0
          ? h(
              'div',
              { style: boxStyle },
              h(
                'div',
                { className: 'ab-flex', style: { gap: 8, flexWrap: 'wrap' } },
                h(
                  'span',
                  { style: { fontSize: 13 } },
                  (snap.mode === 'away'
                    ? `正在「${snap.away?.label}」，暂存私聊 ${snap.awayQueue.length} 条（连发 ${snap.forceReplyCount || 4} 条自动强制中断秒回）`
                    : snap.mode === 'asleep'
                      ? `正在睡觉（预计 ${snap.sleep?.plannedWakeHm} 醒），未读消息 ${snap.missedWhileAsleep.length} 条`
                      : snap.pendingSleep
                        ? `已挂起动作：回完晚安/午安后将进入「${snap.pendingSleep.label}」`
                        : snap.pendingAway
                          ? `已挂起动作：回完当前私聊后将「${snap.pendingAway?.label}」`
                          : '当前已清醒') +
                    ((snap.outboundQueueCount || 0) > 0 ? ` | 📦 待补发外发 ${snap.outboundQueueCount} 条` : '')
                ),
                h('div', { className: 'ab-spacer' }),
                snap.mode === 'awake' && !snap.pendingAway && !snap.pendingSleep && (snap.outboundQueueCount || 0) > 0
                  ? h(Btn, { small: true, kind: 'primary', onClick: doFlushOutbound }, '📤 立即补发外发')
                  : h(Btn, { small: true, kind: 'primary', onClick: doSettle }, '⚡ 立即归来 / 叫醒并结算回复'),
                (snap.outboundQueueCount || 0) > 0
                  ? h(Btn, { small: true, kind: 'ghost', onClick: doClearOutbound }, '清空外发队列')
                  : null
              )
            )
          : null,
        ...meters,
        cyc.enabled
          ? h(
              'div',
              { style: { marginTop: 6 } },
              h(Bar, {
                label: `🌸 生理周期：${cyc.phaseName}`,
                rightText: `第 ${cyc.dayOfCycle}/${cyc.cycleLength} 天 · 身体不适度 ${cyc.discomfort}/100`,
                percent: cyc.discomfort,
                tone: cyc.discomfort >= 58 ? 'danger' : cyc.discomfort >= 25 ? 'pink' : 'ok',
              }),
              cyc.coldPenalty
                ? h('div', { className: 'ab-note err', style: { marginTop: 6 } }, `🧊 贪凉惩罚生效中：刚碰了冰凉的「${cyc.coldPenalty.item}」，小腹抽痛 +${cyc.coldPenalty.delta}`)
                : null,
              cyc.activeBuffs?.length
                ? h(
                    'div',
                    { className: 'ab-small', style: { marginTop: 4 } },
                    '💝 生效中的照顾：' + cyc.activeBuffs.map((b) => `${b.label}（-${b.relief}，剩 ${b.remainMin} 分钟）`).join(' · ')
                  )
                : null
            )
          : h('div', { className: 'ab-small ab-muted' }, '🌸 生理周期已关闭（可在「🌸 生理周期」分类中开启）')
      ),

      h(
        Card,
        {title:'🍵 投喂与贴心照顾',desc:'直接点按钮喂她吃喝或在她生理期难受时哄她；经期点冰饮会触发肚子疼反应。',},
        h(
          Row,
          { label: '投喂/照顾后让她在 QQ 私聊回话', hint: '打开后，在面板点投喂或照顾，她会直接在私聊对你说一句反应（需总开关开启且填了主人 QQ）' },
          h(Switch, { on: notifyOwner, onChange: setNotifyOwner })
        ),
        h('div', { className: 'ab-small ab-muted', style: { margin: '8px 0 6px' } }, '快捷投喂：'),
        h(
          'div',
          { className: 'ab-flex', style: { gap: 6, flexWrap: 'wrap', marginBottom: 10 } },
          ...actions(doFeed,[
            ['🍵 热红糖姜茶','红糖姜茶', 'warm', 'full'],
            ['🥛 温牛奶','温牛奶', 'warm', 'half'],
            ['🍜 番茄牛腩面','番茄牛腩面', 'warm', 'full'],
            ['🍰 草莓小蛋糕','草莓小蛋糕', 'normal', 'half'],
            ['🧊 冰奶茶（经期慎点）','冰奶茶', 'cold', 'full'],
            ['🍦 冰淇淋','抹茶冰淇淋', 'cold', 'half'],
          ])
        ),
        h(
          'div',
          { className: 'ab-flex', style: { gap: 6, flexWrap: 'wrap', marginBottom: 12 } },
          h('input', {
            className: 'ab-input',
            style: { flex: '1 1 150px', minWidth: 140 },
            placeholder: '手填食物或饮品，如 鲜虾小馄饨',
            value: foodName,
            onChange: (e) => setFoodName(e.target.value),
          }),
          Select
            ? h(Select, {
                value: foodTemp,
                width: 110,
                onChange: setFoodTemp,
                options: [{value:'',label:'自动识温'},{value:'warm',label:'热乎的'},{value:'normal',label:'常温'},{value:'cold',label:'冰凉的'},],
              })
            : null,
          Select
            ? h(Select, {
                value: foodPortion,
                width: 100,
                onChange: setFoodPortion,
                options: [{value:'small',label:'一小口'},{value:'half',label:'半份'},{value:'full',label:'一份'},{value:'feast',label:'管饱'},],
              })
            : null,
          h(
            Btn,
            {
              small: true,
              kind: 'primary',
              onClick: () => {
                doFeed(foodName, foodTemp, foodPortion)
                setFoodName('')
              },
            },
            '喂她吃'
          )
        ),
        h('div', { className: 'ab-small ab-muted', style: { margin: '6px 0' } }, '生理期 / 身体不适照顾：'),
        h(
          'div',
          { className: 'ab-flex', style: { gap: 6, flexWrap: 'wrap' } },
          ...actions(doCare,[
            ['🔥 贴暖宝宝 (-26)','暖宝宝'],
            ['🤲 揉肚子抱抱 (-16)','揉揉肚子抱抱'],
            ['💊 喂布洛芬 (-46)','布洛芬止痛药'],
            ['🫖 递温热水 (-10)','温热水'],
            ['🛌 裹被子休息 (-12)','裹好被子歇会儿'],
          ])
        )
      )
    )
  }

  // ---------------- 分类 2：模式与防打扰 ----------------
  const bindCfg=key=>v=>putCfg({[key]:v})
  const toggle=(key,label,hint,on=!!curCfg[key])=>
    h(Row,{label,hint},h(Switch,{on,onChange:bindCfg(key)}))
  const numberRow=(key,label,hint,fallback,min,max,unit,step=1)=>
    h(Row,{label,hint},h(CfgNum,{value:curCfg[key],fallback,min,max,unit,step,onChange:bindCfg(key)}))

  const renderModeTab = () =>
    h(
      Card,
      {title:'生活模式与聊天防打扰规则',desc:'控制她平时如何自理、是否在群聊生效、跟主人聊天时如何暂缓离开，以及急事连发几条强制秒回。',},
      h(Row,{label:'投喂称呼关键词',hint:'群聊和白名单私聊自动识别当前人格卡名称。其他称呼用 / 分隔，留空可取消额外称呼。关键词只用于触发 AI 自动判断，不会直接触发投喂。'},
        h('input',{type:'text',className:'ab-input',maxLength:256,value:curCfg.feedAliases??'',placeholder:'大肥鱼/肥鱼/小鲸鱼/鲸鱼/鱼鱼',onChange:e=>putCfg({feedAliases:e.target.value})})),
      toggle('groupEnabled','在群聊中也启用','暂离和睡眠时群聊静默，群内 @ 不唤醒。群聊场景关闭时仍同步作息，但不注入上下文和工具。'),
      curCfg.groupEnabled&&toggle('groupRead','群聊现场阅读','仅清醒时开放已登录且在生活活动中启用的平台。选一篇读正文并返回摘要，不消耗自主生活额度。'),
      curCfg.groupEnabled&&curCfg.groupRead&&Object.entries({tieba:'贴吧',zhihu:'知乎',xhs:'小红书'}).map(([site,name])=>h(Row,{key:'groupRead_'+site,label:'群聊 · '+name},h(Switch,{on:!!curCfg['groupRead_'+site],onChange:v=>putCfg({['groupRead_'+site]:v})}))),
      curCfg.groupEnabled&&curCfg.groupRead&&h(Row,{label:'每群阅读冷却',hint:'三个平台共用，成功读取后计时。查询清单不限次。'},h(NumControl,{value:curCfg.groupReadMinutes,min:1,max:1440,suffix:'分钟',onChange:v=>putCfg({groupReadMinutes:v})})),
      curCfg.groupEnabled&&toggle('groupTopics','群聊生活话题','需要开启生活回忆和对应群聊场景。提供活动类别、进度和允许发到本群的作品片段。同人限来源群。'),
      curCfg.groupEnabled&&toggle('groupFeed','允许群友投喂','需要开启饮食与对应群聊场景。只接受一个人明确送出的一小份食物。'),
      curCfg.groupEnabled&&curCfg.groupFeed&&h(Row,{label:'个人冷却（跨群）'},h(NumControl,{value:curCfg.groupCooldown,min:1,max:1440,suffix:'分钟',onChange:v=>putCfg({groupCooldown:v})})),
      curCfg.groupEnabled&&curCfg.groupFeed&&h(Row,{label:'每群每日上限',hint:'按生理模块的时区重置。'},h(NumControl,{value:curCfg.groupLimit,min:1,max:30,suffix:'次',onChange:v=>putCfg({groupLimit:v})})),
      toggle('friendEnabled','白名单私聊同步作息','仅限 AuraBot 私聊白名单中的非主人好友。暂离或睡眠时留待归来回复，好友不能唤醒。关闭后同时停用该场景的阅读、话题和投喂。'),
      curCfg.friendEnabled&&toggle('friendRead','白名单私聊现场阅读','仅清醒时开放已登录且在生活活动中启用的平台。选一篇读正文并返回摘要，不消耗自主生活额度。'),
      curCfg.friendEnabled&&curCfg.friendRead&&Object.entries({tieba:'贴吧',zhihu:'知乎',xhs:'小红书'}).map(([site,name])=>h(Row,{key:'friendRead_'+site,label:'白名单私聊 · '+name},h(Switch,{on:!!curCfg['friendRead_'+site],onChange:v=>putCfg({['friendRead_'+site]:v})}))),
      curCfg.friendEnabled&&curCfg.friendRead&&h(Row,{label:'每位好友阅读冷却',hint:'三个平台共用，成功读取后计时。查询清单不限次。'},h(NumControl,{value:curCfg.friendReadMinutes,min:1,max:1440,suffix:'分钟',onChange:v=>putCfg({friendReadMinutes:v})})),
      curCfg.friendEnabled&&toggle('friendTopics','白名单私聊生活话题','需要开启生活回忆和白名单私聊场景。提供活动类别、进度和已授权公开的原创片段，不含同人或私人阅读记录。'),
      curCfg.friendEnabled&&toggle('friendFeed','允许白名单好友投喂','需要开启饮食与白名单私聊场景。只接受一个人明确送出的一小份食物。'),
      curCfg.friendEnabled&&curCfg.friendFeed&&h(Row,{label:'好友投喂冷却（独立于群聊）'},h(NumControl,{value:curCfg.friendCooldown,min:1,max:1440,suffix:'分钟',onChange:v=>putCfg({friendCooldown:v})})),
      curCfg.friendEnabled&&curCfg.friendFeed&&h(Row,{label:'每位好友每日私聊上限',hint:'按生理模块的时区重置。'},h(NumControl,{value:curCfg.friendLimit,min:1,max:30,suffix:'次',onChange:v=>putCfg({friendLimit:v})})),
      h(
        Row,
        {label:'生活自主模式',hint:'全自动：吃喝拉撒睡与加餐全由她自己决定，聊着天也只打声招呼就去，仅尊重你明确下令禁止；日常：闲时自理、聊时请示；被动：全程等批准或投喂',},
        Select
          ? h(Select, {
              value: curCfg.autonomyMode || 'free',
              onChange: (v) => putCfg({ autonomyMode: v }),
              options: [
                { value: 'free', label: '全自动自主模式（想干嘛就干嘛 · 仅尊重显式禁令）' },
                { value: 'daily', label: '日常自主模式（闲时自理 · 聊天请示）' },
                { value: 'passive', label: '被动听令模式（全程听令请示 / 投喂养成）' },
              ],
            })
          : null
      ),
      toggle('replyMissed','回来后补回私聊来信','默认开启。只合并回复暂离或睡眠期间主人和已开放白名单的真实私聊，独立于生理主动私聊。关闭后不再发起补回。'),
      h(
        Row,
        {label:'暂离 / 睡眠期间的主动外发',hint:'控制暂离或睡觉时拦下的其他模块外发（如 RSS、B站/小黑盒分享、目的引擎搭话）：排队保留原始消息段并在醒来/回来后按顺序补发，或直接丢弃。切换为丢弃将立即清空当前待发队列，已交给宿主的消息无法撤回。',},
        Select
          ? h(Select, {
              value: curCfg.awayOutboundMode || 'queue',
              onChange: (v) => putCfg({ awayOutboundMode: v }),
              options: [{value:'queue',label:'排队后补发（醒来/回来后按序补发，不丢分享，推荐）'},{value:'drop',label:'直接丢弃（静默拦截不补发）'},],
            })
          : null
      ),
      numberRow('outboundQueueMax','暂存外发队列上限','暂离或睡眠期间最多排队的条数（默认 10 条）；超出上限时自动丢弃最旧一条并记录日志',10,1,100,' 条'),
      h('h4',null,'发言保护'),
      ...[
        ['proactiveGapMin','主动发言共享冷却','生活分享、归来续聊、晚安和生理提醒共用。即使超时也冷却，期间跳过，不积压。正常回复和未读合并回复不受影响。',10,1440,' 分钟'],
        ['replayBatch','每批最多补发','每批结束后至少间隔 60 秒，剩余消息等心跳继续处理。手动补发也遵守限制。',2,10,' 条'],
        ['replayMinSec','补发最短间隔','上一条发送完成后再随机等待，遇到拒绝或异常立即停止本批。',10,60,' 秒'],
        ['replayMaxSec','补发最长间隔','若小于最短间隔，按最短间隔执行。仅影响暂存外发队列。',20,60,' 秒']
      ].map(([key,label,hint,fallback,max,unit])=>h(Row,{key,label,hint},h(CfgNum,{value:curCfg[key],fallback,min:1,max,unit,onChange:v=>putCfg({[key]:v})}))),
      toggle('awayReturnEnabled','暂离自然结束后主动续聊','此子项默认开启，需先允许生理事件主动私聊。她自然结束暂离时，如果离开前刚聊过天，会顺着旧话题主动补一句；不占目的引擎每日次数。手动急召/叫停、被消息叫醒不触发；同一聊天有暂存消息待补发时本次跳过'),
      toggle('awayReturnOwner','续聊对象：主人私聊','仅主人私聊（主人无需列入白名单）；启用上面的「主动续聊」后生效',curCfg.awayReturnOwner !== false),
      toggle('awayReturnWhitelist','续聊对象：私聊白名单好友','仅 AuraBot 私聊白名单（allow.private）里的好友；不含群聊。启用上面的「主动续聊」后生效',curCfg.awayReturnWhitelist !== false),
      numberRow('awayReturnWindowMin','续聊回看时长','暂离触发前回看多少分钟内的真实聊天流水；这段时间内同一聊天里双方至少各有一条消息才算有对话（默认 5 分钟）',5,1,60,' 分钟'),
      numberRow('chatIdleMinutes','聊天陪伴保护时长','跟主人私聊后的这段时间内不会后台静默切走洗澡/上厕所/静默入睡；全自动模式下若开启「睡前主动道晚安」，到点停聊满 3 分钟会先主动道晚安再睡',15,3,120,' 分钟'),
      numberRow('forceReplyCount','暂离 / 睡眠强召回消息条数','她上厕所、洗澡或睡觉时，主人连发达到该条数（默认 4 条）或发「快回我/急事」，立即中断暂离强制秒回',4,1,20,' 条'),
      h(
        Row,
        {label:'心跳巡检间隔',hint:'默认 30 秒。只影响暂离归来与状态检查精度，不改变变饿速度，平时零 Token 消耗',},
        h(CfgNum,{value:curCfg.heartbeatSec,fallback:30,min:5,max:300,step:5,unit:' 秒',onChange:(v) => putCfg({heartbeatSec:v}),})
      ),
      h(
        Row,
        {label:'作息时区',hint:'默认 Asia/Shanghai（北京时间）',},
        h('input', {
          className: 'ab-input',
          style: { maxWidth: 220 },
          placeholder: 'Asia/Shanghai',
          value: curCfg.timeZone ?? '',
          onChange: (e) => putCfg({ timeZone: e.target.value }),
        })
      ),
      renderSaveHint()
    )

  // ---------------- 分类 3：饮食与洗漱 ----------------
  const renderDietTab = () =>
    h(
      'div',
      { className: 'ab-grid' },
      h(
        Card,
        {
          title: '一日三餐与饥饿讨食配额',
          desc: '默认每天固定 3 顿正餐（无免费无限零食）。平时不用管她；跟主人聊得火热消耗快时就会提前饿并向主人讨食。',
          right: h(Switch, { on: !!curCfg.dietEnabled, onChange: (v) => putCfg({ dietEnabled: v }) }),
        },
        h(
          Row,
          {label:'三餐饭点（支持跨零点）',hint:'用逗号分隔三个时间（HH:MM），自带 ±15 分钟自然浮动。夜猫子作息可填如 14:30, 19:30, 01:00',},
          h('input', {
            className: 'ab-input',
            style: { maxWidth: 240 },
            placeholder: '9:30, 12:30, 18:30',
            value: curCfg.mealTimes ?? '',
            onChange: (e) => putCfg({ mealTimes: e.target.value }),
          })
        ),
        numberRow('dailyMealQuota','每日自理正餐配额','默认每天固定 3 顿。设为 0 则不自理正餐，纯靠主人投喂',3,0,10,' 顿'),
        h(
          Row,
          {label:'每小时自然饥饿增长',hint:'默认清醒时每小时饥饿 +8.2（睡着时按约 18% 慢速增长）。设为 0 则不随时间自动变饿',},
          h(CfgNum, {value:curCfg.hungerDrainPerHour,fallback:8.2,min:0,max:20,step:0.2,unit:'/h',onChange:(v) => putCfg({hungerDrainPerHour:v}),})
        ),
        h(
          Row,
          {label:'每轮私聊消耗饱食度',hint:'默认每聊一句饥饿 +1.8（长消息略增）。设为 0 则聊天不扣饱食度',},
          h(CfgNum,{value:curCfg.chatHungerCost,fallback:1.8,min:0,max:15,step:0.2,unit:'',onChange:(v) => putCfg({chatHungerCost:v}),})
        ),
        toggle('autoMeal','允许按配额自理正餐','关闭后即使在日常/全自动模式也不会自动吃正餐'),
        h(
          Row,
          {label:'共同进食间隔',hint:'正餐、零食和投喂共用。自主加餐请在乐子清单开启，饥饿程度、正餐时段和锁定状态仍会限制加餐。',},
          h(CfgNum,{value:curCfg.foodGapMin,fallback:10,min:1,max:120,step:1,unit:'分钟',onChange:v=>putCfg({foodGapMin:v})})
        ),
        toggle('hungerNudge','配额不够或饿极了主动私聊讨食','每天最多 2 次，不会刷屏'),
        renderSaveHint()
      ),

      h(
        Card,
        {title:'如厕与晚间洗澡暂离',desc:'喝水进食会自然攒尿意；暂离期间收到的消息会攒起来，回来后一次性自然回复。',},
        toggle('bathroomEnabled','启用上厕所暂离','关闭后隐藏膀胱条、不再攒尿意或因上厕所暂离；开启时闲时自己去、聊时按自主模式处理'),
        curCfg.bathroomEnabled
          ? h(
              Row,
              {label:'每小时自然膀胱充盈',hint:'默认清醒时每小时 +19.5（≥82 会去洗手间）；设为 0 则只在投喂喝水时增长',},
              h(CfgNum, {value:curCfg.bladderRatePerHour,fallback:19.5,min:0,max:40,step:0.5,unit:'/h',onChange:(v) => putCfg({bladderRatePerHour:v}),})
            )
          : null,
        toggle('showerEnabled','启用晚间洗澡 + 吹头发暂离','每晚洗澡约 14 分钟 + 吹干头发约 7 分钟，洗完有松弛余韵'),
        h(
          Row,
          {label:'洗澡时间（支持跨零点）',hint:'格式 HH:MM（默认 22:30，夜猫子作息也可填 23:30 或 03:00）',},
          h('input', {
            className: 'ab-input sm',
            style: { width: 110, textAlign: 'center' },
            placeholder: '22:30',
            value: curCfg.showerAt ?? '',
            onChange: (e) => putCfg({ showerAt: e.target.value }),
          })
        ),
        renderSaveHint()
      )
    )

  // ---------------- 分类 4：睡眠与做梦 ----------------
  const renderSleepTab = () =>
    h(
      Card,
      {
        title: '睡眠作息、做梦与概率叫醒',
        desc: '支持任意昼夜作息（如 23:30~07:45 或凌晨 05:00~下午 14:00）；睡着后按浅睡（65%）、REM 做梦（30%）、深睡（12%）概率决定叫醒。',
        right: h(Switch, { on: !!curCfg.sleepEnabled, onChange: (v) => putCfg({ sleepEnabled: v }) }),
      },
      h(
        Row,
        {label:'平时入睡时间',hint:'格式 HH:MM（如 23:30 或 05:00）。大号、小睡与提醒时段会自动跟随作息，无需手动改代码',},
        h('input', {
          className: 'ab-input sm',
          style: { width: 110, textAlign: 'center' },
          placeholder: '01:00',
          value: curCfg.sleepAt ?? '',
          onChange: (e) => putCfg({ sleepAt: e.target.value }),
        })
      ),
      h(
        Row,
        {label:'平时起床时间',hint:'格式 HH:MM（如 07:45 或 14:00）。自然醒来后会把睡觉期间错过的私聊汇总回复',},
        h('input', {
          className: 'ab-input sm',
          style: { width: 110, textAlign: 'center' },
          placeholder: '09:00',
          value: curCfg.wakeAt ?? '',
          onChange: (e) => putCfg({ wakeAt: e.target.value }),
        })
      ),
      h(
        Row,
        {label:'睡前主动道晚安',hint:'开启后到点入睡前会先主动发一句晚安再入睡；发完晚安 5 分钟内只要你发非道别消息（或说「别睡」）都会 100% 把她留住继续陪聊',},
        Select
          ? h(Select, {
              value: curCfg.sleepGoodnight || 'recent',
              onChange: (v) => putCfg({ sleepGoodnight: v }),
              options: [
                { value: 'off', label: '静默入睡（不主动发晚安，零 Token）' },
                { value: 'recent', label: '近期聊过才道晚安（2 小时内聊过才发晚安）' },
                { value: 'always', label: '睡前必道晚安（每次到点入睡前都主动发晚安）' },
              ],
            })
          : null
      ),
      toggle('energyEnabled','启用精力条与困倦消耗系统','关闭后彻底隐藏精力条、不再扣精力，也绝不会因聊太嗨把精力耗光而提前去睡；仍完整保留按上方入睡/起床时间表睡觉、做梦与概率叫醒',curCfg.energyEnabled !== false),
      curCfg.energyEnabled !== false
        ? h(
            Row,
            {label:'每小时自然精力消耗',hint:'默认清醒时每小时精力 -4.4（经期略增）。设为 0 则不随时间自然掉精力',},
            h(CfgNum, {value:curCfg.energyDrainPerHour,fallback:4.4,min:0,max:15,step:0.2,unit:'/h',onChange:(v) => putCfg({energyDrainPerHour:v}),})
          )
        : null,
      curCfg.energyEnabled !== false
        ? h(
            Row,
            {label:'每轮私聊消耗精力',hint:'默认每聊一句精力 -0.2。设为 0 则聊天完全不扣精力，聊再久也不会提前聊晕',},
            h(CfgNum,{value:curCfg.chatEnergyCost,fallback:0.2,min:0,max:10,step:0.1,unit:'',onChange:(v) => putCfg({chatEnergyCost:v}),})
          )
        : null,
      h(
        Row,
        {label:'允许清醒中段犯困小睡',hint:`自动跟随起床后约 5.5 小时（当前预计 ${snap?.napSchedule || '起床后 5.5 小时'}）精力偏低时小睡约 35 分钟（需开启精力条）`,},
        h(Switch, { on: !!curCfg.napEnabled, onChange: (v) => putCfg({ napEnabled: v }) })
      ),
      toggle('aiDream','AI 动态生成专属梦境','开启后每次进入 REM 睡眠调用一次轻量模型，结合近期聊天、心情与体感生成不重复的梦境；关闭或失败时自动回退至 36+ 条防重复梦境池',curCfg.aiDream !== false),
      renderSaveHint()
    )

  // ---------------- 分类 5：生理周期 ----------------
  const renderPeriodTab = () => {
    const todayYmd = snap?.wallClock ? String(snap.wallClock).slice(0, 10) : ''
    return h(
      Card,
      {
        title: '28 天生理周期与哄人互动',
        desc: periodLocked?'当前角色设为男性，周期暂停。更改「表达」中的角色性别后恢复原开关设置。':'仅对主人私聊展现生理期与痛感细节，群聊与外人严密隐藏隐私。',
        right: h(Switch, { on: !periodLocked&&!!curCfg.periodEnabled, disabled:periodLocked, onChange: (v) => putCfg({ periodEnabled: v }) }),
      },
      h(
        Row,
        {label:'最近一次经期第 1 天日期',hint:'格式 YYYY-MM-DD（留空则用模块内部记录；用调试场景切换时会自动同步）',},
        h(
          'div',
          { className: 'ab-flex', style: { gap: 6, flexWrap: 'wrap' } },
          h('input', {
            className: 'ab-input',
            style: { width: 170 },
            placeholder: '如 2026-11-15',
            value: curCfg.cycleAnchor ?? '',
            onChange: (e) => putCfg({ cycleAnchor: e.target.value }),
          }),
          /^\d{4}-\d{2}-\d{2}$/.test(todayYmd)
            ? h(Btn, { small: true, onClick: () => putCfg({ cycleAnchor: todayYmd }) }, '设为今天')
            : null
        )
      ),
      numberRow('cycleLength','生理周期天数','默认 28 天（可设 21~38 天）',28,21,38,' 天'),
      numberRow('periodDays','每次经期持续天数','默认 5 天（可设 3~8 天）',5,3,8,' 天'),
      h(
        Row,
        {label:'经期体感与情绪强度',hint:'决定经期前两天的坠痛感、怕冷敏感度与对暖宝宝/止痛药的需求度',},
        Select
          ? h(Select, {
              value: curCfg.periodSeverity || 'mild',
              onChange: (v) => putCfg({ periodSeverity: v }),
              options: [
                { value: 'heavy', label: '前两天明显（坠痛怕冷委屈 · 需哄照顾）' },
                { value: 'mild', label: '轻微日常感（默认，略微乏力怕凉）' },
                { value: 'intense', label: '重度痛经（前两天极难受，很依赖止痛药与暖宝宝）' },
              ],
            })
          : null
      ),
      toggle('periodNudge','经期前两天难受时主动私聊求哄','每天最多 1~2 次，绝不刷屏'),
      renderSaveHint()
    )
  }

  // ---------------- 分类 6：调值与调试 ----------------
  const renderDebugTab = () => {
    if (!snap) return h(Empty, { icon: '🧪', text: '正在读取调试状态…' })

    const cyc = snap.cycle || {}
    const cycleMax = cyc.cycleLength || 28
    const mealQuota = snap.mealQuota || { used: 0, max: 3, remaining: 3 }
    const activeLocks = snap.activeLocks || []
    const hasLock = (k) => activeLocks.some((l) => l.kind === k)

    const draftValue=(key,initial)=>draftPatch[key]===undefined?initial:draftPatch[key]
    const numbers=[
      (snap.dietEnabled !== false)&&['hunger',snap.hunger,`🍚 饥饿度（饱食 ${100 - draftValue('hunger',snap.hunger)}%）`,'0 = 刚吃撑，100 = 饿扁了（≥78 明显喊饿）',0,100,''],
      (snap.energyEnabled !== false)&&['energy',snap.energy,'⚡ 精力值','100 = 精神百倍，≤20 犯困（非睡眠时段仅建议小睡），≤8 会困极补觉',0,100,''],
      (snap.bathroomEnabled !== false)&&['bladder',snap.bladder,'💧 膀胱充盈度（尿意）','0 = 刚上完厕所，≥82 会触发去洗手间暂离',0,100,''],
      (snap.dietEnabled !== false)&&['mealsUsed',mealQuota.used,`🍱 今日已吃正餐配额（上限 ${mealQuota.max} 顿）`,'归零后闲时可重新吃正餐；拉满后手头没吃的只能找主人讨食',0,Math.max(5,mealQuota.max),'顿'],
      (cyc.enabled)&&['dayOfCycle',cyc.dayOfCycle || 1,`🌸 生理周期第几天（共 ${cycleMax} 天）`,`1~${cyc.periodDays || 5} 为经期；只改天数不改不适度时会自动按该天自然体感重算`,1,cycleMax,'天'],
      (cyc.enabled)&&['discomfort',cyc.discomfort || 0,'🩸 身体不适度 / 痛感',cyc.manualDiscomfortActive ? '当前为手动指定基数（当天有效，仍可被暖宝宝/红糖水缓解）':'0 = 完全舒适，≥58 为明显坠痛需哄照顾；手动拖动可覆盖自动计算',0,100,''],
      (snap.moodValue !== null && snap.moodValue !== undefined)&&['mood',snap.moodValue ?? 60,`😊 内置心情值（${snap.moodLabel || '当前'}）`,'AuraBot 原生心情（5~100，基线 60），恢复插件存档时保留',5,100,''],
      (snap.mode === 'away' && snap.away)&&['awayRemainMin',snap.away?.remainMin || 3,`🚪 当前「${snap.away.label}」剩余分钟`,'可直接调长或缩短本次暂离剩余时间',1,60,'m'],
    ].filter(Boolean).map(([key,value,label,hint,min,max,suffix])=>
      h(Row,{key,label,hint},h(NumControl,{value:draftValue(key,value),min,max,suffix,onChange:v=>patchField(key,v)})))
    const switches=[
      ['showeredToday',Boolean(snap.showeredToday),'🚿 今日已洗过澡','关掉后今晚到洗澡时间会再次去洗澡'],
      ['poopedToday',Boolean(snap.poopedToday),'🚽 今日已上过大号','每日排便标记'],
      ['eatLock',hasLock('eat'),'🔒 禁食锁（不许自己吃东西）','开启后绝不偷吃，饿到 90 求饶，仅 100 且主人长期不在时保底喝口水垫肚子'],
      ['bathroomLock',hasLock('bathroom'),'🔒 禁如厕锁（憋着不许去厕所）','开启后绝不擅自去厕所，憋到 90 求饶，仅 100 且主人长期不在时紧急保底并认错'],
      ['showerLock',hasLock('shower'),'🔒 暂缓洗澡锁','开启后今晚先不去洗澡（默认最长 8 小时后自动解除，防次日卡死）'],
      ['sleepLock',hasLock('sleep'),'🔒 暂缓睡觉锁','开启后困了也强撑着陪主人（默认最长 8 小时后自动解除，防次日卡死）'],
    ].map(([key,value,label,hint])=>
      h(Row,{key,label,hint},h(Switch,{on:draftValue(key,value),onChange:v=>patchField(key,v)})))

    return h(
      'div',
      { className: 'ab-grid' },
      h(
        Card,
        {
          title: '手动修改当前数值与禁令锁',
          desc: '拖动滑块或直接输入数字精准改她的实时状态；改完点底部「保存数值修改」立刻生效。也可在私聊发 /改状态 饥饿=80 膀胱=75 禁食=1',
          right: dirtyCount
            ? h('span', { className: 'ab-badge mine' }, `待保存 ${dirtyCount} 项`)
            : cyc.manualDiscomfortActive
              ? h('span', { className: 'ab-badge' }, '🔒 不适度已手动指定')
              : null,
        },
        ...numbers,
        h(
          Row,
          { label: '😋 此刻嘴馋的食物', hint: '多个食物用逗号分隔，留空则清空嘴馋' },
          h('input', {
            className: 'ab-input',
            style: { width: '100%', maxWidth: 280 },
            placeholder: '例如：火锅, 草莓小蛋糕, 热红糖奶茶',
            value:draftValue('cravings',(snap.cravings||[]).join(', ')),
            onChange: (e) => patchField('cravings', e.target.value),
          })
        ),
        ...switches,
        h(
          'div',
          { className: 'ab-flex', style: { gap: 8, flexWrap: 'wrap', marginTop: 10 } },
          h(Btn, { kind: 'primary', small: true, disabled: !dirtyCount, onClick: saveManual }, dirtyCount ? `💾 保存数值修改（${dirtyCount} 项）` : '💾 保存数值修改'),
          dirtyCount ? h(Btn, { small: true, onClick: () => setDraftPatch({}) }, '↺ 撤销未存改动') : null,
          cyc.manualDiscomfortActive
            ? h(Btn, { small: true, onClick: () => quickUpdate({ discomfort: 'auto' }, '已恢复按周期自动计算不适度') }, '🔓 不适度恢复自动计算')
            : null,
          cyc.activeBuffs?.length || cyc.coldPenalty
            ? h(Btn, { small: true, onClick: () => quickUpdate({ clearBuffs: true }, '已清空 Buff 与贪凉惩罚') }, '🧹 清空照顾Buff与吃冰惩罚')
            : null
        )
      ),

      h(
        Card,
        {title:'🧪 调试与测试实验室',desc:'不用等 28 天周期或深夜，点一下立刻把她切进任意状态，再去私聊或「已安装 → 模拟测试」验证效果。',},
        h('div', { className: 'ab-small ab-muted', style: { marginBottom: 6 } }, '1. 生理周期与饥饿场景：'),
        h(
          'div',
          { className: 'ab-flex', style: { gap: 6, flexWrap: 'wrap', marginBottom: 10 } },
          ...actions(doScenario,[
            ['🩸 经期第 1 天（剧痛需哄）','period-day1'],
            ['🩸 经期第 2 天（腰酸黏人）','period-day2'],
            ['🍰 经前 PMS（嘴馋敏感）','pms'],
            ['✨ 排卵期（元气亲昵）','ovulation'],
            ['🌿 日常平稳期','follicular'],
            ['🍽️ 拉高饥饿（86/100）','starving'],
          ])
        ),
        h('div', { className: 'ab-small ab-muted', style: { marginBottom: 6 } }, '2. 暂离攒消息与睡眠唤醒场景：'),
        h(
          'div',
          { className: 'ab-flex', style: { gap: 6, flexWrap: 'wrap', marginBottom: 10 } },
          ...actions(doScenario,[
            ['🚻 去洗手间（小号 3m）','pee'],
            ['🚽 去洗手间（大号 8m）','poop'],
            ['🚿 洗澡+吹头发暂离','shower'],
            ['💨 仅吹头发暂离','hair'],
            ['🌙 深睡（12%叫醒）','deep-sleep'],
            ['😴 浅睡（65%叫醒）','light-sleep'],
            ['💭 REM 做梦（30%叫醒）','rem-dream'],
          ]),
          h(Btn, { small: true, onClick: doGenerateDream }, '✨ 立即生成新梦')
        ),
        h(
          'div',
          { className: 'ab-flex', style: { gap: 6, flexWrap: 'wrap', marginBottom: 10 } },
          h(Btn, { small: true, kind: 'primary', onClick: doSettle }, '⚡ 立即结束暂离 / 睡醒并合并回复'),
          h(Btn, { small: true, onClick: () => doScenario('reset') }, '🔄 恢复日常饱满舒适状态'),
          h(Btn, { small: true, onClick: () => setShowPreview(!showPreview) }, showPreview ? '收起提示词透视' : '展开提示词透视')
        ),
        showPreview
          ? h(
              'div',
              { style: boxStyle },
              h('b', { style: { fontSize: 12 } }, '🔍 此刻主人私聊注入提示词预览：'),
              h('pre', { style: preStyle }, snap.contextPreview?.ownerPrivate || '（当前身体平稳，不塞多余提示词）'),
              h('b',{style:{fontSize:12,display:'block',marginTop:8}},`👥 此刻群聊注入提示词预览（${snap.groupEnabled ? '已开启群聊启用 · 自动防泄密':'未开启群聊启用'}）：`),
              h(
                'pre',
                { style: preStyle },
                !snap.groupEnabled
                  ? '（当前「在群聊中也启用」为关闭状态：群聊完全不注入提示词，也不拦截群消息）'
                  : snap.contextPreview?.groupSocial || '（当前身体平稳舒适，无额外群聊状态注入）'
              )
            )
          : null
      ),

      h(
        Card,
        {title:'最近身体与互动记录',desc:'只存在本机 modules-data/meanwhile/profiles/<存档编号>/physiology/state.json 中。',},
        snap.dreams?.length
          ? h(
              'div',
              { style: boxStyle },
              h('b', { style: { fontSize: 13 } }, '💭 最近做过的梦（仅私密保存，不进群聊）：'),
              snap.dreams.slice(0, 5).map((d) =>
                h('div',{key:d.id,className:'ab-small',style:{marginTop:4}},`- [${d.ymd}${d.source === 'ai' ? ' AI':''}] ${d.summary}`)
              )
            )
          : null,
        snap.events?.length
          ? snap.events.map((ev, idx) =>
              h(
                'div',
                {
                  key: idx,
                  style: {padding:'6px 0',borderBottom:idx < snap.events.length - 1 ? '1px solid rgba(128,128,128,0.12)':'none',fontSize:12.5,},
                },
                h('span', { className: 'ab-muted', style: { marginRight: 8 } }, ev.time),
                h('b', { style: { marginRight: 6 } }, `[${ev.tag}]`),
                h('span', null, ev.text)
              )
            )
          : h('div', { className: 'ab-small ab-muted' }, '还没有记录')
      )
    )
  }

  return h(
    'div',
    { className: 'ab-grid' },
    h(
      Card,
      {
        title: '💗 生理模块',
        desc: MODULE_DESC,
        right: h(
          'div',
          { className: 'ab-flex', style: { gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          hasCfgDirty && save ? h(Btn, { small: true, kind: 'primary', onClick: saveCfgNow }, '💾 保存设置') : null,
          h('span', { className: 'ab-badge ' + (curCfg.enabled ? 'ok' : 'dim') }, curCfg.enabled ? '已启用' : '已暂停'),
          h(Switch,{on:!!curCfg.enabled,onChange:toggleMaster,title:curCfg.enabled ? '点击暂停生理模块':'点击启用生理模块',})
        ),
      },
      tabBar(PANEL_TABS,activeTab,setActiveTab)
    ),
    activeTab === 'status'
      ? renderStatusTab()
      : activeTab === 'mode'
        ? renderModeTab()
        : activeTab === 'diet'
          ? renderDietTab()
          : activeTab === 'sleep'
            ? renderSleepTab()
            : activeTab === 'period'
              ? renderPeriodTab()
              : renderDebugTab()
  )
}

})((path,body)=>profileCall('/body'+path,body))
function PhysiologyPage({toast,reload}){
  const [view,set]=React.useState(null)
  const settings=view?.settings
  const load=()=>profileCall('/physiology').then(set).catch(e=>toast(e.message,'err'))
  React.useEffect(()=>{load()},[])
  async function save(values){
    const patch=Object.fromEntries(Object.entries(values).filter(([key,v])=>v!==settings[key]))
    const r=await profileCall('/physiology',{patch})
    if(!r.ok){toast(r.message,'err');throw Error(r.message)}
    set(r)
    reload()
    toast('生理设置已保存')
  }
  return settings?h(BodyPanel,{settings,periodLocked:view.periodLocked,save,toast,reload:()=>{load();reload()}}):h('p',null,'正在读取生理参数…')
}
// 此间面板：她的生活页——今天干了什么、为什么没醒、乐子开关、连载进度
// 面板文案随设置键维护，不参与模型提示或配置存储。
const fieldHelp = {
  lightRest: '默认开启。放空和吃零食后由本地安排下次活动，不额外请求模型写感想，分享时用简短近况。阅读和创作不受影响。',
  idleMinutes: '从主人最后一次私聊开始计时。等待结束后，还要满足下次唤醒时间和其他条件。',
  wakeChance: '每 15 分钟检查一次。满足空闲、时段和排程条件后才抽取概率。40% 表示每次符合条件时有四成机会醒来。',
  dailyMax: '自主活动、玩一次和聊天中调用工具完成的活动共用额度。失败不扣次数，本地日期变化后重置。',
  quietStart: '从这个整点起暂停自主活动。可跨午夜，例如从 23 点到次日 8 点。手动调用和写日记不受此限制。',
  quietEnd: '到这个整点即可恢复检查。起止相同表示不设安静时段，0 到 24 表示全天暂停。',
  autoLife: '关闭后停止闲时自主选活动，仍可手动执行。正餐、睡眠、自动日记和关系评估仍按各自设置运行。',
  shareGapMin: '普通活动和创作共用间隔，提交时开始计时。创作聊天近况每天最多自动提交两次。',
  bodyContact:'默认关闭。开启后允许生理事件和睡醒时主动联系。暂离自然结束后的续聊也默认随之生效，可在生理页单独关闭或限制为主人、已开放的白名单私聊。真实来信补回与其他模块外发补发由生理页分别控制，默认开启。',
  autoShare:'默认关闭。开启后允许按下方概率、场景和创作分享设置自动发送消息。关闭后暂停普通活动分享、创作近况和每日空间选题。手动分享仍可用。',
  shareChance:'三个场景各抽一次 0～100 的随机数，低于对应概率才入选，取剩余差值最大的一项。心情会调节概率。一次只发一处，0 关闭该场景。',
  groupShareChance:'默认 0。只在宿主已允许、开放近况且未静音的群里随机选一个，遵守群静默、冷却和小时上限。可分享阅读感想，不贴原文。',
  friendShareChance:'默认 0。只从宿主白名单且已开放近况的非主人私聊中选一位。不发私人日记、小说原文和内心独白。',
  recallLife: '按话题提示近况，也允许主动查阅。主人可查画作构思、小说章节和读过的帖子原文与感想。群聊、白名单仅可查概括近况及授权作品片段，另受生活话题开关控制。关闭后仍保存历史。',
  advisorEnabled: '仅在主人私聊的两个暧昧阶段和初热恋阶段提供。TA 按氛围自行决定是否咨询，调用时通常额外请求一次模型。需开启关系联动和当前场景工具。',
  bondEnabled: '影响主人私聊的关系提示、活动决策、日记和主动分享。关闭会暂停自动评估，保留已有关系进度。',
  autoCheckEnabled: '按近两天最多 36 条主人私聊评估关系。每次评估会调用模型，调试模式下暂停自动评估。',
  checkIntervalHours: '上次评估完成或手动调整阶段后，至少等这么久才会再次自动评估。手动评估无需等待。',
  checkDailyLimit: '限制每天自动发起的次数。已发起但失败的请求也计入，手动评估不占额度。',
  checkIdleMinutes: '从最近一条主人私聊记录开始等待，避免对话途中评估。设为 0 只取消这项等待。',
  upgradeDifficulty: '越高，升级所需的证据分和当前阶段停留时间越高。设为 60 时至少需要 66 分和 30 小时。每次最多升一级。',
  downgradeDifficulty: '越高，越不容易降级。与升级难度分开计算。直接手动调整阶段不受这两个难度限制。',
  identityEnabled: '默认关闭。开启且双方性别均已指定时，在主人私聊补充性别关系。MBTI 单独设置。',
  herGender: '角色性别用于模板称谓。男性暂停生理周期，其他选项遵循生理页开关。',
  userGender: '默认不指定，不推断主人性别。与角色性别一起决定关系模板中的同性或异性描述。',
  herMbti: '用于提示角色如何表达。选择“不指定”会省略这一项，不会自动推断人格。',
  userMbti: '作为理解主人沟通偏好的线索。语气提示和军师可参考，留空则省略，不修改星图。',
  onDemandLight: '主人私聊中，由 TA 根据上下文查阅阶段语气、心情和 MBTI。已有冲突记录会作为背景提示。临时判断不改存档。',
  onDemandDeep: '允许 TA 按需查阅深入回应模板。与语气提示共用只读工具，两项都关闭时移除该工具。独立于恋爱军师。',
  cleanReplies: '发送主人私聊回复前，清理残留的 ACP、DSML 和部分 HTML 标签。经常讨论网页代码时建议关闭。',
  onDemandNeutralAt: '低于这个值视为低落，主动分享概率乘 0.4。只调整本插件的判断，不改变宿主心情。',
  onDemandWarmAt: '达到这个值视为愉快，主动分享概率乘 1.1。两条阈值之间为平稳，相等时没有平稳区间。',
  spaceReviewChance:'默认 12%。通过后仍由 TA 选择。0 仅保留手动和主人私聊触发。读取当前 QQ 最近 20 条说说中的随机一条文字内容，可能包含手动发布或其他人格的旧帖。只写私人感想，不主动分享。',
  rereadChance:'默认 12%。每轮自主找乐子先抽一次，通过后仍由 TA 选择。0 只允许手动或主人私聊工具触发，100 每轮可选。旧日记不含当前作息日，每篇等概率。',
  rereadShare:'默认 70%。自主回看后只分享心情，主人私聊使用此概率。群聊、白名单私聊仍受各自概率上限约束。关闭的渠道不开放，仍受总开关、心情、关系、冷却与网关限制。面板和聊天工具触发不主动发送。',
  diaryAuto: '需开启生理与睡眠作息。正式就寝前写一次，完成或失败后入睡。午睡、白天补觉、测试睡眠及同夜回笼觉不触发。已手写则跳过，关闭后仍可手写。',
  fanEnabled: '开新书时可从星图选人物原型。关闭后新书使用原创角色，已保存的角色设定继续沿用。',
  fanChance: '每本书首次动笔时抽一次。即使设为 100%，星图不可用或人数不足时也会写原创。',
  ownerCast: '允许主人作为星图候选人参与抽选，不保证每本书都会出现。',
  selfCast: '选出星图人物后仍有空位时，有一半机会加入 TA 自己的角色原型。',
  aliases: '开启后使用虚构姓名。关闭后，星图中的昵称或名字可能随创作提示发送给模型。',
  preferClose: '提高星图亲密度较高、互动次数较多的人物被选中的概率，其他候选人仍有机会。',
  preferRecent: '过去 7 天有互动记录的人物会获得额外选角权重，可与熟悉度偏好叠加。',
  shareFan: '默认关闭。控制同人近况主动发至主人和来源群，也控制主人私聊的手动分享入口。空间授权独立。',
  castMin: '同人创作所需的最少原型数。排除名单等条件使人数不足时，本书改为原创。',
  castMax: '限制抽选的原型总数，主人和角色自己也算在内。小说中仍可出现原创配角。',
  excludeCast: '填 QQ 号、姓名或昵称，用逗号或空格分隔。按完整值匹配，只影响新书，重名时建议填 QQ 号。',
  readChance: '开书时从阅读灵感中随机取一条的概率。读帖感想会进入灵感池，包括面板试读。',
  diaryChance: '开书时从日记、梦境和重读自己小说时留下的片段或感想中随机取一条的概率。与阅读灵感分别抽取，两项无需合计为 100%。',
  ideaDays: '从素材入池时开始计算。过期后不再参与抽选，下次添加素材时清理。已开书的设定不变。',
  ideaCount: '每个来源最多取一条。设为 1 且两种来源都抽中时，优先采用阅读灵感。',
  ideaLimit: '阅读与日记共用的素材条数上限。下次加入素材时保留靠后的记录，不删除日记或阅读文件。',
  bar: '填写一个贴吧名，例如“摄影”。保存后下次浏览时生效，已有登录状态和阅读记录会保留。'
}

const { useState, useEffect } = React

const fmt = (t) => t ? new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : ''
const ago = (t) => t ? `${Math.max(1, Math.round((Date.now() - t) / 60000))}分钟前` : '还没'

const GATE_DOT = {
  reading: { text: '现场阅读', color: 'var(--ab-deep)' },
  published: { text: '分享', color: 'var(--ab-deep)' },
  queued: { text: '排队', color: 'var(--ab-dim)' },
  done: { text: '做了', color: 'var(--ab-ok)' },
  failed: { text: '没做成', color: 'var(--ab-err)' },
  share: { text: '', color: 'var(--ab-deep)' },
  skipped: { text: '没醒', color: 'var(--ab-dim)' },
}

// 统一导航、卡片和控件。图标独立于业务值，避免改变标签及存档键。
const groups={日常:['主页','概览','生理','生活','日记'],交流:['关系','表达','语音','场景'],内容:['阅读','知识库','灵感','创作'],管理:['原生联动','米缸','存档','用量','调试']}
const icons={
  主页:'🏡',概览:'📋',生理:'💗',生活:'🌱',日记:'📔',关系:'💞',表达:'💬',语音:'🎙️',场景:'🎭',
  阅读:'📖',知识库:'📚',灵感:'💡',创作:'🎨',原生联动:'🔗',米缸:'🍚',存档:'🗃️',用量:'📊',调试:'🧪',
  小说:'✍️',画室:'🖌️',作品库:'🖼️',分享:'📤',生图引擎:'⚙️',权限:'🔐',本地梗库:'🤣',萌娘百科:'🌸',观点库:'💭',
  基础:'🎙️',模型:'⚙️',音色:'🎵',演绎试听:'🎧',运行记录:'📋',插件调用:'🧩',宿主会话:'💬',状态预览:'🔍',诊断:'🩺',
  快照与导入导出:'📦',数据管理:'🗂️',当前人格:'👤',其他人格与复制:'👥',断粮保底:'🛟',监测与阈值:'📉',
  最近事件:'🕒',最近联动:'🔗',关系提示词:'📝',闲时画画:'🖌️',阅读记录:'📑',正文:'📄','TA 的感想':'🐳',心情:'🌈'
}
const iconFor=name=>Object.hasOwn(icons,name)?h('span',{'aria-hidden':true},icons[name]+' '):null
const style={minWidth:0,maxWidth:'100%',boxSizing:'border-box'}
const boxStyle={...style,padding:'10px 12px',border:'1px solid var(--ab-line)',borderRadius:8}
const flex={display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}
const row={...flex,justifyContent:'space-between',padding:'10px 0',borderBottom:'1px solid var(--ab-line)'}
const note=t=>h('div',{className:'ab-small ab-muted',style:{lineHeight:1.65,overflowWrap:'anywhere',whiteSpace:'pre-wrap'}},t)
const button=(text,fn,active,props)=>h('button',{type:'button',className:active?'ab-btn primary':'ab-btn',onClick:fn,...props},iconFor(text),text)
const tabStyle={...flex,gap:2,borderBottom:'1px solid var(--ab-line)',marginTop:6}
const tabButton=(item,current,onChange,disabled=false)=>{
  const {id,label}=typeof item==='string'?{id:item,label:item}:item
  return h('button',{
    key:id,type:'button',className:'ab-tab'+(current===id?' on':''),'aria-pressed':current===id,
    disabled,onClick:()=>onChange(id)
  },iconFor(label),label)
}
const tabBar=(names,current,onChange,disabled)=>h('div',{style:{...tabStyle,width:'100%',marginBottom:10}},
  names.map(name=>tabButton(name,current,onChange,disabled)))
const card=(icon,name,...items)=>h('div',{style:{margin:'12px 0',minWidth:0,overflowWrap:'anywhere'}},
  h(ui.Card,{title:name,icon:icons[String(name).split(' · ')[0]]||icon},...items))
const field=(label,input,hint,key)=>h(ui.Row,{key,label,hint},input)
const switchFor=(label,on,onChange,disabled)=>h(ui.Switch,{label,on:!!on,onChange,disabled})
const inputBox=props=>h('input',{className:'ab-input',style,...props})

function KnowledgePanel({toast}){
  const [page,setPage]=useState('权限')
  const [data,setData]=useState(null)
  const [config,setConfig]=useState(null)
  const [busy,setBusy]=useState(false)
  const [msg,setMsg]=useState('')
  const [q,setQ]=useState('')
  const [text,setText]=useState('')
  const [topic,setTopic]=useState('')
  const [core,setCore]=useState(false)
  const box=boxStyle
  const btn=(label,fn,on)=>button(label,fn,on,{key:label,disabled:busy})
  const searchInput=(v,set,placeholder)=>inputBox({placeholder,value:v,onChange:e=>set(e.target.value),style:{...style,flex:1}})
  const request=async(path,body)=>{
    const r=await call('/knowledge'+path,body)
    if(!r?.ok)throw Error(r?.message||r?.failure||'请求未完成')
    return r
  }
  const load=async()=>{
    const base=await request('')
    const next={...base}
    if(!base.errors.local){
      next.manual=(await request('/local/manual')).items
      next.importing=await request('/local/import-status')
    }
    if(!base.errors.online)next.moe=await request('/online/state')
    if(!base.errors.opinions)next.op=await request('/opinions/list')
    setData(next)
    setConfig(old=>old||base.settings)
  }
  const action=async fn=>{
    setBusy(true);setMsg('')
    try{await fn()}catch(e){setMsg(e.message)}finally{setBusy(false)}
  }
  useEffect(()=>{action(load)},[])
  const sync=data?.importing
  useEffect(()=>{
    if(page!=='本地梗库'||!sync?.running)return
    const timer=setInterval(()=>request('/local/import-status').then(r=>setData(old=>({...old,total:r.total,importing:r}))).catch(e=>setMsg(e.message)),3000)
    return ()=>clearInterval(timer)
  },[page,sync?.running])
  const dataset=data?.moe?.dataset
  useEffect(()=>{
    if(page!=='萌娘百科'||!dataset?.busy)return
    const t=setInterval(()=>request('/online/state').then(moe=>setData(old=>({...old,moe}))).catch(e=>setMsg(e.message)),1800)
    return ()=>clearInterval(t)
  },[page,dataset?.busy])
  const datasetAction=kind=>action(async()=>{
    const r=await request('/online/dataset',{action:kind})
    setData(old=>({...old,moe:{...old.moe,dataset:r.dataset}}))
  })
  const change=patch=>setConfig(c=>({...c,...patch}))
  function toggle(k,label,hint){
    return field(label,switchFor(label,config[k],on=>change({[k]:on}),busy),hint,k)
  }
  const num=(k,label,min,max,step=1)=>field(label,inputBox({type:'number',style:{...style,width:100},min,max,step,value:config[k],onChange:e=>change({[k]:e.target.value===''?'':Number(e.target.value)})}),min+' ~ '+max,k)
  const run=(path,body)=>action(async()=>{
    const r=await request(path,body)
    setMsg(r.running?'':r.text||r.message||(path.endsWith('/match')?r.items.map(x=>x.text+' · '+x.sim).join('\n')||'没有匹配观点':r.added!==undefined?'新增 '+r.added+' 条，合并 '+(r.merged||0)+' 条':r.merged?'已合并相似观点':'已完成'))
    if(body){if(path.endsWith('/add')){setText('');setTopic('')};await load()}
  })
  const search=(label,path)=>btn(label,()=>q.trim()&&run(path+encodeURIComponent(q.trim()),{}))
  const del=(path,body)=>btn('删除',()=>window.confirm('确定删除这条记录？')&&run(path,body))
  const list=(items,render)=>h('div',{style:{maxHeight:380,overflow:'auto'}},items.map(x=>h('div',{key:x.id||x.title,style:{...flex,borderBottom:'1px solid var(--ab-line)',paddingBottom:6}},...render(x))))
  if(!data||!config)return h('div',null,note(msg||'正在读取知识库…'),btn('刷新',()=>action(load)))
  const dirty=JSON.stringify(data.settings)!==JSON.stringify(config)
  const intro=h('div',{style:flex},tabBar(['权限','本地梗库','萌娘百科','观点库'],page,k=>{setPage(k);setMsg('');setQ('');setText('');setTopic('')},busy),btn('刷新',()=>action(load)),
    btn(dirty?'保存设置 *':'保存设置',()=>action(async()=>{await request('',{patch:config});await load();toast('知识库设置已保存')}),dirty))
  const tools=h('div',null,intro,...Object.entries(data.errors).map(([k,v])=>note(k+' · '+v)),msg&&h('div',{style:{...box,maxHeight:280,overflow:'auto'}},note(msg)))
  if(page==='权限')return card(icons[page],page,tools,
    note('主人私聊使用总开关。两个群聊场景共用群聊权限，白名单私聊独立。仅工具模式不自动附加梗解释和观点。后台、无工具会话及其他私聊均不开放。'),
    toggle('local','本地梗库','至少有一条词条才提供查询。'),toggle('localGroup','群聊 · 本地查梗','含主人权限群。'),toggle('localFriend','白名单私聊 · 本地查梗','关闭后同时停止自动提示。'),
    toggle('online','萌娘百科','总开关，控制本地和云端百科。数据源在萌娘百科页设置。'),toggle('onlineGroup','群聊 · 查萌娘百科','每个聊天每分钟最多查询 6 次，搜索与正文共用。'),toggle('onlineFriend','白名单私聊 · 查萌娘百科','包括本地命中提示、搜索和读条目。'),
    toggle('opinions','观点库','在启用使用规则的聊天中匹配核心和普通观点。只提供匹配的观点短句，不附带来源记忆。'),
    toggle('opinionsGroup','群聊 · 观点匹配','普通群和主人权限群共用。观点可能来自私人经历，留意手动填写的内容。'),
    toggle('opinionsFriend','白名单私聊 · 观点匹配','独立于群聊。只用于聊天表达，不开放查看、增删或归纳工具。'))
  if(page==='本地梗库')return card(icons[page],page,tools,data.errors.local?null:h('div',null,
    h('h4',null,'本地 '+data.total+' 条'+(data.importing.running?' · 同步中':'')),
    sync.progress&&note((sync.progress.since?'增量':'全量')+' · 已读取 '+sync.progress.fetched+' 条，新增 '+sync.progress.inserted+' 条'+(sync.running?'':sync.progress.done?' · 已完成':' · 已暂停，点击对应按钮继续 '+(sync.progress.error||''))),
    note('从梗站分页读取全部公开词条的摘要、标签和别名，不下载图片。中断后可继续，手动添加的词条不会被覆盖。'),
    toggle('hints','自动提示命中的梗','聊天命中后最多附两条简短解释。关闭仍可手动调用查询工具。'),
    toggle('autoSync','定时补充新梗','完成新版全量导入后，启动约 30 秒后和每 12 小时检查一次。默认开启。'),
    h('div',{style:flex},btn('从梗站全量导入',()=>run('/local/import',{})),btn('增量同步',()=>run('/local/sync',{}))),
    h('div',{style:flex},searchInput(q,setQ,'关键词或缩写'),search('本地试查','/local/peek?q=')),
    h('div',{style:flex},searchInput(topic,setTopic,'梗名'),searchInput(text,setText,'梗的含义或用法'),btn('添加词条',()=>run('/local/add',{title:topic,text}))),
    list(data.manual,x=>[h('span',{style:{flex:1}},x.title+' · '+x.preview),del('/local/del',{title:x.title})])))
  if(page==='萌娘百科')return card(icons[page],page,tools,data.moe&&h('div',null,
    toggle('moeLocal','本地命中','按条目名匹配，忽略大小写、全半角、空格和下划线。命中后不联网。'),
    toggle('moeCloud','云搜索','没有数据集或标题未命中时，使用网站搜索或读取条目。云端结果沿用网络缓存。两项都关闭时不挂载百科工具。'),
    toggle('moeHints','聊天中提示本地词条','仅工具及规则模式，命中时最多附一条短摘要，不会自动联网。'),
    dataset&&h('div',{style:box},
      h('strong',null,'本地数据集 · '+dataset.count.toLocaleString()+' 条'),
      note('YCWTG / MoeGirlPedia_zh_cleaned_latest · 约 745 MiB。来自 hf-mirror，首次下载后自动建索引。已有同名 JSONL 可直接选择所在目录。'),
      note('缓存目录 · '+dataset.root),
      dataset.error&&note(dataset.error),
      dataset.busy?h('div',{style:flex},dataset.phase+' '+dataset.pct+'%',btn('取消任务',()=>datasetAction('cancel'))):
        h('div',{style:flex},btn('选择缓存目录',()=>datasetAction('choose')),btn('默认目录',()=>datasetAction('default')),
          btn(dataset.exists?'重新下载':'拉取数据集',()=>{if(!dataset.exists||window.confirm('校验完成后将替换该目录里的同名数据集，继续吗？'))datasetAction('download')},true),
          dataset.exists&&btn('重建索引',()=>datasetAction('index')))),
    h('h4',null,'云端已缓存 '+data.moe.cacheEntries+' 条'),
    num('maxChars','聊天工具正文上限（字）',200,6000),num('cacheMinutes','缓存时间（分钟，0 关闭）',0,43200),
    h('div',{style:flex},searchInput(q,setQ,'公开关键词或准确条目名'),search('搜索','/online/search?q='),search('读正文','/online/page?title='),btn('清空云端缓存',()=>run('/online/clearcache',{})))))
  const op=data.op
  return card(icons[page],page,tools,op&&h('div',null,
    h('h4',null,'活跃 '+op.items.length+' 条 · 已归档 '+op.archived+' 条 · '+op.model),
    note('默认开启。向量服务可收到观点、主题及待匹配文本末尾最多 400 字。优先复用 AuraBot 记忆向量，否则请求配置的向量地址，远端服务会收到这些内容。普通观点由记忆归纳，核心观点手动指定。归纳和重排可能调用模型，可在调试页记录。'),
    toggle('rerank','用模型重排','默认关闭，仅按向量门槛匹配。开启可能增加模型调用和等待。明确询问看法、语境平稳且相似度至少为 0.85 和所设门槛时，直接取第一条。其他候选由模型筛选。关闭或调用失败时只按门槛选取，等待超过 8 秒则本轮跳过。'),
    note('门槛越高，匹配越严格。重排候选最低相似度为门槛减 0.12，最低 0.45。纯表情和简单应答跳过。每日归纳只在材料变化后请求模型。'),
    num('threshold','相似度门槛',0.3,0.95,0.01),num('maxInject','每轮最多注入（0 关闭匹配）',0,4),
    field('每日归纳时间',searchInput(config.deriveTime,v=>change({deriveTime:v}),'HH:MM，留空关闭'),'默认 11:00。到点后在清醒且可用时归纳。'),
    note('按电脑本地时间。到点后如正在睡觉或暂离，等恢复清醒再检查。每天自动尝试一次。'),
    h('div',{style:flex},btn('从记忆归纳',()=>run('/opinions/derive',{})),btn('更新向量索引',()=>run('/opinions/reindex',{}))),
    h('div',{style:flex},searchInput(q,setQ,'模拟对话内容'),search('试匹配','/opinions/match?q=')),
    h('div',{style:flex},searchInput(topic,setTopic,'主题'),searchInput(text,setText,'一句完整的看法'),switchFor('核心观点',core,setCore,busy),'核心',btn('添加观点',()=>run('/opinions/add',{topic,text,core}))),
    list(op.items,x=>[h('span',{style:{flex:1}},(x.core?'核心':'普通')+' · '+(x.topic||'其他')+' · '+x.text+(x.indexed?'':'（待索引）')),btn(x.private?'私人 · 设为公开':'公开 · 设为私人',()=>run('/opinions/visibility',{id:x.id,hidden:!x.private})),del('/opinions/del',{id:x.id})])))
}

return function Panel({ toast }) {
  const call=profileCall
  const [effects,setEffects]=useState(null)
  async function saveEffects(){
    setBusy(true)
    try{
      const r=await call('/pool/effects',{effects})
      if(!r?.ok)return toast(r?.message||'保存失败')
      setEffects(null);reload();toast('活动联动已保存')
    }catch(e){toast(e.message)}finally{setBusy(false)}
  }
  const [state, setState] = useState(null)
  const [history, setHistory] = useState([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const reload = () => {
    call('/state').then((s) => { if (s?.ok) setState(s); else setErr('state 接口不对') }).catch((e) => setErr(String(e.message || e)))
    call('/history').then((r) => setHistory(r?.ok ? r.history || [] : [])).catch(() => {})
  }
  useEffect(() => { reload(); const t = setInterval(reload, 30000); return () => clearInterval(t) }, [])

  const setEnabled = async (on) => {
    setBusy(true)
    try {
      const r = await call('/enabled', { on })
      if (r?.ok) { toast(on ? '她的日子开起来了' : '先让她歇着'); reload() } else toast(r?.message || '没切成功')
    } catch (e) { toast('出错了：' + (e.message || e)) }
    setBusy(false)
  }

  async function changeLimit(delta){
    setBusy(true)
    try{
      const dailyMax=state.today.max+delta
      const r=await call('/configure',{patch:{dailyMax}})
      if(!r?.ok)return toast(r?.message||'保存失败')
      setDraft(old=>{const next={...old};delete next.dailyMax;return next})
      setState(s=>({...s,today:{...s.today,max:dailyMax}}))
      await controls()
    }catch(e){toast(e.message)}finally{setBusy(false)}
  }
  async function playJoy(id){
    setBusy(true)
    try{
      const r=await call('/pool/run',{id})
      toast(r?.message||'活动未执行')
    }catch(e){setErr(e.message)}finally{setBusy(false);reload()}
  }
  const toggle = async (id) => {
    try {
      const r = await call('/pool/toggle', { id })
      if (r?.ok) { toast(r.on ? '记回来了' : '先歇了这项'); reload() } else toast(r?.message || '没切成功')
    } catch (e) { toast('出错了：' + (e.message || e)) }
  }
  const action=(text,fn,disabled=false)=>button(text,fn,false,{disabled:busy||disabled})


  const rowStyle = { display: 'flex', gap: 8, alignItems: 'baseline', borderBottom: '1px dashed rgba(128,128,128,.25)', padding: '3px 0' }

  const browsing=!!state?.browsers?.some(b=>b.busy)
  useEffect(()=>{
    if(!browsing)return
    const t=setInterval(reload,2500)
    return ()=>clearInterval(t)
  },[browsing])
  async function readingOption(key,value){
    setBusy(true)
    try{
      const r=await call('/reading-options',{key,value})
      if(!r?.ok)throw Error(r?.message||'保存失败')
      reload()
    }catch(e){setErr(e.message)}finally{setBusy(false)}
  }
  async function browser(id,action){
    if(action==='clear'&&!window.confirm('清除此站点的登录状态？已保存的标题会保留。'))return
    setBusy(true)
    try{
      const res=await call('/browser',{id,action})
      if(!res?.ok)throw Error(res?.message||'浏览器忙，请稍后重试')
      setErr('')
      reload()
    }catch(e){setErr(e.message)}finally{setBusy(false)}
  }
  const shareText = (it) => it.state === 'queued' ? '已交宿主代发' : it.state === 'sent' ? '分享了' : it.state === 'failed' ? '分享失败' : '偷着乐，没发'

  const j=state?.journal
  async function manage(path,body={}){
    setBusy(true)
    try{
      const result=await call(path,body)
      if(!result?.ok)throw Error(result?.message||'操作失败')
      if(result.message)toast(result.message)
      setErr('')
      if(path==='/configure'){
        if(body.template)setOverrides(old=>{const next={...old};delete next[body.template];return next})
        else setDraft({})
        await controls()
      }
      setEdit(null)
      if(['关系','日记','灵感','创作','调试'].includes(tab))await inspect()
      reload()
    }catch(e){setMessage(e.message);setErr(e.message)}finally{setBusy(false)}
  }
  const [rulesDraft,setRulesDraft]=useState(null)
  async function saveRules(reset=false){
    const current=state.groupRules
    if(reset&&!window.confirm('恢复默认「在群里」文案并立即保存？开关保持已保存的状态。'))return
    setBusy(true)
    try{
      const r=await call('/group-rules',reset?{enabled:current.enabled,reset:true}:rulesDraft)
      if(!r?.ok)throw Error(r?.message||'保存失败')
      setRulesDraft(null);reload();toast('群聊专属规则已保存')
    }catch(e){toast(e.message)}finally{setBusy(false)}
  }
  const [tab,setTab]=useState('主页')
  const [readLog,setReadLog]=useState(null)
  async function loadReadLog(page=0,id){
    try{
      const r=await call('/readings',{page,id,action:id?'delete':'list'})
      if(!r?.ok)throw Error(r?.message||'读取失败')
      setReadLog(r)
    }catch(e){setReadLog(null);setErr(e.message)}
  }
  useEffect(()=>{
    if(tab==='阅读'&&!browsing)loadReadLog()
  },[tab,browsing])
  function readingHistory(){
    const log=readLog
    const plain=text=>h('div',{style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere',userSelect:'text',lineHeight:1.65,margin:'6px 0'}},text)
    return block('阅读记录'+(log?' · '+log.total+' 次':''),
      note('只记录选中的帖子。保留详情页读到的文字，总结最多使用前 4000 字。旧记录可能只有推荐卡片。'),
      h('div',{style:flex},btn('刷新最近阅读',()=>loadReadLog()),log?.page>0&&btn('上一页',()=>loadReadLog(log.page-1)),log?.total>0&&note('第 '+(log.page+1)+' / '+Math.ceil(log.total/10)+' 页'),log&&(log.page+1)*10<log.total&&btn('下一页',()=>loadReadLog(log.page+1))),
      log&&!log.entries.length&&note('还没有阅读记录。可点击上方「试读」，完成后在这里查看。'),
      ...(log?.entries||[]).map(entry=>h('details',{key:entry.id,style:{...boxStyle,marginTop:8}},
        h('summary',{style:{cursor:'pointer',overflowWrap:'anywhere'}},!entry.items?entry.error:date(entry.at)+' · '+entry.site+' · '+entry.source+' · '+entry.items.length+' 条 · '+entry.items[0].title.slice(0,36)),
        ...(entry.items||[]).map((item,i)=>h('div',{key:i,style:{borderBottom:'1px solid var(--ab-line)',padding:'8px 0'}},
          h('strong',null,(i+1)+' · '+item.title),
          item.card&&item.card!==item.title&&plain(item.card),
          item.body&&block('正文 · 页面可见文字',plain(item.body)),
          plain(item.url))),
        entry.summary&&block('内容总结',plain(entry.summary)),
        entry.error&&note(entry.error),
        entry.opinion&&note((entry.opinionSaved?'已写入或合并观点 · ':'未写入观点库 · ')+entry.opinion),
        entry.material&&h('details',null,h('summary',null,'实际提交的阅读材料'),plain(entry.material)),
        entry.text?block(entry.source==='自主生活'?'用于回味的阅读材料':entry.source==='面板玩一次'?'手动执行结果（面板）':'返回给聊天工具的内容',plain(entry.text)):entry.summary||entry.error?null:note(entry.source==='面板试读'?'仅试读，没有发送给模型。':'尚未使用或本次活动中断。'),
        entry.reflection&&block('TA 的感想',plain(entry.reflection)),
        btn('删除这次记录',()=>{if(window.confirm('仅删除本次阅读记录，保留标题缓存、灵感、观点与会话。'))loadReadLog(log.page,entry.id)}))))
  }
  const [config,setConfig]=useState(null)
  const [draft,setDraft]=useState({})
  const [data,setData]=useState(null)
  const [edit,setEdit]=useState(null)
  const [template,setTemplate]=useState('stageWrap')
  const [message,setMessage]=useState('')
  const [nativeView,setNativeView]=useState(null)
  const [nativeMsg,setNativeMsg]=useState('')
  async function loadNative(body){
    setBusy(true)
    try{
      const r=await call('/native',body)
      if(!r?.ok)throw Error(r?.message||'读取失败')
      if(body?.action==='copy')setNativeMsg('已创建 '+r.name+'（'+r.id+'），尚未切换。')
      else {setNativeView(r);setNativeMsg(body?'设置已保存':'')}
    }catch(e){setNativeMsg(e.message)}finally{setBusy(false)}
  }
  useEffect(()=>{if(tab==='原生联动')loadNative()},[tab])
  const inspect=()=>call('/inspect').then(setData).catch(e=>setErr(e.message))
  const controls=()=>call('/controls').then(setConfig).catch(e=>setErr(e.message))
  useEffect(()=>{controls()},[])
  useEffect(()=>{if(['关系','日记','创作','灵感','调试'].includes(tab))inspect()},[tab])
  const date=t=>t?new Date(t).toLocaleString():'暂无'
  const dirty=Object.keys(draft).length>0
  const block=(name,...items)=>card(icons[tab],name,...items)
  const flag=(label,on,change,hint,key)=>field(label,switchFor(label,on,change,busy),hint,key)
  const select=(value,choices,onChange)=>h('select',{className:'ab-select',style,disabled:busy,value,onChange:e=>onChange(e.target.value)},Object.entries(choices).map(([k,v])=>h('option',{key:k,value:k},v)))
  const area=(v,change,maxLength,rows=4)=>h('textarea',{className:'ab-textarea',value:v||'',disabled:busy,rows,maxLength,onChange:e=>change(e.target.value)})
  const btn=(text,fn,primary=false)=>button(text,fn,primary,{disabled:busy})
  const open=(kind,original)=>{setMessage('');setEdit({kind,original,value:{...original,text:kind==='emotion'?original.summary:original.text}})}
  const update=(key,value)=>setEdit({...edit,value:{...edit.value,[key]:value}})
  function editor(){
    if(!edit)return null
    const {kind,value:v}=edit
    const emotion=kind==='emotion',diary=kind==='diary'
    return h('dialog',{ref:el=>{if(el&&!el.open)el.showModal()},onCancel:e=>{e.preventDefault();if(!busy)setEdit(null)},style:{...boxStyle,background:'var(--ab-card, Canvas)',color:'var(--ab-text, CanvasText)',width:'min(540px,94vw)',maxHeight:'84vh',padding:20,overflow:'auto'}},
      h('h3',null,emotion?'编辑情感记录':diary?'编辑日记 · '+v.day:'编辑创作灵感'),
      note(emotion?'升级意图和暧昧程度是评估线索，不会直接更改阶段。「有点暧昧」起可记录冲突，修复中也暂停主动分享。':diary?'同时填写愿望和目标活动后，次日该活动权重翻倍。勾选已完成会取消加权。修改正文不自动重写摘要或灵感。':'只影响以后开书。'),
      area(v.text,t=>update('text',t),emotion?240:diary?3000:70,diary?10:4),
      emotion&&field('升级意图',select(v.upgradeIntent,config.intent,t=>update('upgradeIntent',t))),
      emotion&&field('暧昧程度',select(v.flirt,config.flirt,t=>update('flirt',t))),
      emotion&&field('冲突状态',select(v.conflict,config.conflicts,t=>update('conflict',t))),
      emotion&&v.conflict!=='none'&&field('冲突备注',area(v.conflictNote,t=>update('conflictNote',t),180,2)),
      diary&&field('摘要',area(v.summary,t=>update('summary',t),70,2)),
      diary&&field('次日愿望',area(v.wish,t=>update('wish',t),70,2)),
      diary&&field('目标活动',select(v.next||'',{'':'无',...Object.fromEntries(state.joys.map(x=>[x.id,x.name]))},t=>update('next',t))),
      diary&&flag('已完成',v.done,on=>update('done',on)),
      message&&h('p',{role:'alert'},message),
      h('div',{style:{...flex,marginTop:12,justifyContent:'flex-end'}},btn('取消',()=>setEdit(null)),btn('保存记录',()=>manage('/edit',edit),true)))
  }
  const filtered=config?.list.filter(f=>f.group===tab)||[]
  const settings=filtered.length>0&&block(tab+'设置',
    ...filtered.map(f=>{
      const value=draft[f.key]??config.values[f.key]
      const change=v=>setDraft(old=>({...old,[f.key]:v}))
      const input=f.options?select(value,Object.fromEntries(f.options.map(o=>[o.value,o.label])),change):
        f.type==='switch'?switchFor(f.label,value,change,busy):
        inputBox({style:{...style,width:f.type==='number'?92:'100%'},disabled:busy,type:f.type,min:f.min,max:f.max,value:value??'',onChange:e=>change(f.type==='number'&&e.target.value!==''?Number(e.target.value):e.target.value)})
      return field(f.label+(f.type==='number'?' · '+f.min+'–'+f.max:''),input,state?.bodySleep&&f.key.startsWith('quiet')?'已由生理作息接管，关闭睡眠功能后此设置生效。':fieldHelp[f.key] || f.hint,f.key)
    }),h('div',{style:{...flex,marginTop:12}},btn('恢复本页默认值',()=>setDraft(old=>({...old,...Object.fromEntries(filtered.map(f=>[f.key,config.defaults[f.key]]))}))),note('修改后点击保存，切换分页会保留草稿。')))
  const [overrides,setOverrides]=useState({})
  const tplDirty=Object.keys(overrides).length>0
  const templates=config&&tab==='关系'&&block('关系提示词 · '+Object.keys(config.templates).length+' 项',
    select(template,config.labels,setTemplate),
    note('花括号内的变量会自动替换，例如 {stageName} 会变成当前关系阶段。请沿用下方原始模板的变量，不要填入工具名。恢复默认后仍需保存当前模板。'),
    area(overrides[template]??config.custom?.[template]??config.templates[template],v=>setOverrides({...overrides,[template]:v}),4000,8),
    h('div',{style:flex},btn('恢复默认',()=>setOverrides({...overrides,[template]:config.templates[template]})),
      Object.hasOwn(overrides,template)&&btn('保存当前模板',()=>manage('/configure',{template,text:overrides[template]}),true)),
    tplDirty&&note('待保存 · '+Object.keys(overrides).map(k=>config.labels[k]).join('、')),
    h('details',null,h('summary',null,'原始模板'),note(config.templates[template])))
  const changeTab=name=>{setTab(name);setErr('')}
  const nav=h('nav',{'aria-label':'设置分类',style:{display:'grid',gap:6,paddingBottom:10,borderBottom:'1px solid var(--ab-line)'}},
    Object.entries(groups).map(([group,names])=>h('div',{key:group,style:{display:'flex',gap:10,alignItems:'baseline'}},
      h('b',{className:'ab-small ab-muted',style:{flexShrink:0}},group),
      h('div',{style:{...tabStyle,marginTop:0,border:0}},names.map(name=>tabButton(name,tab,changeTab))))))
  const [sim,setSim]=useState({scene:'',switches:'auto',match:false,text:'你是不是还在生我的气？',stage:'',band:'',conflict:''})
  const [preview,setPreview]=useState(null)
  const [debug,setDebug]=useState(null)
  const [sessionQuery,setSessionQuery]=useState('')
  const [sessions,setSessions]=useState([])
  const [sid,setSid]=useState('')
  const [view,setView]=useState(null)
  const [filter,setFilter]=useState('')
  const [source,setSource]=useState('插件调用')
  const debugLoad=async(action='list',id,index)=>{
    setBusy(true);setErr('')
    try{
      const r=await call('/debug',{action,id,index})
      if(!r?.ok)throw Error(r?.message||'读取失败')
      if(action==='export'){toast('已导出到 '+r.path);return}
      if(action==='sessions'){
        setSessions(r.sessions);setView(null)
        setSid(r.sessions.find(s=>s.sessionId===sid)?.sessionId||r.sessions[0]?.sessionId||'')
      }else if(action==='view')setView(r)
      else setDebug(r)
    }catch(e){setErr(e.message);setView(null)}finally{setBusy(false)}
  }
  useEffect(()=>{if(tab==='调试'&&source!=='状态预览')debugLoad(source==='插件调用'?'list':'sessions')},[tab,source])
  const [audit,setAudit]=useState({})
  const [auditToken]=useState({n:0})
  async function auditCall(action='status',extra={}){
    const n=++auditToken.n
    if(action!=='status')setBusy(true)
    try{
      const r=await call('/ai-audit',{action,...extra})
      if(n!==auditToken.n)return
      if(!r?.ok)throw Error(r?.message||'审计接口不可用')
      setAudit(r)
    }catch(e){toast(e.message)}finally{if(action!=='status')setBusy(false)}
  }
  useEffect(()=>{
    if(tab==='调试'&&source==='宿主会话')auditCall()
  },[tab,source])
  useEffect(()=>{
    if(tab!=='调试'||source!=='宿主会话'||busy)return
    const timer=setInterval(()=>auditCall(),audit.progress?1800:30000)
    return ()=>clearInterval(timer)
  },[tab,source,busy,!!audit.progress])
  function debugPage(){
    const fmt=x=>typeof x==='string'?x:JSON.stringify(x,null,2)
    const mark=(word,key)=>h('mark',{key,style:{background:'#ffd584',color:'#412400',borderRadius:3,padding:'0 2px'}},word)
    function highlight(name,text){
      const report=source==='状态预览'?preview?.check:source==='宿主会话'?view?.check:null
      const needles=[...new Set((report?.issues||[]).filter(x=>x.source===name&&x.needle).map(x=>x.needle))]
      if(!needles.length)return text
      const pieces=[]
      let at=0
      for(let n=0;n<100;n++){
        let pos=-1,word=''
        for(const needle of needles){
          const i=text.indexOf(needle,at)
          if(i>=0&&(pos<0||i<pos)){pos=i;word=needle}
        }
        if(pos<0)break
        pieces.push(text.slice(at,pos),mark(word,n))
        at=pos+word.length
      }
      return [...pieces,text.slice(at)]
    }
    function checks(r,kind){
      if(!r)return null
      const hint=kind==='call'?'仅统计插件提交的提示文本。':!r.known?'未记录工具表，跳过缺失和重名检查。':kind==='preview'?'按插件构建表检查，尚未经宿主过滤。':r.baseline?'同会话最近构建于 '+date(r.baseline)+'。差异可能来自过滤、配置或状态变化。':'未做构建对照，仅核对本次请求内的工具引用。'
      return h('section',{style:{...boxStyle,padding:12,margin:'12px 0'}},
        h('strong',null,(kind==='call'?'输入估算':'轻量自检')+' · 约 '+r.total.toLocaleString()+' Token'),
        kind!=='call'&&h('span',{style:{marginLeft:10,color:r.count?'var(--ab-warn)':'inherit'}},r.count?r.count+' 项待核对':r.known?'已检查项未发现冲突':'检查信息有限'),
        note(hint+' 按可见文本和工具定义粗估，不含模型输出，不能用作计费依据。'),
        r.issues.map((x,i)=>h('div',{key:i,style:{marginTop:9,borderLeft:'3px solid var(--ab-warn)',paddingLeft:10}},
          h('b',null,x.source+' · '+x.reason),
          h('div',{style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere',lineHeight:1.65}},x.before,mark(x.needle,'hit'),x.after))),
        r.count>r.issues.length&&note('仅展示前 '+r.issues.length+' 项。'),
        h('details',{style:{marginTop:9}},h('summary',{style:{cursor:'pointer'}},'分项开销 · '+r.parts.length+' 项'),
          r.parts.map(([label,n])=>h('div',{key:label,style:{display:'grid',gridTemplateColumns:'minmax(88px,1fr) 2fr auto',alignItems:'center',gap:8,marginTop:7}},
            h('span',null,label),h('progress',{max:r.total,value:n,style:{width:'100%',accentColor:'var(--ab-sea)'}}),
            h('span',null,n.toLocaleString()+' · '+(100*n/r.total).toFixed(1)+'%')))))
    }

    const section=(name,x,open=false)=>{
      const text=Array.isArray(x)?x.map(y=>y?.role?('【'+y.role+'】\n'+y.text):y?.text!==undefined?y.text+'\n'+fmt({...y,text:undefined}):fmt(y)).join('\n\n'):fmt(x)
      return h('details',{key:name,open,style:{...boxStyle,marginTop:7}},
        h('summary',{style:{cursor:'pointer',fontWeight:600}},name+' · '+(text?.length||0)+' 字符'),
        h('pre',{style:{maxHeight:400,overflow:'auto',whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:13,lineHeight:1.65,userSelect:'text'}},text?highlight(name,text):'暂无记录'))
    }
    const item=debug?.selected
    const stateText=r=>Object.values(r.state).filter(v=>v!==undefined).join(' · ')
    const rows=(debug?.rows||[]).filter(r=>[r.title,stateText(r),r.status,r.kind].join(' ').includes(filter.trim()))
    const levels=['未发现明确矛盾','1 轻微','2 中等','3 严重','4 极严重']
    function reportRow(r){
      if(!r)return null
      const selected=r.id===sid&&r.index===view?.index
      const s=sessions.find(x=>x.sessionId===r.id)
      return h('details',{style:{...boxStyle,marginTop:6},key:r.type+r.at,open:r.manual||undefined},
        h('summary',{style:{cursor:'pointer'}},h('strong',{style:{color:r.level>=3?'var(--ab-err)':r.level?'var(--ab-warn)':undefined}},r.error?'未完成':levels[r.level]),' · '+r.type),
        note(date(r.at)+(s?' · '+s.title+' · 第 '+(r.index+1)+' 次请求':'')),
        r.error&&note(r.error),r.notice&&note('核对范围受限 · '+r.notice),
        ...(r.issues||[]).map((x,i)=>h('div',{key:i,style:{margin:'10px 0',overflowWrap:'anywhere'}},
          h('b',null,levels[x.level]+' · '+x.conflict),note('影响 · '+x.impact),note('建议 · '+x.fix))),
        s&&!selected&&btn('回看对应请求',()=>{setSid(r.id);setView(null);debugLoad('view',r.id,r.index)}))
    }
    const current=sessions.find(s=>s.sessionId===sid)
    const intro=h('div',{style:flex},note('后台任务 · '+(state.background?.running||'空闲')+' · 等待 '+(state.background?.waiting.join('、')||'无')+' · 最近跳过 '+(state.background?.lastSkip||'无')),btn('刷新任务',()=>reload()),tabBar(['插件调用','宿主会话','状态预览','诊断'],source,setSource,busy))
    if(source==='诊断')return h('div',null,intro,pages.诊断())
    if(source==='状态预览'){
      const put=(k,v)=>{setSim({...sim,[k]:v});setPreview(null)}
      const choose=(key,label,options)=>select(sim[key],{'':label+' · 当前',...options},v=>put(key,v))
      const owner=['','full','long','social'].includes(sim.scene)
      const switches=sim.switches==='auto'?(state.enabled?'saved':'enabled'):sim.switches
      const locked=sim.scene==='blocked'
      return block('场景与状态预览',intro,
        h('div',{style:flex},choose('scene','主人私聊',state.scenes),
          !locked&&select(switches,{saved:'按实际开关预览',enabled:'仅本次模拟启用'},v=>put('switches',v))),
        !state.enabled&&note('插件总开关已关闭。'+(switches==='enabled'&&!locked?'当前仅模拟启用，不会开启后台任务。':'按实际开关预览时不会注入内容。')),
        note('预览插件提示词和工具表，不生成聊天回复。模拟启用只在预览中打开总开关和所选场景，其他设置保持不变。'),
        owner&&h('div',{style:flex},choose('stage','关系',Object.fromEntries(j.stages.map(s=>[s.id,s.name]))),choose('band','心情',{warm:'温暖',neutral:'平稳',low:'低落',unknown:'未知'}),choose('conflict','冲突',config.conflicts)),
        owner&&note('测试消息中明确的冲突信号优先。关系阶段也会影响军师工具是否出现。'),
        field('实际匹配观点',switchFor('实际匹配观点',sim.match,on=>put('match',on),busy),'可能调用向量服务和重排模型'),
        area(sim.text,v=>put('text',v),4000,3),
        btn('生成预览',async()=>{
          setBusy(true);setErr('');setPreview(null)
          try{const r=await call('/debug-preview',{...sim,switches});if(!r.ok)throw Error(r.message);setPreview(r)}
          catch(e){setErr(e.message)}finally{setBusy(false)}
        },true),
        preview&&h('div',null,
          preview.reasons?.length>0&&h('div',{style:{...boxStyle,borderLeft:'3px solid var(--ab-warn)',marginTop:10}},
            preview.reasons.join(' '),preview.simulated?'以下为模拟结果，实际仍关闭。':preview.id==='blocked'?'此场景不可模拟开启。':'请选择「仅本次模拟启用」后重新生成。'),
          h('h4',null,(preview.simulated?'模拟 · ':'')+state.scenes[preview.id]+' · '+state.modes[preview.mode]+' · '+preview.tools.length+' 个工具'),
          note('观点匹配 · '+(!preview.opinions?'当前不可用':!sim.match?'已开放，本次未执行':preview.layers.匹配观点?'已命中':'无匹配结果')),
          note('工具表为插件构建结果，宿主后续过滤请在「宿主会话」核对。'),
          note(preview.tools.map(t=>t.name).join('、')||'无工具'),
          preview.full&&section('插件注入汇总',preview.full,true),
          preview.mode!==0&&!preview.full&&note('本次没有额外上下文。可展开工具定义查看工具描述及使用规则。'),
          (preview.full||preview.tools.length>0)&&checks(preview.check,'preview'),
          preview.tools.length>0&&section('工具参数与使用规则',preview.tools),
          ...Object.entries(preview.layers).filter(([,v])=>v).map(([k,v])=>section(k,v))))
    }
    if(source==='宿主会话')return block('宿主会话 · 请求回看',intro,
      view?checks(view.check,'view'):note('轻量自检 · 查看请求后自动显示，无需运行 AI 审计。'),
      block('AI 审计提示词矛盾',
        note('检查系统、开发者、运行时提示及工具说明。会将这些内容提交给当前配置的文本模型，可能包含私人素材并产生费用。不附加聊天历史、用户输入或模型回复。只给建议，不自动修改。'),
        note('烈度从 1 轻微、2 中等、3 严重到 4 极严重，按最高烈度排序。没有本次工具表时，仅作有限判断。'),
        note('按当前人格的私聊权限、群权限、后台任务和预设分类，每类取最新可读请求，逐条运行。每次最多 10,000 输出 Token（含推理），按实际使用计费。当前约 '+new Set(sessions.map(x=>x.auditType)).size+' 次调用 / 轮。历史窗口也会检查，独立请求不属于宿主会话。'),
        field('定期审计间隔（选择即保存）',select(String(audit.hours||0),Object.fromEntries([0,1,2,3,6,12,24,48,72,168].map(n=>[n,n?'每 '+n+' 小时':'关闭'])),v=>auditCall('set',{hours:Number(v)}))),
        note('默认关闭。首次开启后约一分钟内开始，之后从全轮完成时计时。独立于作息和试运行，受总开关和米缸保护限制。仅本地保留每类最近一份全轮结果及最近一次单条报告。'),
        audit.paused&&note(audit.paused),audit.error&&note(audit.error),
        h('div',{style:flex},audit.progress?btn(audit.progress.cancel?'正在停止':audit.progress.auto?'停止并关闭定期审计':'停止后续审计',()=>auditCall('stop')):btn('审计全部类型',()=>auditCall('all'),true),
          btn('刷新报告',()=>auditCall()),note(audit.progress?audit.progress.done+' / '+audit.progress.total+' · '+audit.progress.type:'上轮完成 · '+date(audit.last))),
        audit.single&&block('最近一次单条审计',reportRow(audit.single)),
        ...(audit.reports||[]).slice().sort((a,b)=>(b.level??-1)-(a.level??-1)).map(reportRow)),
      note('只读当前人格登记的 QQ 与后台会话。按日志还原，历史可能包含已裁剪消息，无法保证与服务商收到的请求逐字一致。'),
      field('筛选会话',inputBox({value:sessionQuery,placeholder:'会话名、QQ 号或群号',onChange:e=>setSessionQuery(e.target.value)})),
      sid&&btn('导出所选会话',()=>{if(window.confirm('导出到本地？包含私人对话和提示词。'))debugLoad('export',sid)}),
      h('div',{style:flex},btn('刷新会话',()=>debugLoad('sessions')),sessions.length?select(sid,Object.fromEntries(sessions.filter(s=>(s.title+' '+s.chatKey).includes(sessionQuery)||s.sessionId===sid).map(s=>[s.sessionId,s.title+' · '+s.chatKey+' · '+date(s.mtimeMs)])),v=>{setSid(v);setView(null)}):note('没有可读取的会话'),sid&&btn('查看最新请求',()=>debugLoad('view',sid),true)),
      view&&h('div',{key:sid+view.index},
        view.notice&&note(view.notice),note(current?.preset+' · '+(view.model||'模型未记录')+' · 第 '+(view.index+1)+' / '+view.total+' 次请求'+(view.badLines?' · 跳过损坏行 '+view.badLines:'')),
        h('div',{style:flex},view.index>0&&btn('上一条',()=>debugLoad('view',sid,view.index-1)),view.index+1<view.total&&btn('下一条',()=>debugLoad('view',sid,view.index+1))),
        !audit.progress&&btn('AI审计提示词矛盾',()=>auditCall('one',{id:sid,index:view.index,seq:view.seq}),true),
        ...Object.entries(view.detail).map(([k,v])=>section(k,v,['本轮输入','模型返回'].includes(k)))))
    return block('插件调用 · 状态快照',intro,
      note('写小说、胡思乱想、私人日记和画画构思等独立请求在此查看，不创建宿主会话。默认不记录。开启后在当前人格存档保留最近 40 次调用，可能含私聊和日记。查看不会重新调用模型。暂停或重载后保留，可手动清空。'),
      h('div',{style:flex},btn(debug?.enabled?'暂停记录':'开始记录',()=>debugLoad(debug?.enabled?'stop':'start'),true),btn('刷新',()=>debugLoad()),btn('清空记录',()=>debugLoad('clear')),
        inputBox({value:filter,placeholder:'筛选名称、作息、关系、心情',onChange:e=>setFilter(e.target.value)})),
      h('div',{style:{maxHeight:210,overflow:'auto',marginTop:8}},rows.length?rows.map(r=>h('button',{type:'button',className:'ab-btn',key:r.id,disabled:busy,onClick:()=>debugLoad('list',r.id),style:{...style,display:'block',textAlign:'left',width:'100%',cursor:'pointer',background:r.id===item?.id?'var(--ab-foam-2)':'transparent'}},date(r.at)+' · '+r.title+' · '+r.status+' · '+(r.ms??'—')+' ms',note(stateText(r)))):note('暂无匹配记录。开启记录后可在其他页面触发评估、写日记等操作，再返回查看。')),
      item&&rows.some(r=>r.id===item.id)&&h('div',{key:item.id},
        h('h4',null,item.title+' · '+item.kind+' · '+item.status),
        note(stateText(item)),note('以下是插件提交的输入和接口返回值。独立请求不附带 QQ 聊天工具和会话历史。返回成功不代表已写入存档。'),
        checks(debug.check,'call'),
        ...Object.entries(item.input).filter(([k])=>['text','system','prompt','userText'].includes(k)).map(([k,v])=>section(({text:'用户输入',system:'系统提示',prompt:'任务提示',userText:'续聊提示'})[k],v,true)),
        section('调用参数',Object.fromEntries(Object.entries(item.input).filter(([k])=>!['text','system','prompt','userText'].includes(k)))),
        section('运行结果',item.result,true)))
  }

  const [jar,setJar]=useState(null)
  const [jarMsg,setJarMsg]=useState('')
  async function loadJar(body){
    setBusy(true)
    try{
      const r=await call('/rice',body)
      if(!r?.ok)throw Error(r?.message||'读取失败')
      setJar(r);setJarMsg(body?.patch?'已保存':'')
    }catch(e){setJarMsg(e.message)}finally{setBusy(false)}
  }
  useEffect(()=>{if(tab==='米缸')loadJar()},[tab])
  function ricePage(){
    const refresh=btn('刷新米缸',()=>loadJar())
    if(!jar)return block('米缸',refresh,note(jarMsg||'读取中…'))
    const sources={auto:'自动跟随主模型','api-key':'官方 API Key','deepseek-account':'DeepSeek 登录钱包'}
    const o=jar.settings,s=jar.state,v=jar.sample||s
    const change=(k,value)=>setJar({...jar,settings:{...o,[k]:value}})
    const toggle=(k,label,help)=>flag(label,o[k],v=>change(k,v),help)
    const num=(k,label,help)=>field(label,inputBox({type:'number',value:o[k],style:{...style,width:100},onChange:e=>change(k,e.target.value===''?'':Number(e.target.value))}),help)
    return h('div',null,
      block('米缸 · '+(jar.active?'监测中':'自动监测暂停'),refresh,btn('立即查询',()=>loadJar({action:'query'})),
        note('当前主模型提供方 · '+jar.provider+'　已生效来源 · '+(sources[jar.source]||'未选择')),
        note(jar.error||jarMsg||(jar.busy?'正在查询':'充值与赠金按所选币种合计。')),
        jar.paused&&note('暂停原因 · '+jar.paused+'。可立即查询，仅读取余额，不触发预警。'),
        note(v.stage?[v.stage,v.total+' '+v.currency,'含赠金 '+(v.grant??'未知'),jar.sample?'临时读数':'上次成功',new Date(v.at).toLocaleString()].join(' · '):'尚无有效记录'),
        note('刷新或查询会重新载入已保存设置。监测开启时立即查询也会触发实际事件。')),
      block('监测与阈值',toggle('enabled','启用米缸预警','默认关闭。开启即允许定期查询余额、低余额主动联系主人和断粮时一次保底私聊。随生活总开关启停，宿主调试和试运行时暂停自动查询与发言。'),
        field('余额来源',select(o.source,sources,v=>change('source',v))),
        note('自动模式下 deepseek-account 使用 DSH 登录钱包，deepseek 和 deepseek-official 使用官方 API Key。其他提供方请手动选择。两种来源不会互相回退。修改后先保存，再立即查询。'),
        btn('保存来源和本页设置',()=>loadJar({patch:o}),true),
        num('seconds','查询间隔（秒）','15～3600，每 15 秒检查是否到期。'),
        field('账户币种',select(o.currency,{CNY:'人民币',USD:'美元'},v=>change('currency',v))),note('按所选币种的可用总额判断，不换汇。'),
        num('yellow','黄线','余额不高于此值时，偶尔在主人私聊中提供体感。'),
        num('red','红线','大于零且低于黄线。进入红线后可自主联系主人，也可沉默。')),
      block('情境与联动',num('hours','主动判断冷却（小时）','1～72，沉默也计入冷却。主人来信后本轮停止主动询问。'),
        num('wake','惊醒概率（%）','0～100，红线期间睡眠中只抽取一次。惊醒会真实结束睡眠，是否开口由 TA 决定。'),
        toggle('group','允许群聊吐槽','仅限宿主授权且已开放的群聊，随聊天提供脱敏提示，不主动群发。'),
        num('wait','等待主人（分钟）','1～1440，从首次主动判断起算，没有私聊回应才开放群聊提示。'),
        toggle('mood','心情联动','红线 −1，恢复 +1，受原生联动每日额度限制。'),
        field('断粮时暂停的请求',select(o.binding,{auto:'自动匹配余额来源',linked:'关联当前主模型',off:'只提醒，不暂停'},v=>change('binding',v))),
        note('仅 API 明确返回账户不可用时生效。自动只暂停与查询来源匹配的请求。登录钱包没有可用性标记，零余额按红线处理，不触发断粮保底或断粮停用。确认主模型共用余额时才选关联。'),
        toggle('economy','红线节流','另行开启后，处于红线时暂停定时找乐子和画室。断粮时按上方关联规则处理。聊天和断粮保底提醒不受此设置限制。')),
      block('断粮保底',note('仅官方确认账户不可用时，跳过模型和睡眠拦截，向主人私聊提交一次。仍受宿主发送限制，恢复可用后重置。'),
        area(o.text,v=>change('text',v),200,3),
        note('1～200 字。只填希望直接发给主人的文字。'),btn('保存米缸设置',()=>loadJar({patch:o}),true),note(jarMsg)),
      block('模拟预览 · 不发消息，不写状态',...jar.previews.map(t=>note(t)),note('断粮 · '+o.text)),
      block('最近事件',...s.logs.map(x=>note(new Date(x.at).toLocaleString()+' · '+x.text))))
  }
  function nativePage(){
    const n=nativeView
    const refresh=btn('刷新联动状态',()=>loadNative())
    if(!n)return block('原生联动',refresh,note(nativeMsg||'读取中…'))
    const setting=(key,label,help,max)=>field(label,max?select(n.settings[key],Object.fromEntries(Array.from({length:max+1},(_,i)=>[i,String(i)])),v=>loadNative({patch:{[key]:Number(v)}})):
        switchFor(label,n.settings[key],v=>loadNative({patch:{[key]:v}}),busy),help,key)
    const copy=()=>{if(window.confirm('按所选范围创建一个新人格，包含私人数据。不会切换人格或改变发送模式。继续吗？'))loadNative({action:'copy',current:n.current,...copyOptions})}
    return h('div',null,
      block('当前连接 · '+(n.name||'未选择人格'),refresh,note(nativeMsg),
        note('已载入接口 · '+(n.services.join(' / ')||'暂无')+' · 出站 '+n.tier+' · 主情绪 '+(n.emotion||'暂无')),
        note('睡眠或暂离拦截 · '+(n.resting?'是':'否')+'　近期发言冷却 · '+(n.recent?'是':'否')),
        note('设置即时保存。接口载入不代表功能已开启。定时让位需要配套宿主补丁。')),
      block('人格与记忆',n.warning&&note(n.warning),
        setting('persona','参考人格风格','从当前人格卡筛选简短的性格、爱好和语气描述，用于私人创作、日记、梦境、观点及军师。不会改写人格卡。'),
        setting('spaceMemory','空间发表记忆与回看复习','本插件真实发表成功后将短说说或作品标题、章节记入当前人格的自身经历，可能在聊天中被想起。回看仅加深已有匹配记忆，不导入旧帖。关闭不影响回看活动本身。'),
        setting('ownEvents','记录 TA 自己的经历','默认开启。通过 AuraBot 的经历接口记录阅读摘要、创作进度、休息与零食等，不绑定到主人的人物档案。可能出现在主人私聊的近期经历中。不会提交日记、内心独白或聊天原文。'),
        setting('diaryMemory','日记取材与回看复习','默认开启。写日记时参考宿主聊天梗概、近期私聊印象和事实，保留记忆编号。回看时仅复习确实想起的有效条目，最多两条。关闭后仍按会话从聊天流水取材，不再读取或复习记忆条目。'),
        setting('memory','记录重要照顾','仅控制照顾事件，默认开启。将真实的主人照顾事件提交给原生记忆，同一事件 24 小时内去重。面板投喂和照顾仅标记为面板操作，不写入主人照顾记忆。关闭后不影响宿主自己的聊天记忆。'),
        ...Object.entries({memory:'复制原生记忆',life:'复制生活存档',content:'包含私人日记、作品与阅读记录',logs:'包含插件调试记录'}).map(([k,label])=>
          (copyOptions.life||!['content','logs'].includes(k))&&flag(label,copyOptions[k],v=>setCopyOptions({...copyOptions,[k]:v}),null,'copy-'+k)),
        action('快速复制人格',copy,!n.canCopy),
        note('需先在 AuraBot 认领数据。复制后刷新人格列表并切换到试运行副本。不会复制外观、宿主会话、待发送消息或登录凭据。规则设置仍共用。')),
      block('主动交流与作息',
        setting('sleep','睡眠和暂离时让位','市场版在主人和白名单私聊提示系统主动搭话时只回 [沉默]，独立于工具场景开关，仍会调用模型。补丁 01a 还能提前跳过目的引擎定时搭话和部分自驱任务。关闭本项仍保留基础体感和外发拦截。'),
        setting('gap','近期发言冷却（分钟）','主人私聊近期已有回复时，推迟目的引擎定时搭话（需补丁 01a），跳过生活分享和归来续聊。好友按各自私聊活动判断。0 表示关闭本项。',60),
        setting('topics','留下闲聊话题','在生活回忆开启时，主人闲聊及目的引擎（后者需补丁 01b）可参考当天 6 小时内未主动分享的普通活动。不会自动补发。'),
        note('代发 · '+(n.queued?'等待宿主结果':'无')+'　待聊 · '+(n.pending.join('、')||'无'))),
      block('心情',
        setting('emotion','按情绪选活动','参考原生主情绪，例如好奇时更常看百科。原有心情高低和体感权重仍生效。'),
        setting('moodCap','每日生活心情变化额度','乐子清单高级设置中调整各项数值，增减均按绝对值计入。同类一小时内只算一次。0 关闭新增反馈，原有生理反馈独立。',15)),
      block('最近联动',...(n.logs.length?n.logs.map(x=>note(date(x.at)+' · '+x.kind+' · '+x.why)):[note('暂无记录')])))
  }
  const [artTab,setArtTab]=useState('小说')
  const [art,setArt]=useState(null)
  const [piece,setPiece]=useState(null)
  const [artMsg,setArtMsg]=useState('')
  const [sketch,setSketch]=useState('')
  const [filterArt,setFilterArt]=useState('')
  async function studioCall(body){
    setBusy(true)
    try{
      const r=await call('/studio',body||{})
      if(!r?.ok)throw Error(r?.message||'画室读取失败')
      if(r.work){setPiece(r.work);setArtMsg('');return}
      setArt(r);setPiece(null)
      setArtMsg(r.connection?(r.connection.installed?'本机文件就绪':r.settings.modelDir?'请检查已保存的生图根目录':'未设置生图根目录')+' · '+(r.connection.online?r.connection.idle?'已连接，队列空闲':'已连接，队列忙':'ComfyUI 未运行'):r.message||'')
    }catch(e){setArtMsg(e.message)}finally{setBusy(false)}
  }
  useEffect(()=>{if(tab==='创作')studioCall()},[tab])
  function artPage(){
    const tabs=h('div',{style:flex},tabBar(['小说','画室','作品库','分享','生图引擎'],artTab,setArtTab,busy),btn('刷新作品',()=>studioCall()))
    if(!art)return block('创作',tabs,note(artMsg||'正在读取画室…'))
    const o=art.settings,w=piece
    const set=(key,value)=>setArt({...art,settings:{...o,[key]:value}})
    const setting=(key,label,help,large=false)=>field(label,typeof o[key]==='boolean'?switchFor(label,o[key],v=>set(key,v),busy):
      large?area(o[key],v=>set(key,v),4096,key==='loraList'?8:2):
      inputBox({type:typeof o[key]==='number'?'number':'text',style:{...style,width:typeof o[key]==='number'?110:260},value:o[key],onChange:e=>set(key,typeof o[key]==='number'?Number(e.target.value):e.target.value)}),help,key)
    function gallery(){
      if(!w)return block('作品库 · '+art.works.length+' 件',field('查看',select(filterArt,{'':'全部','paint':'独立绘画','book':'小说与图文','draft':'创作中','done':'已完成'},setFilterArt)),
        note('选择作品查看正文、插图、分享预览或修改完成状态。旧书按当前存档中仍有记录的段落和章节收录。'),
        ...art.works.filter(x=>!filterArt||(filterArt==='paint'?!x.book:filterArt==='book'?x.book:filterArt==='done'?x.done:!x.done)).map(x=>h('div',{key:x.id,style:row},
          h('div',null,x.heading+(x.image?' · 有图':''),note(date(x.at)+' · '+(x.done?'已完成':'创作中')+' · '+(x.result||x.check||'未分享'))),btn('查看作品',()=>studioCall({action:'view',id:x.id})))))
      const change=(k,v)=>setPiece({...w,[k]:v})
      return block(w.heading,btn('返回列表',()=>setPiece(null)),
        field('替换图片（最大 700 KB）',inputBox({type:'file',accept:'image/png,image/jpeg,image/webp',disabled:busy,onChange:e=>{
          const file=e.target.files?.[0]
          if(!file)return
          if(file.size>700000)return toast('图片超过 700 KB')
          if(!window.confirm('替换图片并取消自动待发？'))return
          const reader=new FileReader()
          reader.onload=()=>studioCall({action:'image',id:w.id,image:String(reader.result).split(',')[1]})
          reader.readAsDataURL(file)
        }})),
        w.src&&h('img',{src:w.src,alt:w.title,style:{display:'block',maxWidth:'100%',maxHeight:640,margin:'12px auto'}}),
        h('p',{style:{whiteSpace:'pre-wrap',lineHeight:1.8}},w.text),
        w.image&&h('details',null,h('summary',null,w.type+' · 自查 '+w.check+' · 出图 '+w.attempt+' 次'),note((w.engine||'Krea2')+(w.self==null?'':w.self?' · TA 出镜':' · 未标记本人出镜')),note(w.prompt),w.engine!=='AuraBot'&&note('种子 '+w.seed+' · '+w.params.size+' · '+w.params.steps+' 步 · CFG '+w.params.cfg),w.params.loras&&h('pre',{style:{whiteSpace:'pre-wrap'}},w.params.loras)),
        w.book&&!w.withImage&&btn('为这篇补画插图',()=>studioCall({action:'illustrate',id:w.id})),
        field('展示标题',inputBox({value:w.title,maxLength:60,onChange:e=>change('title',e.target.value)})),
        flag('作品已完成',w.done,v=>change('done',v)),
        note('按单件作品或篇章标记，改为完成时未分享的作品获得一次新的分享机会。原 Word 文档不变。'),
        w.fan&&note(w.sourceGroup?'同人仅可分享到共同来源群 '+w.sourceGroup+'，仍须加入允许的群号。':'无法确定唯一共同来源群，禁止群聊分享。'),
        flag(w.fan?'允许发到来源群':'允许发到群、白名单查阅片段和完工后发空间',w.public,v=>change('public',v)),
        note('确认正文和配图适合公开后再开启。改名或补图会撤销单件授权。分享页的空间批量授权独立生效。'),
        btn('保存作品信息',()=>studioCall({action:'edit',id:w.id,title:w.title,done:w.done,public:w.public}),true),
        block('分享预览 · 按已保存内容',h('p',{style:{whiteSpace:'pre-wrap'}},w.caption),note(w.withImage?'一并发送上方图片':w.image?(w.book?'配图未通过自查，只分享文字。':'自查未通过，此画仅保存在本地。'):'仅发送文字'),note(w.reason||'未分享'),note('聊天只分享创作近况和本件可用配图，不附小说正文。'),
          w.serial&&note('空间连载 · '+w.serial),
          w.uncertain&&h('div',{style:flex},...[true,false].map(posted=>btn(posted?'确认已发表':'恢复待发',()=>{if(window.confirm(posted?'确认已在空间看到本篇？':'确认空间没有本篇？恢复后可能再次投稿。'))studioCall({action:'resolveSpace',id:w.id,posted})}))),
          w.spaceText&&h('details',null,h('summary',null,'空间投稿预览 · '+w.spaceText.length+' 字 · '+w.spacePics.length+' 张图'),note(w.spaceResult||'未投稿'),note(w.spacePics.join('、')),h('pre',{style:{whiteSpace:'pre-wrap'}},w.spaceText)),
          !w.targets.length&&note('暂无可用渠道。请检查调试与试运行、权限、作息和自查结果。'),
          ...w.targets.map(to=>btn('分享至 '+to,()=>{if(window.confirm(to==='空间'?'确认发表本次空间预览的内容和配图？':'确认将聊天近况发送到 '+to+'？'))studioCall({action:'share',id:w.id,to})}))),
        btn('移除作品',()=>{if(window.confirm('移除作品库记录并删除本地配图？原小说 Word 文件保留。'))studioCall({action:'remove',id:w.id})}))
    }
    const content=artTab==='小说'?novelPage():artTab==='作品库'?gallery():artTab==='分享'?block('所有作品共用',
      setting('owner','主人私聊','只向当前主人开放，同人作品还受小说设置限制。'),
      setting('groups','允许的群号','多个群号用逗号隔开，留空关闭。须在宿主白名单和开放场景内。未逐件授权时只可主动提及写作或画画，不带标题、正文和图片。同人仍限唯一共同来源群。',true),
      setting('space','QQ 空间总开关','默认关闭。允许自主分享后可自动发帖。须开启宿主空间日记，沿用宿主可见范围。长篇按章连载，微小说一次发完。每次只发下一篇已完成且获准的正文和本篇配图。新写的每章自动标为完成，无需等全书完结。'),
      setting('dailySpace','每日找点东西发空间','每天最多一次模型选题，可以不发。候选包括心情、近 7 天新记录的读帖感想、梦境及对应配图、获准的画作和小说下一篇。不直接发布私人日记。与宿主空间日记各自排程。'),
      setting('dailyLife','纯日常分享','默认开启。当天有适合公开的已完成活动时，加入每日空间候选。TA 可选最多三件事，只用固定短语拼成文字，不带配图、原文或人物。不会额外发一条。'),
      setting('spaceHour','每日选题起始小时','0～23，默认 20 点。睡眠、暂离或冷却时顺延到当天可用时段，跨日不补发。'),
      note(art.spaceStatus||'尚无每日选题记录'),
      setting('spaceOriginal','允许已完成原创发表到 QQ 空间','包括独立绘画和已完成的原创篇章。关闭后仅允许单独授权的已完成原创。'),
      setting('spaceFan','允许已完成同人发表到 QQ 空间','关闭后禁止同人发空间。开启后空间读者可能包括原型所在群以外的人，群聊授权不受影响。'),
      setting('done','完成后分享欲（%）','0～100。适用于独立画作、微小说和长篇结尾。'),
      setting('draft','创作中分享欲（%）','0～100。长篇前三章与未完作品使用此概率。'),
      note('开启自主生活和允许自主分享后，创作近况结合心情判断一次，最多选择一个可用渠道。24 小时内遇到冷却会延后，不重复抽取。每天最多自动提交两次聊天近况，空间独立选题，提交后送达未知也不重发。手动分享不抽概率，仍遵守冷却。')):
      artTab==='画室'?block('闲时画画',
        setting('enabled','启用画室','默认关闭。启用后可使用闲时画画、小说配图和试画。引擎在生图引擎页切换，聊天绘图委托仍走宿主。'),
        setting('limit','每日任务上限','1～30。仅成功任务计数，重画不另计。调试可跳过本项。'),
        setting('requestLimit','每日生图请求上限','1～60，默认 4。每个人格按本地日期计数，两种引擎共用。试画、失败请求和重画均计次，调试也受限。聊天委托不计入。'),
        setting('gap','间隔（分钟）','1～1440，成功后起算，失败至少暂停 15 分钟。'),
        note('每次找乐子画画只选一类。各类在 0 到对应权重之间独立抽数，最大者胜出。权重 0～100，设 0 或没有素材时跳过。写完章节不再立即出图。'),
        setting('readArt','独立画作 · 阅读权重','从有效阅读灵感中抽一条，参考摘要和感想。'),
        setting('diaryArt','独立画作 · 日记权重','从有效日记、梦境灵感中抽一条，不含重读小说。'),
        setting('cover','IP 画作 · 新书封面权重','选择尚无封面的首章或完整微小说。'),
        setting('illustrate','IP 画作 · 章节插图权重','从第二章开始选取无图篇章，每篇最多一张。'),
        setting('story','看图写故事概率（%）','开新书时参考最近完成的独立画作描述，不调用视觉模型。'),
        setting('selfCheck','视觉自查','默认开启。会把生成的完整图片交给宿主配置的视觉模型（可能在远端），重画后再检查一次，可能产生费用。明确 FAIL 且请求额度充足时用当前引擎重画一次，原生接口可能再次计费。未确认或仍失败只保存在本地。')):
      block('生图引擎',
        setting('localKrea','本地 Krea2 总开关','默认关闭。关闭并保存后，画室新任务全部使用 AuraBot 原生生图配置，画面提示词可能发给外部服务并计费。两种引擎失败均不跨引擎重试。'),
        setting('modelDir','生图根目录','填写包含 venv 和 ComfyUI 的可信本机绝对路径，保存后生效。仅连接已运行的 127.0.0.1:8188 服务可留空。检查连接使用已保存的路径，不启动服务。'),
        setting('autoStart','按需启动','服务未开启时使用本地 venv 启动，只监听本机。'),
        setting('keepRunning','画完保留进程','关闭时只退出自己启动且队列空闲的进程，释放显存。'),
        field('画布尺寸',select(o.size,{'832x1216':'竖幅 832 × 1216','1216x832':'横幅 1216 × 832','1024x1024':'方形 1024 × 1024'},v=>set('size',v))),
        ...['krea2Unet','krea2Clip','krea2Vae','krea2Sampler','krea2Scheduler'].map((k,i)=>setting(k,['底模','文本编码器','VAE','采样器','调度器'][i],'使用 ComfyUI 中已安装的名称。')),
        setting('krea2Steps','采样步数','1～40，默认 8。'),setting('krea2Cfg','CFG','0.1～15，默认 1。'),
        setting('styleFix','画风前缀','附加到每次正向提示词。',true),setting('krea2Negative','负向提示词','需要避免的内容，可留空。',true),
        setting('loraList','LoRA 链','每行一个相对模型名:强度，# 开头的行忽略。行首加 @self 和空格的 LoRA 只在构思中明确标注 TA 出镜时加载。',true),
        note('idle-paint 的大肥鱼角色权重仅供选用。DSH 自动下载失败时可手动下载，按实际路径另加一行，例如 @self Krea2/deepseek_whale_girl_outfits_krea2_character_r32_clean.safetensors:0.6'),
        h('a',{href:'https://civarchive.com/models/2697171?modelVersionId=3370723',target:'_blank',rel:'noopener noreferrer'},'下载大肥鱼角色 LoRA ↗'),
        btn('检查本地连接',()=>studioCall({action:'status'})),area(sketch,setSketch,900,3),note('试画按已保存引擎执行，可能计费，不自动分享。直接使用填写的描述，画 TA 时加上 <self>1</self>，默认不加载角色 LoRA。'),
        btn('按已保存引擎试画',()=>studioCall({action:'draw',prompt:sketch})))
    return h('div',null,tabs,note('今日成功 '+art.count+'/'+o.limit+' · 生图请求 '+art.requests+'/'+o.requestLimit+' · '+(art.job?'进行中 · '+art.job:art.error||art.last||'空闲')),note(artMsg),content,
      !['小说','作品库'].includes(artTab)&&btn('保存画室与分享设置',()=>studioCall({action:'settings',patch:o}),true))
  }

  const novelPage=()=>block('当前作品',
      note('TA 每次自己选篇幅。长篇按起承转合写四章，前三章待续，第四章完结。短篇一次写完，不打断长篇。'),
      note(state.novel.chapters?'长篇《'+state.novel.longTitle+'》 · '+state.novel.chapters+'/4 章 · '+(state.novel.chapters===4?'完结':'待续'):'长篇未动笔'),
      note(state.novel.parts?'最近短篇《'+state.novel.title+'》':'暂无短篇'),
    h('div',{style:{marginTop:10}},'灵感池 '+j.ideas+' 条 · '+(j.cast.length?'同人角色 '+j.cast.join('、'):'暂无同人角色'),
      state.novel.chapters>0&&state.novel.chapters<4&&action('暂搁当前长篇',()=>{if(window.confirm('保留当前进度和 Word 文件，新书重新抽选角色？'))manage('/novel/new',{}).then(()=>studioCall())})),
      data?.plans.map((plan,i)=>plan&&h('details',{key:i},h('summary',null,(i?'长篇':'短篇')+'角色与灵感'),plan.cast.map((c,k)=>h('p',{key:k},c.name+' · '+c.role+' · '+c.traits.join('、'))),note(plan.ideas.join(' / ')))))
  const [vault,setVault]=useState(null)
  const [category,setCategory]=useState('history')
  const [records,setRecords]=useState(null)
  const [editing,setEditing]=useState(null)
  const [memo,setMemo]=useState('')
  const [targetCard,setTargetCard]=useState('')
  const [copyOptions,setCopyOptions]=useState({memory:true,life:true,content:true,logs:false})
  const sections={history:'生活流水',joy:'今日次数',cooldowns:'项目间隔',entries:'私人日记',ideas:'灵感池',dreams:'梦境',events:'身体记录',opinions:'观点',readings:'阅读原文',works:'作品与章节',links:'联动日志',sources:'照顾事件',outbound:'未确认投递'}
  const names={text:'正文',title:'标题',summary:'摘要',wish:'愿望',body:'帖子正文',detail:'内容',reflection:'感想',opinion:'阅读观点',confidence:'置信度（0～1）',topic:'主题',artThought:'创作感想',doneCount:'今日已完成次数',why:'记录'}
  async function loadVault(action,extra={}){
    setBusy(true)
    try{
      const r=await call('/profiles',action?{...extra,action,profileId:vault?.id,kind:extra.kind||category}:undefined)
      if(!r?.ok&&!r?.rolledBack)throw Error(r?.message||'无法访问存档')
      if(action==='list'){setRecords(r);setEditing(null);return}
      setVault(r);setEditing(null);setRecords(null)
      if(r.message)toast(r.message)
      if(action){
        reload();controls();inspect()
        if(['edit','remove','clear','add','reset'].includes(action)){
          const page=await call('/profiles',{action:'list',profileId:r.id,kind:category,page:records?.page})
          if(page.ok)setRecords(page)
        }
      }
    }catch(e){toast(e.message)}finally{setBusy(false)}
  }
  useEffect(()=>{if(tab==='存档')loadVault()},[tab])
  function vaultPage(){
    if(!vault)return block('存档与数据',btn('读取存档',()=>loadVault()))
    const v=vault,mb=n=>(n/1048576).toFixed(2)+' MB'
    function confirmAction(text,action,args){if(window.confirm(text))loadVault(action,args)}
    const choose=k=>{setCategory(k);setEditing(null);setRecords(null);loadVault('list',{kind:k})}
    const removable=['entries','ideas','history','events','dreams','links'].includes(category)
    return h('div',null,
      block('当前人格 · '+v.scope,
        note('创建于 '+date(v.meta.created)+' · 最近启动 '+date(v.meta.started)+' · '+v.meta.recovery),
        note('存档 '+mb(Object.values(v.files).reduce((a,b)=>a+b,0))+' · '+(v.busy?'任务运行中，维护操作请稍后再试':'可维护')),
        h('details',null,h('summary',null,'分项占用与迁移统计'),...Object.entries(v.files).map(([key,n])=>note(key+' · '+mb(n))),note('旧档未能确认归属的分项条数 '+JSON.stringify(v.dropped))),
        h('div',{style:flex},btn('立即保存',()=>loadVault('save')),btn(v.paused?'退出维护模式':'进入维护模式',()=>loadVault(v.paused?'resume':'pause'),v.paused),btn('刷新',()=>loadVault())),
        note('维护期间暂停新定时任务，当前对话与已开始的任务仍可完成。重启或切卡自动退出。切卡会自动换档。作息规则、账号、权限和频率设置全局共享。切卡前请保存草稿。')),
      block('数据管理',
        h('div',{style:flex},...Object.entries(sections).map(([k,n])=>btn(n,()=>choose(k),!!records&&k===category))),
        note('关系阶段与冲突在「关系」，性别和 MBTI 在「表达」，身体数值在「生理」。作品图片及发表确认在「创作」，原生会话在「调试」。'),
        note('修改只更新当前档，已发布内容和宿主记忆保持原样。删除、清空及重置前自动备份。'),
        records&&h('div',null,h('div',{style:flex},note('共 '+records.total+' 条 · 第 '+(records.page+1)+' 页'),
          records.page>0&&btn('上一页',()=>loadVault('list',{page:records.page-1})),
          records.total>(records.page+1)*10&&btn('下一页',()=>loadVault('list',{page:records.page+1})),
          removable&&btn('清空本类',()=>confirmAction('清空当前人格的'+sections[category]+'？','clear')),
          category==='works'&&btn('核对并补齐当前小说索引',()=>loadVault('rebuild')),
          category==='ideas'&&btn('添加灵感',()=>setEditing({values:{text:''}}))),
          ...records.items.map(r=>h('div',{style:row,key:r.index},
            h('div',{style:{flex:1,minWidth:140,overflowWrap:'anywhere'}},String(r.label).slice(0,70),r.at>0&&note(date(r.at)),r.detail&&note(r.detail)),
            Object.keys(r.values).length>0&&btn('查看与修改',()=>setEditing(r)),
            removable&&btn('删除',()=>confirmAction('删除这条记录？','remove',r)),
            ['cooldowns','joy'].includes(category)&&btn(category==='joy'?'重置睡前判定':'重置间隔',()=>confirmAction(category==='joy'?'清除睡前判定？已有当日日记仍会防重。':'清除该项目及本轮活动等待时间？','reset',r))))),
        editing&&block('修改 · '+sections[category],
          category==='works'&&note('同一本书的章节统一改名，修改后关闭该作品的公开分享与自动待发。'),
          ...Object.entries(editing.values).map(([k,v])=>h('div',{key:k},note(names[k]||k),area(String(v),value=>setEditing({...editing,values:{...editing.values,[k]:value}}),records.fields[k]>1?Math.max(10,records.fields[k]):10,k==='body'||k==='text'?9:2))),
          btn('保存更改',()=>loadVault(editing.index===undefined?'add':'edit',editing),true),btn('取消',()=>setEditing(null)))),
      block('快照与导入导出',note('后台空闲时执行。恢复前自动备份，最多保留五份。照护效果按快照的原到期时间恢复。宿主心情与记忆、已发送回执、QQ 限频、用量及全局设置不回滚。待发送和待续聊任务会清空。'),
        area(memo,setMemo,80,1),h('div',{style:flex},btn('创建快照',()=>loadVault('snapshot',{note:memo})),btn('导出存档',()=>loadVault('export',{note:memo}))),
        note('本机导出目录 '+v.exports+'。导入时将完整导出文件夹放回此目录，刷新后选择同一人格的存档。包含私人数据，请妥善保管。'),
        ...v.snapshots.map(x=>h('div',{key:x.id,style:row},note(date(x.at)+' · '+x.note+' · '+mb(x.bytes)),
          btn(x.root==='exports'?'导入':'恢复',()=>confirmAction('恢复此存档并暂停旧任务？','restore',{id:x.id,root:x.root})),
          btn('删除',()=>confirmAction('永久删除该快照？','delete',{id:x.id,root:x.root}))))),
      block('其他人格与复制',...v.profiles.map(x=>note(x.scope+' · '+date(x.saved||x.started||x.created))),
        note('选择同一主人的空白人格。复制生活数据，不复制待发任务、登录信息和宿主聊天记录。需要同时复制人格卡与原生记忆时，使用「原生联动」。'),
        select(targetCard,{'':'选择人格',...Object.fromEntries(v.cards.map(c=>[c.id,c.name||c.id]))},setTargetCard),
        btn('复制生活存档',()=>confirmAction('复制当前档至所选人格？包含私人数据。','copy',{target:targetCard}))))
  }
  const [allCards,setAllCards]=useState(false)
  const [span,setSpan]=useState(1)
  const [origin,setOrigin]=useState('')
  const [report,setReport]=useState(null)
  const [revision,refreshUsage]=useState(0)
  useEffect(()=>{
    if(tab!=='用量')return
    let live=true
    setReport(null)
    call('/usage',{days:span,source:origin,allCards}).then(r=>{
      if(live)setReport(r?.ok?r:{problem:r?.message||'无法读取用量'})
    }).catch(e=>{if(live)setReport({problem:e.message})})
    return ()=>{live=false}
  },[tab,span,origin,revision,allCards])
  function usagePage(){
    const header=h('div',{style:flex},
      ...[1,7,30].map(n=>btn(n===1?'今日':'近 '+n+' 天',()=>setSpan(n),span===n)),
      btn(allCards?'所有人格合计':'当前人格',()=>setAllCards(!allCards)),btn('刷新用量',()=>refreshUsage(v=>v+1)))
    if(!report?.ok)return block('独立请求用量',header,note(report?.problem||'读取中…'))
    const {total:t,items,fees}=report
    const yuan=n=>'¥'+n.toFixed(6)
    const vector=items.find(x=>x.task==='向量检索与索引')
    const match=items.find(x=>x.task==='观点匹配')
    const text=items.filter(x=>x!==vector&&x!==match)
    const sum=k=>text.reduce((n,r)=>n+r[k],0)
    const max=Math.max(1,...text.map(r=>r.input+r.output))
    const fmt=n=>n.toLocaleString('zh-CN')
    return h('div',null,header,
      block('宿主账本 · 所有人格的独立用量',
        report.warning?note(report.warning):!t.records?note('所选日期暂无可归属的账单记录。'):
          h('div',null,h('strong',null,'输入 '+fmt(t.in)+'　输出 '+fmt(t.out)+' Token'),
            note('缓存读取 '+fmt(t.cached)+' · 缓存写入 '+fmt(t.written)+' · '+t.records+' 条记录')),
        note('按北京时间自然日只读 AuraBot 账本。缓存单列，不重复合计。含手动调用，账本可能延迟更新或缺少记录，以下筛选只影响插件明细。')),
      fees&&block('💰 DeepSeek 参考费用 · 所有人格',
        h('div',{style:row},h('strong',null,fees.priced?yuan(fees.peak+fees.offPeak):'暂无可计价记录'),'当前'+fees.current),
        fees.priced>0&&h('div',null,
          h('p',null,'高峰 '+yuan(fees.peak)+'　空闲 '+yuan(fees.offPeak)),
          note('输入未命中及缓存写入 '+yuan(fees.miss)+' · 缓存命中 '+yuan(fees.hit)+' · 输出 '+yuan(fees.output))),
        note('已计价 '+fees.priced+' 条 · 未计价 '+fees.unpriced+' 条。仅折算账本中的 Flash / V4 Pro 独立请求，未知模型或缺少用量、时间的记录不计入金额。'),
        note(fees.schedule+'按每条记录的时间和 '+fees.snapshot+' 单价快照估算，第三方渠道可能不同，实际扣费以服务商账单为准。'),
        fees.calendarUnknown&&note('部分年份未收录节假日，按普通工作日和周末估算。')),
      block('功能明细 · 可见文本估算',
        field('请求来源',select(origin,{'':'全部','运行':'自动与聊天触发','手动':'面板操作与调试'},setOrigin)),
        note('仅统计本模块启用后额外发起的模型请求。宿主普通对话、工具续轮、米缸查询、本地出图均不计。'),
        report.error&&note(report.error),
        h('p',null,sum('calls')+' 次请求 · 失败或空返回 '+sum('failed')+' 次 · 约 '+fmt(sum('input')+sum('output'))+' Token'),
        ...text.map(r=>h('div',{key:r.task,style:{marginBottom:12}},
          h('div',{style:row},h('strong',null,r.task),r.calls+' 次 · 约 '+fmt(r.input+r.output)+' Token'),
          h('progress',{max,value:r.input+r.output,style:{width:'100%',accentColor:'var(--ab-sea)'}}),
          note('输入约 '+fmt(r.input)+' · 输出约 '+fmt(r.output)+' · 平均 '+Math.round(r.ms/Math.max(1,r.calls))+' ms · 失败或空返回 '+r.failed))),
        note('按可见字符粗估，图片、隐藏上下文及宿主内部重试不纳入估算。请求次数与账单条数可能不同。保存最近 30 个有记录的日期，仅写入汇总。')),
      block('观点匹配效率',
        note('匹配机会 '+(match?.eligible||0)+' · 实际注入 '+(match?.adopted||0)+' · 超时跳过 '+(match?.expired||0)),
        note('匹配包含缓存命中和本地筛选，手动预览不计入实际注入。超时停止等待，已发出的请求仍可能产生费用。'),
        note('向量检索与索引调用 '+(vector?.calls||0)+' 次，批处理按批次计，未折算 Token。')))
  }
  const [voiceView,setVoiceView]=useState(null)
  const [voiceTab,setVoiceTab]=useState('基础')
  const [spoken,setSpoken]=useState('你回来啦，我还以为你今天不来了呢。')
  const [direction,setDirection]=useState('刚睡醒，起初轻声迷糊，听见对方后渐渐放松，带一点笑意。')
  const [clips,setClips]=useState([])
  const [voiceNotice,setVoiceNotice]=useState('')
  async function voiceCall(action){
    setBusy(true)
    setVoiceNotice(action==='preview'?'正在本地合成…':'')
    try{
      const saved=voiceView?.settings
      const r=await call('/breeze',action?{action,settings:saved,text:spoken,tone:direction}:undefined)
      if(!r?.ok)throw Error(r?.message||'无法读取语音设置')
      const {sample,...rest}=r
      setVoiceView({...rest,health:r.health||voiceView?.health})
      setVoiceNotice(r.message||'')
      if(sample)setClips(old=>[{sample,title:action==='reference'?'参考原音':r.names[saved.engine]+' · '+spoken.slice(0,40),tone:action==='reference'?'':saved.dynamic?direction:'自然朗读'},...old].slice(0,3))
    }catch(e){setVoiceNotice(e.message)}finally{setBusy(false)}
  }
  useEffect(()=>{if(tab==='语音'&&!voiceView)voiceCall()},[tab])
  function breezePage(){
    if(!voiceView)return block('声线与演绎',note(voiceNotice||'读取中…'),btn('重新读取',()=>voiceCall()))
    const {settings:o,names,health,owned,active,native,module:voiceModule,rows}=voiceView
    const key=o.engine,p=o[key]
    const set=patch=>setVoiceView(old=>({...old,settings:{...old.settings,...patch}}))
    const update=patch=>set({[key]:{...p,...patch}})
    const check=(label,name,desc,profile=false)=>flag(label,(profile?p:o)[name],v=>(profile?update:set)({[name]:v}),desc)
    const num=(label,name,min,max,desc,profile=false,step=1)=>field(label,inputBox({type:'number',disabled:busy,style:{...style,width:130},min,max,step,value:(profile?p:o)[name],onChange:e=>(profile?update:set)({[name]:e.target.value===''?'':Number(e.target.value)})}),desc)
    const text=(label,value,change,help,max=500)=>field(label,area(value,change,max,2),help)
    const tabs=tabBar(['基础','模型','音色','演绎试听','运行记录'],voiceTab,setVoiceTab,busy)
    const audioList=()=>h('div',null,...clips.map((c,i)=>h('div',{key:i,style:{marginTop:12}},note(c.title),note(c.tone),h('audio',{controls:true,style:{maxWidth:'100%'},src:c.sample}))),clips.length>0&&btn('清空试听',()=>setClips([])))
    const sections={
      '基础':()=>block('聊天合成',
        check('启用 Breeze 接管','enabled','需要 AuraBot 语音模块、语音总开关与生活总开关同时开启。接管后优先于原生引擎和其他本地 TTS，失败只回退文字。关闭恢复原引擎。'),
        voiceView.supportsTone===false&&note('当前宿主缺少可识别的语气解析支持，已暂停插入 tone 规则。普通语音和面板试听仍可用。'),
        check('动态演绎','dynamic','主聊天模型给每条语音单独写演绎指令，不额外调用模型。仅在允许使用规则的聊天场景提示。未给语气或宿主自动转语音时使用基础指令。'),
        num('语气上限（字）','limit',10,120,'10～120，超长部分截断。不会朗读语气。'),
        num('启动及合成超时（秒）','timeout',10,180,'10～180，含冷启动时间。服务未就绪、繁忙或合成失败时发回正文。'),
        note('是否发语音、语音概率、群聊权限和消息间隔沿用 AuraBot 设置。试听不会发送 QQ。')),
      '模型':()=>block('本地服务',btn('检测两个服务',()=>voiceCall('status')),
        ...Object.keys(names).map(k=>h('div',{style:row,key:k},h('div',null,names[k]+' · 127.0.0.1:'+o[k].port,
          note((health?.[k]?.status||'未检测')+(owned===k?' · 插件管理':''))),btn(k===key?'已选择':'选择此模型',()=>set({engine:k}),k===key))),
        num('所选模型端口','port',1024,65535,'仅连接本机。C++ 默认 8780，官方版 8772。两个端口需不同。',true),
        h('div',{style:flex},btn('启动所选服务',()=>voiceCall('start')),owned&&btn('停止 '+names[owned],()=>voiceCall('stop'))),
        text('语音根目录',o.modelDir,modelDir=>set({modelDir}),'填写包含 Breeze-TTS-2.cpp 或 breeze-tts 的可信本机绝对路径。参考 WAV 放在根目录的 refs 子目录。只连接外部服务且不用本地 WAV 时可留空。'),
        check('按需自动启动','autoStart','合成时若服务离线，自动启动所选引擎。只管理自己启动的进程，切换引擎或路径前先停止旧服务。'),
        num('空闲后退出（分钟）','idle',0,120,'0～120，0 表示保持运行。插件管理的语音进程驻留时暂停新绘画（含手动），需要画画时可先停止语音服务，绘画中语音回退文字。外部进程不自动关闭。')),
      '音色':()=>block(names[key]+' · 独立参数',
        text('基础声线指令',p.instruction,v=>update({instruction:v}),'建议只描述稳定的音色特征。合成时追加当条语气，两者都空时由模型自然朗读。'),
        key==='cpp'&&text('已保存音色 ID',p.voiceId,v=>update({voiceId:v}),'可选。填写后优先使用 C++ 服务端音色，不再上传下方参考音频。',100),
        text('参考 WAV 文件',p.ref,v=>update({ref:v}),'填目录内文件名或绝对路径，最大 12 MB。目录 '+voiceView.refs),
        text('参考音频转录',p.transcript,v=>update({transcript:v}),'与音频内容一致。两项都清空可改用文字设计声线。默认留空。'),
        btn('试听参考原音',()=>voiceCall('reference')),
        num('CFG 引导强度','scale',1,5,'1～5。建议从 2 开始，过高可能失真或增加耗时。',true,0.1),
        check('每次随机种子','random','关闭后固定种子，便于比较不同演绎指令。',true),
        num('固定种子','seed',0,2147483647,'0～2147483647 的整数，随机模式下忽略。',true),audioList()),
      '演绎试听':()=>block('本地试听 · 不发 QQ',
        text('朗读正文',spoken,setSpoken,'只填要念出来的内容，无需语音标签。',1200),
        text('当条语气',direction,setDirection,o.dynamic?'按当前语气上限截取。':'动态演绎已关闭，本次忽略。',120),
        h('div',{style:flex},btn('生成试听',()=>voiceCall('preview'),true),btn('复制参数',async()=>{
          try{await navigator.clipboard.writeText(JSON.stringify({engine:key,...p,text:spoken,tone:o.dynamic?direction.slice(0,o.limit):''},null,2));setVoiceNotice('已复制')}catch{setVoiceNotice('剪贴板不可用')}
        })),note('使用当前未保存的设置，可能启动本地模型。保留本次面板最近三条音频。'),audioList()),
      '运行记录':()=>block('运行与调试',check('记录最近 12 次请求','record','保存开启后记录聊天正文和试听参数，在当前人格保留最近 12 条。关闭并保存会清除记录。'),
        h('div',{style:flex},btn('刷新记录',()=>voiceCall('status')),btn('清空记录',()=>voiceCall('clear'))),
        note(voiceView.lastError||'暂无合成错误'),...rows.map((r,i)=>h('details',{key:i},
          h('summary',null,date(r.at)+' · '+names[r.key]+' · '+(r.preview?'试听':'聊天')+' · '+r.ms+' ms · '+(r.error?(r.preview?'失败':'回退文字'):'合成成功')),
          note(r.text),note('原始语气 · '+(r.raw||'无')),note('实际指令 · '+(r.instruction||'自然朗读')),note('端口 '+r.port+' · 音色 '+r.ref+' · CFG '+r.scale+' · 种子 '+r.seed),r.error&&note(r.error))))
    }
    return h('div',null,tabs,
      note('已生效 · '+(active&&voiceModule?'Breeze 接管':!voiceModule?'原生语音模块未加载':!native?'原生语音总开关已关闭':'未接管')+'　当前编辑 · '+names[key]),
      sections[voiceTab](),note(voiceNotice),
      h('div',{style:flex},btn('保存全部语音设置',()=>voiceCall('save'),true),btn('重载已保存值',()=>voiceCall())))
  }
  const installPrompt=`请帮我安装「此间 · Meanwhile」个人增强补丁。先只做下载和说明，等我选择后再安装。
1. 只读核对本机 DSH、AuraBot、Meanwhile 版本和已装补丁。仅从作者仓库的 GitHub Releases（https://github.com/ChenXingLing/Meanwhile/releases）自行下载与市场版匹配的 meanwhile-extras-v<版本>.zip，解压到模块目录之外。展示来源和版本。若仓库尚未发布增强包，请提醒我等待发布。没有匹配包或校验不符就停下，不要用同名项目替代。
2. 阅读增强包 README.md，把「选哪项补丁？」中每项的详细说明完整发给我，包括不装的影响、安装效果、依赖、风险及还原方式。说明试运行会写入真实会话，01a 至 01d 和 02 会改宿主源码。逐项讲清 01 的作息与冷却、生活话题、工具策略和多气泡间隔。01c 只提供工具过滤接口，另配策略模块和名单才会限制继承工具。
3. 分别询问我是否安装「试运行增强」「01a 作息与冷却」「01b 生活话题」「01c 工具策略」「01d 多气泡间隔」「02 Breeze 动态语气」，等我明确回复。六项独立可选，每项单独确认，按文件名只应用选定的完整补丁，不能打包默认同意。未同意的项目一律不装，不额外安装策略模块或改权限。
4. 我选好后请按增强包 README 的「一键安装」生成器说明操作。把增强包解压到桌面上全新、长期保留的独立文件夹。你负责查找可独立运行的 Node.js 22.2+、Git（仅宿主补丁需要）和实际安装路径。只对已同意且未安装的项目运行 one-click.mjs prepare 生成「一键安装.bat」，全部跳过则不生成。不要直接安装，不要运行 bat 或 apply，不要关闭 DSH。检查失败先说明原因，不绕过检查，不擅自安装依赖。
5. 告诉我已选项目、跳过项目、桌面文件夹和脚本的准确位置。只需引导我从托盘完全退出 DSH，双击「一键安装.bat」，看到成功后重新打开 DSH。不要让我手动输入命令。提醒我保留文件夹和备份，失败时保留提示并发给你。`
  const copyInstallPrompt=async()=>{
    try{await navigator.clipboard.writeText(installPrompt)}
    catch{return toast('无法访问剪贴板，请展开下方提示词手动复制')}
    toast('已复制，请粘贴到 DSH 对话中')
  }
  const masterSwitch=()=>flag('插件总开关',state.enabled,setEnabled,
        state?.enabled
          ? `开着 · 今天自己玩了 ${state.today.done}/${state.today.max} 次 · 下次活动检查 ${state.nextWakeAt ? fmt(state.nextWakeAt) + '（' + state.nextWakeBy + '）' : '还没定'}`
          : '总开关已关闭，聊天提示、工具和自主活动均暂停。可在调试页模拟启用。')
  const pages={
    '主页':()=>h('div',null,
      block('🐳 当你不在的时候，你的大肥鱼在做什么？',
        h('p',null,'她会赖床、读小说、画画、写日记，也会主动与你分享今天的趣事。集自主生活、拟人作息、长期记忆、情感关系与创作分享于一体，让大肥鱼在日复一日的经历中，逐渐拥有属于自己的人生。'),
        h('p',null,h('em',null,'「在你与我交谈的间隙，生活从未停止。」')),
        masterSwitch(),
        note('初次使用已有的人格，建议先备份原生记忆。主动分享和自动发表需另行授权。'),
        h('div',{style:flex},...['概览','生活','场景','原生联动'].map(name=>btn(name,()=>changeTab(name))))),
      block('🧩 个人补丁建议',
        note('市场版可独立使用。以下增强均为可选项，面板不会自动安装或修改宿主。'),
        field('🌙 01a · 作息与冷却',note('市场版在睡眠和暂离时提示模型主动搭话只回 [沉默]，仍有调用消耗，也可能误发。01a 可提前跳过定时搭话，兼顾近期发言冷却。')),
        field('💭 01b · 生活话题',note('让目的引擎在主动找主人时参考近期未分享的生活片段。')),
        field('🛠️ 01c · 限制继承的 DSH 工具',note('QQ 会话可能继承 DSH 的文件操作、命令执行等工具。即使关闭 Meanwhile 的场景工具，这些工具仍可能可用。长任务的进度、日志和多条回复可能增加 QQ 风控风险。')),
        note('只想日常聊天？建议安装 01c 并另配支持 tool/policy 的策略模块，按场景只保留需要的工具。还想通过 QQ 指挥大肥鱼干活？给主人私聊保留相应工具。'),
        note('01c 只提供过滤接口，不附带策略模块。未配置策略或留空允许名单不会自动屏蔽全部工具。配置后到「调试 → 宿主会话」查看新请求的实际工具表。'),
        field('💬 01d · 多气泡间隔',note('默认将间隔调至原来的 5 倍，减少密集连发，可自行调整。')),
        field('🎙️ 02 · Breeze 动态语气',note('普通语音可沿用宿主。想让语气随对话变化，可单装 02 并配置 Breeze。')),
        field('试运行增强 · 可单独安装',note('在调试页模拟 QQ 消息。会进入宿主会话，可能调用工具、消耗额度和写入记忆。')),
        note('把提示词发给大肥鱼，选好项目后等它生成「一键安装.bat」。从托盘退出 DSH → 双击安装 → 成功后重新打开 DSH。保留安装文件夹和备份。'),
        btn('点我复制提示词让大肥鱼帮你安装',copyInstallPrompt),
        h('details',null,h('summary',null,'查看或手动复制安装提示词'),
          h('textarea',{className:'ab-textarea',rows:8,readOnly:true,value:installPrompt,onFocus:e=>e.target.select()})))),
    '语音':breezePage,'用量':usagePage,'原生联动':nativePage,'米缸':ricePage,
    '知识库':()=>h(KnowledgePanel,{toast}),
    '调试':debugPage,
    '生理':()=>h('div',null,note('生理设置独立保存，请在离开此页前点击本页保存。总开关关闭时停止生理接管。主动晚安、饥饿提醒及暂离续聊等需先在生活页允许生理事件主动私聊。睡眠或暂离时收到的消息仍可在恢复后回复。睡眠启用后将替代生活页的固定安静时段。'),h(PhysiologyPage,{toast,reload})),
    '关系':()=>block('当前关系 · '+j.stages.find(s=>s.id===j.stage)?.name,
      field('手动调整（即时生效）',select(j.stage,Object.fromEntries(j.stages.map(s=>[s.id,s.name])),stage=>{if(window.confirm('确定调整关系阶段？较低阶段会清除冲突记录。'))manage('/set-stage',{stage})})),
      data&&note('始于 '+date(data.stageSince)+' · '+config.conflicts[data.emotion.conflict]+' · '+config.intent[data.emotion.upgradeIntent]+' · '+config.flirt[data.emotion.flirt]),
      h('p',null,data?.emotion.summary||'尚无情感摘要'),note(data?.emotion.conflictNote),
      h('div',{style:flex},btn('评估关系',()=>manage('/check')),data&&btn('编辑情感记录',()=>open('emotion',data.emotion)),btn('刷新',inspect)),note(j.check),note('升级与降级难度越高，需要的证据和停留时间越多。自动评估不消耗生活活动额度。')),
    '表达':()=>note('性别与 MBTI 跟随当前人格存档，其余表达规则全局共享。只对已开放的主人私聊生效。MBTI 随语气提示注入，心情阈值也影响生活分享。'),
    '日记':()=>block('私人日记 · '+j.count+' 篇',h('div',{style:flex},btn('写今日日记',()=>manage('/journal/write')),btn('刷新',inspect)),
      h('details',null,h('summary',null,'今天的日记从哪里取材？'),
        note('从上次正式就寝取材至本次睡前，首次从当日零点开始。跨零点仍算同一晚，半夜被叫醒和后续活动留给下一篇。仅写一次，手动提前写也算。'),
        note('交流 · 主人私聊、各白名单私聊、各允许群聊分开取材，包含双方发言。优先采用已有完整日梗概，没有时结合近期印象、事实和聊天流水。消息过多时每个会话分别节选，跳过已遗忘和拒绝记忆的对象。试运行预览标为未发送。'),
        note('自身经历与感受 · 补充宿主记录的其他自身经历。参考当前心情、关系背景与最近一次当日关系变化。可以记流水账，也可以只写最重要的一件事，由 TA 决定。'),
        note('回看旧日记 · 随机选一篇，记下当下感想。允许分享时仅用心情短句，不发送日记或聊天原文。记忆联动见原生联动页。'),
        note('阅读与思考 · 贴吧、知乎、小红书（含群聊与白名单现场阅读，不含面板试读）用标题、摘要、感想和已采纳观点，不放帖子原文。百科记词条，重读和胡思乱想记感受。'),
        note('创作 · 小说记篇名、进度和少量虚构片段，画作记成功出图的类型、标题和感想。排队和失败不算完成。'),
        note('身体与生活 · 休息、正餐、零食、投喂、照顾、不适、暂离归来、睡醒、梦境和米缸预警。梦单独标明，加餐合并去重。'),
        note('分享 · 记录已确认的活动分享和作品、空间发布。跳过调度、测试改值和未确认的发送。'),
        note('公开范围 · 纯日常只取逛平台、翻百科、写作、绘画、重读、休息和零食的固定短语。不会读取私人日记正文。其他空间选题仍按各自规则取材。')),
      data?.entries.map(e=>h('details',{key:e.day,style:{padding:'10px 0'}},h('summary',null,e.day+'  '+(e.summary||e.text.slice(0,22))),h('p',{style:{whiteSpace:'pre-wrap'}},e.text),note(e.wish),btn('编辑日记与计划',()=>open('diary',e))))),
    '灵感':()=>block('灵感池 · 有效 '+j.ideas+' 条',note('过期内容不参与创作，下次添加素材时清理。'),
      data?.ideas.slice().reverse().map((v,i)=>h('div',{key:i,style:row},h('div',{style:{flex:1}},v.text,v.summary&&note('原帖摘要 · '+v.summary),note((({read:'阅读',dream:'梦境',review:'重读自己的小说'})[v.source]||'日记')+' · '+date(v.at))),btn('编辑',()=>open('idea',v))))),
    '诊断':()=>block('最近一次主人私聊注入',btn('刷新记录',inspect),note(date(data?.last?.at)),h('pre',{style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}},data?.last?.text||'本次运行尚无记录'),
      note('上次关系评估 · '+date(data?.auto.lastDoneAt)+' · '+(data?.auto.day||'')+' 尝试 '+(data?.auto.attemptsToday||0)+' 次'),note('最近工具构建（过滤前） · '+(state.lastBuild?.names.join('、')||'无'))),

    '创作':artPage,
    '存档':vaultPage,
    '阅读':()=>    state && h('div',{style:{marginBottom:14}},
      block('读帖方式',
        h('div',{style:flex},btn('随机选一篇',()=>readingOption('interestRead',false),!state.interestRead),btn('TA 按兴趣选',()=>readingOption('interestRead',true),state.interestRead)),
        note('优先未读，跳过可识别的置顶。兴趣模式最多将 10 个候选标题交给模型选编号，通常多一次调用，失败改为随机。候选不进记忆和阅读记录。'),
        flag('允许形成新观点',state.readOpinion,on=>readingOption('readOpinion',on)),
        note('每次读到正文后调用一次模型，将摘要和个人感想存入灵感，创作时使用感想。开启后可在同一次调用中形成一条非核心私人观点，需开启观点库。试读和聊天工具也遵循这些规则。')),
      h('strong',null,'阅读账号'),
      h('p',{className:'ab-small ab-muted'},'在官网窗口点击登录并扫码，确认成功后自动关闭。状态来自上次检查。'),
      (state.browsers||[]).map(b=>h('div',{key:b.id,style:{padding:'8px 0',borderBottom:'1px solid var(--ab-line)'}},
        h('div',{style:{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}},
          h('strong',null,b.label),
          h('span',{style:{flex:1,color:['login','verify','unknown','error'].includes(b.status)?'var(--ab-warn)':'inherit'}},b.message),
          ...[['login','扫码登录'],['read','试读'],['clear','清除登录']].map(([action,label])=>
            button(label,()=>browser(b.id,action),false,{key:action,disabled:b.busy||busy}))),
        b.titles?.length>0&&h('div',{className:'ab-small ab-muted'},b.titles.join(' · ')))),readingHistory()),
    '场景':()=>{
      const rules=rulesDraft??state.groupRules
      return h('div',null,block('💬 群聊专属规则 · 在群里',
        flag('启用群聊专属规则',rules.enabled,enabled=>setRulesDraft({...rules,enabled}),'普通群聊和主人权限群共用，不进入私聊或后台。独立于下方工具开关，受插件总开关控制。'),
        note('所有人格和群共用，请勿填写私人信息。留空不注入。若人格卡已有相同内容，请只保留一份。'),
        area(rules.text,text=>setRulesDraft({...rules,text}),8000,12),
        h('div',{style:flex},button('保存群聊规则',()=>saveRules(),true,{disabled:busy||!rulesDraft}),btn('恢复默认文案',()=>saveRules(true)))),
      block('场景工具控制 · 修改后立即保存',
      h('p',null,'关闭会移除该场景的生活工具，并停用该场景的主人私聊关系提示与生活回忆。仅工具保留基础描述，工具及使用规则会附加操作建议。'),
      note('纯聊天、无工具和内部思考等场景锁定关闭。群聊和白名单私聊开放限额投喂、现场阅读与百科查询。小说创作仅限主人私聊和自主活动。'),
      Object.entries(state.scenes).map(([id,label])=>h(ui.Row,{key:id,label},
        h('select',{className:'ab-select',style,disabled:busy||id==='blocked',value:state.selected[id],onChange:async e=>{
          setBusy(true)
          try{
            const r=await call('/scene',{id,mode:Number(e.target.value)})
            if(!r?.ok) throw Error('保存失败')
            setErr(r.count===null?'请重建会话刷新工具':'')
            reload()
          }catch(e){setErr(e.message)}finally{setBusy(false)}
        }},state.modes.map((m,i)=>h('option',{key:i,value:i},m))))),
      state.lastBuild && h('p',null,'最近构建（过滤前） '+state.scenes[state.lastBuild.id]+' · '+(state.lastBuild.names.join(', ')||'无工具'))))},
    '概览':()=>block('今日生活',
    masterSwitch(),
      state.activityPause&&note('定时活动暂停 · '+state.activityPause+'。面板手动调用仍可能产生用量。'),
      block('今日状态 · '+state.bodyStatus,note(j.stages.find(s=>s.id===j.stage)?.name+' · 心情 '+(j.mood.available?j.mood.value:'未知')+' · 日记 '+j.count+' 篇 · 灵感 '+j.ideas+' 条'),
        j.wish&&h('p',null,'今天的小愿望 · '+j.wish),
        state.browsers.filter(b=>['login','verify','error','unknown'].includes(b.status)).map(b=>h('p',{key:b.id},b.label+' · '+b.message)),
        h('div',{style:flex},btn('关系管理',()=>changeTab('关系')),btn('阅读账号',()=>changeTab('阅读')),btn('保存进度',()=>changeTab('存档')))),
    state && card('🎡','乐子清单',
      h('p', { className: 'ab-small ab-muted', style: { marginBottom: 4 } }, '乐子清单（点「歇了」暂停这项，点错了再点「记回来」就恢复）'),
      note('闲时自主找乐子 · '+(state.enabled&&state.autoLife?'开启':'关闭')),
      field('今日找乐子 '+state.today.done+' / '+state.today.max+' 次',h('div',{style:flex},
        action('−1',()=>changeLimit(-1),state.today.max<=1),action('+1',()=>changeLimit(1),state.today.max>=100))),
      flag('调试 · 忽略乐子次数和间隔',state.joyDebug,on=>manage('/pool/debug',{on})),
      note('重载后关闭。无法绕过每日生图请求上限。仍计数，包含自主活动、绘画和加餐。继续遵守作息、饥饿状态和发言冷却。'),
      note('🌌 回看自己的空间读取当前账号旧帖，仅生成私人感想。候选概率在生活页调整，记忆开关见原生联动。'),
      note('回看旧日记默认低概率进入候选。到日记页设置出现和分享概率。'),
      note('每日上限 1～100 次，点击即保存。自主活动、聊天找乐子和玩一次共享额度。'),
      note('「玩一次」直接执行指定项目，跳过空闲等待和工具冷却。成功计入每日额度，仍遵守作息和项目限制。'),
      state.joys.map((j) => h('div', { key: j.id, style: { ...flex, background: 'var(--ab-hover)', borderRadius: 8, padding: '5px 10px', marginBottom: 4, opacity: j.on === false ? 0.45 : 1 } },
        h('span', { style: { flex:'1 1 150px', fontSize:13 } }, ({paint:'🎨',novel:'✍️',tieba:'📖',zhihu:'💬',xhs:'📕',wiki:'📚',rest:'☁️',snack:'🍪',review:'🔖',spaceReview:'🌌',reread:'📔'}[j.id]||'🌱')+' '+j.name, j.on === false && h('span', { className: 'ab-small ab-muted', style: { marginLeft: 6 } }, '（歇了）'), j.ok === false && h('span', { className: 'ab-small ab-muted', style: { marginLeft: 6 } }, j.blocked?'（暂不可用 · '+j.blocked+'）':'（暂不可用）')),
        h('span', { className: 'ab-small ab-muted' }, `兴趣 ${j.weight} · ${j.reason||""} · 上次 ${ago(j.lastAt)}`),
        action('玩一次',()=>playJoy(j.id),busy||!j.on||!j.ok||!state.enabled||(!state.joyDebug&&state.today.done>=state.today.max)),
        btn(j.on===false?'记回来':'歇了',()=>toggle(j.id)),
      )),
      btn(effects?'收起高级设置':'高级设置',()=>setEffects(effects?null:state.joyEffects)),
      effects&&block('活动完成后的变化',
        note('心情 −5～5，精力 −20～20，正数增加，负数消耗，0 关闭。画画通过自查后才结算。精力需开启生理精力系统。心情受原生联动的每日额度和同项一小时冷却限制。'),
        ...state.joys.filter(j=>effects[j.id]).map(j=>h('div',{key:j.id,style:row},j.name,
          ...['心情','精力'].map((k,i)=>h('label',{key:k},k+' ',inputBox({type:'number',style:{...style,width:78},min:i?-20:-5,max:i?20:5,value:effects[j.id][i],onChange:e=>{
            const pair=[...effects[j.id]];pair[i]=e.target.value===''?'':Number(e.target.value)
            setEffects({...effects,[j.id]:pair})
          }}))))),
        h('div',{style:flex},btn('保存联动',saveEffects,true),btn('恢复默认值',()=>setEffects(state.joyDefaults))))),

    h('p', { className: 'ab-small ab-muted', style: { marginBottom: 4 } }, '她这一天的痕迹（每道闸的判定都在，能回答"她今天为什么没醒"）'),
    !history.length && h('p', { className: 'ab-small ab-muted' }, '还没有痕迹——她可能还在睡'),
    h('div', { style: { maxHeight: 320, overflowY: 'auto' } },
      history.map((it, i) => {
        const dot = it.event === 'share' ? shareText(it) : (GATE_DOT[it.event]?.text || it.event)
        const color = GATE_DOT[it.event]?.color
        return h('div', { key: i, style: rowStyle },
          h('span', { className: 'ab-small ab-muted', style: { flexShrink: 0 } }, fmt(it.at)),
          h('span', { style: { color, flexShrink: 0, fontSize: 13 } }, dot),
          h('span', { className: 'ab-small', style: { color: 'var(--ab-sub)' } },
            [it.joy, it.gate && `（${it.gate}）`, it.detail && `：${String(it.detail).slice(0, 60)}`].filter(Boolean).join('') || ''))
      })))
  }
  return h(ui.Card,{title:'🐳 此间 · Meanwhile · '+tab},nav,
    err&&h('p',{role:'alert',style:{color:'var(--ab-err)'}},err),
    dirty&&h('div',{style:{...flex,padding:'12px 0'}},note('待保存设置 '+Object.keys(draft).length+' 项（含其他分页）'),btn('放弃草稿',()=>setDraft({})),btn('保存所有设置',()=>manage('/configure',{patch:draft}),true)),
    state&&config?h('div',{key:tab,style:{paddingTop:12}},pages[tab]?.(),tab==='创作'&&artTab!=='小说'?null:settings,templates,editor()):note('正在读取设置…'))
}
