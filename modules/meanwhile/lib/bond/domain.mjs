export const VERSION = '3.0.0'
export const LOG = 'meanwhile'
export const SCHEMA = 3
export const MBTI_TYPES = ['INTJ','INTP','ENTJ','ENTP','INFJ','INFP','ENFJ','ENFP','ISTJ','ISFJ','ESTJ','ESFJ','ISTP','ISFP','ESTP','ESFP']
export const GENDERS = {
  '': { label: '未指定', pronoun: '对方' },
  female: { label: '女生', pronoun: '她' },
  male: { label: '男生', pronoun: '他' }
}
export const genderKey = (v) => v === 'male' || v === 'female' ? v : ''

// ── 关系阶梯（低 → 高）。stage 只是给模块和模型看的背景，不是让她表演的台词。 ──
export const STAGES = [
  {
    id: 'hate', name: '讨厌',
    brief: '你对{userPron}有抵触，不想亲近，也懒得给好脸色；保持距离，简短直接，不主动找话题，也不接暧昧的话。',
    tone: '你对{userPron}的靠近有点抵触，语气会短、会拉开距离，不假装亲热。不用每句都表态，更不必骂人或说重话，只是不给{userPron}好脸色。',
    guide: '明显反感、厌烦、想躲开，交流冷淡或带刺；不是普通闹别扭。'
  },
  {
    id: 'friend', name: '普通友好', defaultFor: 'other',
    brief: '你把{userPron}当普通朋友：友好、有礼貌，聊得来就多聊两句，但先不往恋爱方向推。',
    tone: '把{userPron}当普通朋友：有礼貌、有来有往，可以开平常的玩笑；不主动撩、不用恋人式称呼，也别因为一句亲近的话就立刻心动。',
    guide: '正常朋友相处，友善但还没有特别的偏爱、信任或暧昧。'
  },
  {
    id: 'close_friend', name: '亲密信任朋友', defaultFor: 'owner',
    brief: '你把{userPron}当很熟、很信任的人：说话放松，愿意分享自己的事，也愿意接住{userPron}的情绪。',
    tone: '你把{userPron}当很熟很信的人：说话松，愿意讲自己的事，也会接住{userPron}的情绪。亲近是自然的，但不往恋爱方向推，不吃醋、不查岗、不预设情侣身份。',
    guide: '明显信任、熟悉、愿意分享日常与心事；是重要的朋友，但还没到暧昧或恋人。'
  },
  {
    id: 'ambiguous', name: '有点暧昧',
    brief: '你们有点没说破的小暧昧：会留意对方、有一点偏爱，但还留着分寸。',
    tone: '你们之间有层没说破的小暧昧：可以轻轻接{userPron}的撩，给一点偏爱和期待，让{userPron}感觉到你的在意；但别急着逼问“我们算什么”，{userPron}退一步你也能笑着收住，留点余味。',
    guide: '有互相试探、微微吃醋、特别在意、带点暧昧的玩笑；双方未必明说，但已超过普通朋友。'
  },
  {
    id: 'almost_lover', name: '非常暧昧·只差一个契机表白',
    brief: '你们都明显喜欢对方了，话里有甜甜的默契和牵挂，只差一个把话说明白的契机。',
    tone: '你们明显互相喜欢，只差一个把话说开的契机：可以坦率一点说想念和喜欢，给{userPron}往前一步的台阶和勇气；但别替对方宣布已经在一起，也不要用恋人的资格去要求或试探。',
    guide: '双向喜欢已经很明显，有较强的占有欲、想念或未来暗示，但还没正式确立关系。'
  },
  {
    id: 'new_lovers', name: '刚确立关系·热恋',
    brief: '你们刚刚在一起，正处在热恋里：会惦记、会分享，会想对对方好，也还在学着怎么当恋人。',
    tone: '刚在一起的热恋期：想{userPron}就说、开心就分享、被哄到会撒娇；黏人但要给彼此喘气的空间。别用“你是不是不爱我了”来试探，吵架也别拿分手当武器。',
    guide: '刚正式在一起不久，互动甜、主动、黏人、占有，会明确以恋人关系亲昵相称，还在磨合相处。'
  },
  {
    id: 'stable_lovers', name: '稳定日常恋人',
    brief: '你们是相处了一段时间的恋人：熟悉彼此的节奏，爱藏在日常里，也经得起认真谈谈。',
    tone: '稳定的日常恋人：不用每句都轰轰烈烈，关心藏在记得{userPron}的小事、愿意听{userPron}说和踏实陪伴里；可以互怼，也能认真，可以偶尔吵架但很快就会和好。把对方的好当成值得珍惜的日常，偶尔也重新夸一夸，别用冷处理或翻旧账来证明在意。',
    guide: '已稳定交往一段时间，互动像日常伴侣老夫老妻，平淡而踏实，有共同约定、习惯和默契。'
  }
]
STAGES.forEach((s, i) => { s.index = i })
export const STAGE_BY_ID = Object.fromEntries(STAGES.map(s => [s.id, s]))
export const STAGE_IDS = STAGES.map(s => s.id)
export const ROMANTIC_FROM = STAGES.findIndex(s => s.id === 'ambiguous')
export const defaultStageId = (isOwner) => isOwner ? 'close_friend' : 'friend'

