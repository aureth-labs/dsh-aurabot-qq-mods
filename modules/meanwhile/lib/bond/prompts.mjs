import { MBTI_TYPES, GENDERS, genderKey, STAGE_BY_ID, defaultStageId, CONFLICTS, INTENT_LABEL, FLIRT_LABEL, DEFAULT_TEMPLATES, clampNum, asBool } from './domain.mjs'
export function createPrompts(api, state, warn) {
  const rawHerName = () => {
    try {
      const current = String(api.config()?.persona?.current || '')
      if (!current) return ''
      const personas = api.core?.personas
      const read = personas?.read?.(current)
      if (read && String(read.name || '').trim()) return String(read.name).trim()
      const list = personas?.list?.()
      const found = Array.isArray(list) ? list.find(p => p && p.id === current) : null
      return String(found?.name || '').trim()
    } catch (e) { warn('人格读取',e); return '' }
  }
  const herName = () => rawHerName() || '她'

  // ── 运行配置 ──
  const readTemplates = (s) => {
    const custom = s?.promptTemplates && typeof s.promptTemplates === 'object' && !Array.isArray(s.promptTemplates) ? s.promptTemplates : {}
    const out = {}
    for (const key of Object.keys(DEFAULT_TEMPLATES)) {
      const raw = typeof custom[key] === 'string' ? custom[key] : DEFAULT_TEMPLATES[key]
      out[key] = raw
    }
    return out
  }
  const renderTemplate = (tpl, vars) => String(tpl ?? '').replace(/\{(\w+)\}/g, (m, key) => Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key] ?? '') : m)
  const readSettings = (s = api.settings()) => {
    const neutralAt = clampNum(s?.onDemandNeutralAt, 50)
    const warmAt = Math.max(clampNum(s?.onDemandWarmAt, 70), neutralAt)
    const herGender = genderKey(s?.herGender)
    const userGender = genderKey(s?.userGender)
    return {
      enabled: s?.enabled === true && s?.bondEnabled !== false,
      tone: asBool(s?.onDemandLight, true),
      deep: asBool(s?.onDemandDeep, true),
      
      warmAt, neutralAt,
      herMbti: MBTI_TYPES.includes(String(s?.herMbti || '')) ? String(s.herMbti) : '',
      userMbti: MBTI_TYPES.includes(String(s?.userMbti || '')) ? String(s.userMbti) : '',
      autoCheck: s?.autoCheckEnabled === true,
      checkHours: clampNum(s?.checkIntervalHours, 12, 1, 48),
      checkIdleMinutes: clampNum(s?.checkIdleMinutes, 30, 0, 720),
      checkDailyLimit: clampNum(s?.checkDailyLimit, 2, 0, 24),
      upDifficulty: clampNum(s?.upgradeDifficulty, 60, 0, 100),
      downDifficulty: clampNum(s?.downgradeDifficulty, 60, 0, 100),
      herGender, userGender,
      relation: !herGender||!userGender?'未指定':herGender === userGender ? '同性' : '异性',
      templates: readTemplates(s)
    }
  }
  const readMood = (cfg) => {
    try {
      if (api.has && !api.has('mood')) return { available: false, value: null, band: 'unknown' }
      if (api.config().mood?.enabled === false) return { available: false, value: null, band: 'unknown' }
      const v = Number(api.use('mood')?.state?.()?.value)
      if (!Number.isFinite(v)) return { available: false, value: null, band: 'unknown', }
      return { available: true, value: v, band: v >= cfg.warmAt ? 'warm' : v >= cfg.neutralAt ? 'neutral' : 'low' }
    } catch (e) { warn("心情读取",e); return { available: false, value: null, band: 'unknown' } }
  }

  // 只作用于主人私聊；保留原 love-mode 的这一边界。
  const isOwnerPrivateChat = (chat) => {
    const owner = String(api.config().ownerQQ || '')
    return Boolean(owner) && Boolean(chat) && chat.kind === 'private' && String(chat.userId || '') === owner
  }
  const isOwnerPrivateChatId = (chatId) => {
    const owner = String(api.config().ownerQQ || '')
    return Boolean(owner) && chatId === 'private:' + owner
  }
  // 主人的称呼属于 AuraBot 的个人设置，不写死在本模块里；没设置时用通用称呼。
  const ownerName = () => {
    const name = String(api.config().ownerName || '').trim()
    return name || '主人'
  }
  const currentStage = () => STAGE_BY_ID[state.stage] || STAGE_BY_ID[defaultStageId(true)]
  const templateVars = (cfg, extra = {}) => {
    const hg = GENDERS[genderKey(cfg.herGender)]
    const ug = GENDERS[genderKey(cfg.userGender)]
    return {
      herName: herName(), ownerName: ownerName(),
      herGender: hg.label, userGender: ug.label,
      herPron: hg.pronoun, userPron: ug.pronoun,
      relation: cfg.relation,
      ...extra
    }
  }
  const buildRelationLine = (cfg) => renderTemplate(cfg.templates.relationLine, templateVars(cfg)).trim()

  const fixedMbtiItems = (cfg) => {
    const vars = templateVars(cfg)
    const p = []
    if (cfg.herMbti) p.push(renderTemplate(cfg.templates.mbtiHer, { ...vars, herMbti: cfg.herMbti }))
    if (cfg.userMbti) p.push(renderTemplate(cfg.templates.mbtiUser, { ...vars, userMbti: cfg.userMbti }))
    return p.filter(Boolean)
  }
  const fixedMbtiLine = (cfg) => {
    const p = fixedMbtiItems(cfg)
    return p.length ? renderTemplate(cfg.templates.mbtiWrap, { ...templateVars(cfg), items: p.join('，') }) : ''
  }
  const buildStageLayer = (stage, cfg) => {
    const vars = templateVars(cfg)
    const brief = renderTemplate(cfg.templates['stageBrief_' + stage.id], vars)
    return renderTemplate(cfg.templates.stageWrap, { ...vars, stageName: stage.name, brief, guide: stage.guide })
  }
  const buildToneHint = (stage, moodBand, conflictStatus, cfg) => {
    const vars = templateVars(cfg)
    const lines = []
    const push = (text) => { const s = String(text ?? ''); if (s) lines.push(s) }
    if (conflictStatus && conflictStatus !== 'none' && CONFLICTS[conflictStatus]) {
      const c = CONFLICTS[conflictStatus]
      const tone = renderTemplate(cfg.templates['conflictTone_' + conflictStatus], vars)
      push(renderTemplate(cfg.templates.toneWrap, { ...vars, toneName: c.label, tone }))
      const m = cfg.templates['moodConflict_' + moodBand]
      if (m) push(renderTemplate(m, vars))
    } else {
      const tone = renderTemplate(cfg.templates['stageTone_' + stage.id], vars)
      push(renderTemplate(cfg.templates.toneWrap, { ...vars, toneName: stage.name, tone }))
      const m = cfg.templates['moodNormal_' + moodBand]
      if (m) push(renderTemplate(m, vars))
    }
    const fixed = fixedMbtiLine(cfg)
    if (fixed) push(fixed)
    return lines.join('\n')
  }
  const buildDeepHint = (mood, adviceEnabled, cfg) => {
    const vars = templateVars(cfg)
    let t = renderTemplate(cfg.templates.deepHintNoAdvice, vars)
    if (mood.band === 'low') {
      const low = renderTemplate(cfg.templates.deepHintLowMood, vars)
      if (low) t += (t ? '\n' : '') + low
    }
    return t
  }

  const emotionBrief = (e) => `摘要：${e.summary || '暂无'}；升级意图：${INTENT_LABEL[e.upgradeIntent] || e.upgradeIntent}；近期暧昧：${FLIRT_LABEL[e.flirt] || e.flirt}；冲突/修复：${e.conflict === 'none' ? '无' : (CONFLICTS[e.conflict]?.label || e.conflict)}${e.conflictNote ? '（' + e.conflictNote + '）' : ''}`

  return { herName, ownerName, templateVars, renderTemplate, readSettings, readMood, isOwnerPrivateChat, isOwnerPrivateChatId, currentStage, buildRelationLine, fixedMbtiItems, buildStageLayer, buildToneHint, buildDeepHint, emotionBrief }
}