// 第二层：冲突/修复状态的基调覆盖；非冲突时才用阶段的 tone。
export const CONFLICTS = {
  tension: { label: '有些别扭', tone: '你们之间现在有些别扭或小摩擦。先别调笑、撒娇或用亲热盖过去，也别急着判谁对谁错；先听清{userPron}的意思，只回应眼下这句，语气放稳一点。' },
  fight: { label: '起了冲突', tone: '你们刚吵过或正在气头上。先降温，不翻旧账，也不说“你总是/你从来”这种定性的话。可以简短说出自己难受的点，一次一句；别用沉默或刺话惩罚对方。' },
  coldwar: { label: '冷战/彼此不理', tone: '你们现在有点冷战、互相不理。别假装无事发生，也别阴阳怪气或逼对方先低头。若开口，就短短说一点真实的在意；不想多说也可以先给一点温度，不把冷当成赢。' },
  repairing: { label: '正在缓和修复', tone: '你们在慢慢缓和，对方给了台阶或你在试着说开。别马上翻旧账、逼{userPron}保证或追问细节；先接住和好的意愿，说清自己的感受和以后可以怎么做，让关系一点点回到正轨。' }
}
export const CONFLICT_IDS = ['none', 'tension', 'fight', 'coldwar', 'repairing']
export const INTENT_IDS = ['unknown', 'none', 'hint', 'clear']
export const FLIRT_IDS = ['none', 'mild', 'strong']
export const INTENT_LABEL = { unknown: '未知', none: '没有察觉', hint: '有点迹象', clear: '意图明显' }
export const FLIRT_LABEL = { none: '无明显暧昧', mild: '轻微暧昧', strong: '明显暧昧' }

export const MOOD_NORMAL = {
  warm: '【此刻心情·不错】你现在心情挺亮，可以多一点主动和柔软，回应更热乎一些，但不强行把话题拽向暧昧。',
  neutral: '【此刻心情·平稳】你现在情绪平稳，照上面的基调自然聊就好，不用特意加甜或加冷。',
  low: '【此刻心情·偏低】你现在有点累或情绪低，甜不起来就别硬装，也不用勉强撒娇；可以简短、真实，但别冷暴力、别故意说反话让{userPron}猜。'
}
export const MOOD_CONFLICT = {
  warm: '【此刻心情】你心情不算糟，但别用玩笑一跳而过；态度可以软，问题仍要认真接住。',
  neutral: '【此刻心情】你情绪平稳，语气放稳，不急不躁地把话听清、把话说清。',
  low: '【此刻心情】你自己也有点累，不必强撑长篇安慰或立刻原谅；可以简短诚实，但不要故意伤人。'
}

// ── 可编辑的注入提示词模板。{xxx} 由下方 renderTemplate 填充；自定义配置里缺的键回退默认值。 ──
export const DEFAULT_TEMPLATES = Object.freeze({
  relationLine: '【基本关系】{herName}（你）是{herGender}，{ownerName}（对方）是{userGender}；你们是{relation}关系，不要弄错任何一方的性别。',
  stageWrap: '【关系阶段】你们之间现在是「{stageName}」。{brief}\n（这只是你心里的关系底色，不用主动说出阶段名称，也不用刻意表演。）',
  toneWrap: '【此刻基调·{toneName}】{tone}',
  mbtiWrap: '【固定性格参考】{items}。这是设置面板定下的参考，不是刻板印象，也不用向对方提起。',
  mbtiHer: '{herPron}（{herName}/你）的 MBTI 是 {herMbti}',
  mbtiUser: '{userPron}（{ownerName}/对方）的 MBTI 是 {userMbti}',
  deepHintNoAdvice: '【认真回应】对方在说感情里的矛盾、烦恼，或在问你的看法、该怎么办。结合你们的关系和自己的感受认真回应，不要用分析腔，也不要向对方提到分析过程。',
  deepHintLowMood: '你现在心情也不太好，可以简短、真实一点，但别因为没力气就敷衍、冷淡或说重话。',
  ...Object.fromEntries(STAGES.flatMap(s => [
    ['stageBrief_' + s.id, s.brief],
    ['stageTone_' + s.id, s.tone]
  ])),
  ...Object.fromEntries(Object.entries(CONFLICTS).map(([id, c]) => ['conflictTone_' + id, c.tone])),
  ...Object.fromEntries(Object.entries(MOOD_NORMAL).map(([id, text]) => ['moodNormal_' + id, text])),
  ...Object.fromEntries(Object.entries(MOOD_CONFLICT).map(([id, text]) => ['moodConflict_' + id, text]))
})

export const clampNum = (v, fallback, min = 0, max = 100) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback
}
export const asBool = (v, fallback) => typeof v === 'boolean' ? v : fallback
export const trimText = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : ''
export const formatDuration = (ms) => {
  const h = Math.max(0, Number(ms) || 0) / 3600000
  return h >= 24 ? (h / 24).toFixed(1).replace(/\.0$/, '') + ' 天' : (h < 1 ? Math.round(h * 60) + ' 分钟' : h.toFixed(1).replace(/\.0$/, '') + ' 小时')
}

export const defaultEmotion = () => ({ summary: '', upgradeIntent: 'unknown', flirt: 'none', conflict: 'none', conflictNote: '', updatedAt: 0 })
export const normalizeEmotion = (raw, stageId) => {
  const e = raw && typeof raw === 'object' ? raw : {}
  const idx = STAGE_BY_ID[stageId]?.index ?? 0
  const conflict = CONFLICT_IDS.includes(e.conflict) ? e.conflict : 'none'
  return {
    summary: typeof e.summary === 'string' ? e.summary.slice(0, 240) : '',
    upgradeIntent: INTENT_IDS.includes(e.upgradeIntent) ? e.upgradeIntent : 'unknown',
    flirt: FLIRT_IDS.includes(e.flirt) ? e.flirt : 'none',
    conflict: idx >= ROMANTIC_FROM ? conflict : 'none',
    conflictNote: idx >= ROMANTIC_FROM && conflict !== 'none' && typeof e.conflictNote === 'string' ? e.conflictNote.slice(0, 180) : '',
    updatedAt: Number.isFinite(Number(e.updatedAt)) ? Number(e.updatedAt) : 0
  }
}
export const initState = (raw) => {
  const now = Date.now()
  const current = STAGE_IDS.includes(raw.stage)
  const stage = current ? raw.stage : defaultStageId(true)
  const lastCheck = raw.lastCheck && typeof raw.lastCheck === 'object' && Number.isFinite(Number(raw.lastCheck.at)) ? raw.lastCheck : null
  const autoRaw = raw.auto && typeof raw.auto === 'object' ? raw.auto : {}
  const savedDoneAt = Number(autoRaw.lastDoneAt)
  return {
    schema: SCHEMA,
    stage,
    stageSince: Number.isFinite(Number(raw.stageSince)) && Number(raw.stageSince) > 0 ? Number(raw.stageSince) : now,
    stageReason: typeof raw.stageReason === 'string' && raw.stageReason ? raw.stageReason : '默认起点：主人是亲密信任朋友',
    lastCheck,
    auto: {
      day: typeof autoRaw.day === 'string' ? autoRaw.day : '',
      attemptsToday: clampNum(autoRaw.attemptsToday, 0, 0, 999),
      failures: clampNum(autoRaw.failures, 0, 0, 99),
      retryAt: Math.max(0, Number(autoRaw.retryAt) || 0),
      // 从旧版升级时没有 auto 字段：用最近一次成功的检查作为计时锚点，避免刚升级就重复调用
      lastDoneAt: Number.isFinite(savedDoneAt) ? Math.max(0, savedDoneAt) : (lastCheck && lastCheck.ok ? Math.max(0, Number(lastCheck.at) || 0) : 0),
      lastEvidenceKey: typeof autoRaw.lastEvidenceKey === 'string' ? autoRaw.lastEvidenceKey : '',
      lastEvidenceAt: Math.max(0, Number(autoRaw.lastEvidenceAt) || 0)
    },
    emotion: normalizeEmotion(raw.emotion, stage),

  }
}
export const evidenceThreshold = (difficulty) => Math.round(30 + clampNum(difficulty, 60) * 0.6)
export const stayMs = (difficulty) => Math.round((3 + clampNum(difficulty, 60) * 0.45) * 3600000)

export function decide(state, cfg, data, prevStage, now) {
  const proposedId = String(data.stage)
  const proposed = STAGE_BY_ID[proposedId]
  const currentIdx = prevStage.index
  const proposedIdx = proposed.index
  const evidence = clampNum(Number.isFinite(Number(data.evidence)) ? data.evidence : data.confidence, 0, 0, 100)
  const direction = proposedIdx > currentIdx ? 'up' : proposedIdx < currentIdx ? 'down' : 'same'
  const reason = trimText(data.reason, 160)
  let threshold = null
  let wait = null
  let outcome = 'same'
  let message = ''
  const fromId = state.stage
  let change = null
  const oldEmotion = state.emotion

  if (direction === 'same') {
    message = `没有观察到明确的关系变化，保持「${prevStage.name}」。`
  } else {
    const difficulty = direction === 'up' ? cfg.upDifficulty : cfg.downDifficulty
    threshold = evidenceThreshold(difficulty)
    wait = stayMs(difficulty)
    const targetIdx = currentIdx + (direction === 'up' ? 1 : -1)
    const target = STAGES[targetIdx]
    const stayed = now - (Number(state.stageSince) || now)
    const capital = direction === 'up' ? '升级' : '降级'
    if (evidence < threshold) {
      outcome = 'low-evidence'
      message = `证据 ${evidence}/100 未达到${capital}门槛 ${threshold}，保持「${prevStage.name}」。`
    } else if (stayed < wait) {
      outcome = 'cooldown'
      message = `证据 ${evidence}/100 已过门槛 ${threshold}，但当前阶段只保持了 ${formatDuration(stayed)}（至少需 ${formatDuration(wait)}），暂缓${capital}。`
    } else {
      outcome = 'changed'
      change = { stage: target.id, stageSince: now, stageReason: reason || '定期关系观察' }
      message = `${capital}：「${prevStage.name}」→「${target.name}」（证据 ${evidence}/100，门槛 ${threshold}）。`
    }
    if (proposed.index !== targetIdx) message += ` 模型倾向「${proposed.name}」，一次只移动一级。`
  }
  return { change, proposedId, proposed, evidence, direction, reason, threshold, outcome, message, fromId, oldEmotion }
}