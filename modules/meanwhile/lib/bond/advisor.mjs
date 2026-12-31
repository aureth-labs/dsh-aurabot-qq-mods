import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ask, parseResult } from './runtime.mjs'
export function registerAdvisor(api, state, warn, dialogue, prompts) {
  const { templateVars, readSettings, currentStage, fixedMbtiItems, renderTemplate, emotionBrief, isOwnerPrivateChat } = prompts
  // ── 知识库 / 军师链 ──
  const REFS_DIR = join(api.dir||'.', 'assets', 'refs')
  const REF_CATALOG = [
    { tag: '接话延伸', file: '巧妙接话技巧：让沟通更流畅的实用指南.md', desc: '接住话题、自然延伸、留钩子' },
    { tag: '情绪感知', file: '为他人提供情绪价值：温暖且有效的回应指南.md', desc: '对方有情绪时怎么接：先确认再回应' },
    { tag: '调侃张力', file: '实战话术编排器：从一句回复到后续分支.md', desc: '设计一句话及后续走向，制造张力' },
    { tag: '主动框架', file: '场景感、松弛感与社交校准：从接话到关系推进.md', desc: '把握关系节奏、推进与校准' }
  ]
  const SKILL_TAGS = {
    '接话延伸': ['怎么回', '接话', '话题', '聊什么', '没话说', '冷场', '不知道说什么', '回复', '延伸', '接不住', '怎么聊'],
    '情绪感知': ['难过', '伤心', '开心', '生气', '委屈', '压力', '焦虑', '失眠', '心情', '情绪', '哭', '难受', '好累', '崩溃', 'emo', '烦', '睡不着', '堵', '批评', '骂', '太好了', '气死', '无聊', '郁闷', '高兴', '唉', '吵架', '冷战', '吃醋', '误会', '分手', '不理我', '冷淡', '矛盾', '别扭', '感情', '关系'],
    '调侃张力': ['撩', '调侃', '逗', '开玩笑', '暧昧', '心动', '撩我', '喜欢你', '想你', '想我', '笨蛋', '讨厌'],
    '主动框架': ['主动', '约会', '见面', '约你', '邀请', '安排', '计划', '框架', '带领']
  }
  const FALLBACK_SKILL = '接话延伸'
  const skillFileForTag = tag => REF_CATALOG.find(ref => ref.tag === tag)?.file
  const skillCache = {}
  function reference(file) {
    return skillCache[file] ??= readFileSync(join(REFS_DIR, file), 'utf8').slice(0, 3000)
  }
  function detectSkillTags(userText) {
    const t = String(userText || '')
    const hit = []
    for (const [tag, kws] of Object.entries(SKILL_TAGS)) if (kws.some(k => t.includes(k))) hit.push(tag)
    return hit
  }
  function buildSkillContext(userText) {
    let tags = detectSkillTags(userText)
    let fallback = false
    if (!tags.length) { tags = [FALLBACK_SKILL]; fallback = true }
    const selected = tags.slice(0, 2)
    const parts = ['【对话技巧参考】']
    for (const tag of selected) {
      const file = skillFileForTag(tag)
      try {
        parts.push(`【${tag}】\n${reference(file)}`)
      } catch (e) { warn('知识库读取', e) }
    }
    return { ctx: parts.length > 1 ? '\n' + parts.join('\n\n') : '', tags: selected, fallback }
  }

  let advisorCache = { key: '', at: 0, result: null }
  async function advisorChain(userText, chatId) {
    const key = JSON.stringify([chatId, state.stage, state.emotion.updatedAt, api.settings(), userText])
    if (advisorCache.key === key && Date.now() - advisorCache.at < 30000) return advisorCache.result
    const t0 = Date.now()
    const cfg = readSettings()
    const stage = currentStage()
    const dialog = (await dialogue(chatId, 12)).text
    const vars = templateVars(cfg)
    const profile = fixedMbtiItems(cfg)
    const kbList = REF_CATALOG.map((r, i) => `${i + 1}. ${r.desc}`).join('\n')
    const raw = await ask(api, {
      system: `你是恋爱对话军师，为「${vars.herName}（${vars.herPron}）」的下一句话做幕后分析。读懂对方意图，给出候选策略并选最优。只输出一个 JSON 对象，不要多余文字。`,
      text: api.personaStyle()+`【她的原则，仅供参考，不为讨好对方放弃原则】${api.principles?.()||"暂无"}\n【关系阶段】${stage.name}\n【模块内情感记忆】${emotionBrief(state.emotion)}\n${profile.length ? renderTemplate(cfg.templates.mbtiWrap, { ...vars, items: profile.join('，') }) + '\n' : ''}\n【最近对话】\n${dialog || '（无）'}\n\n【${vars.ownerName}刚说】${userText}\n\n【可选知识库】\n${kbList}\n0. 不需要\n\n输出 JSON：{"intent":"${vars.userPron}这句话可能的意图（一句）","emotion":"${vars.userPron}的情绪（一句）","candidates":[{"strategy":"候选策略（一句）","why":"为什么这样回（一句）","kb":知识库编号}],"best":最优候选序号从0开始,"guidance":"给${vars.herPron}的回复思路：2-3句口语化建议，像军师耳语，不要替${vars.herPron}写整句"}`,
      maxTokens: 500,
      temperature: 1
    }, 20000, '恋爱军师')
    const data = parseResult(raw, x => Array.isArray(x.candidates) && x.candidates.length &&
      x.candidates.every(c => typeof c?.strategy === 'string'))
    if (!data || !Array.isArray(data.candidates) || !data.candidates.length) throw new Error('军师链返回无效')
    const best = Math.min(Math.max(0, Math.trunc(Number(data.best)) || 0), Math.min(3,data.candidates.length) - 1)
    const chosen = data.candidates[best]
    let kbText = '', kbName = ''
    const kbIdx = Number(chosen?.kb) || 0
    if (Number.isInteger(kbIdx) && kbIdx >= 1 && kbIdx <= REF_CATALOG.length) {
      const ref = REF_CATALOG[kbIdx - 1]
      try { kbText = reference(ref.file); kbName = ref.file.replace(/\.md$/, '') } catch (e) { warn('知识库读取', e) }
    }
    const result = {
      intent: String(data.intent || '').slice(0, 120), emotion: String(data.emotion || '').slice(0, 60),
      candidates: data.candidates.slice(0, 3).map(c => ({ strategy: String(c.strategy || '').slice(0, 80), why: String(c.why || '').slice(0, 80), kb: Number(c.kb) || 0 })),
      best, guidance: String(data.guidance || '').slice(0, 300), kbName, kbText, ms: Date.now() - t0
    }
    advisorCache = { key, at: Date.now(), result }
    return result
  }
  const eligible=(stage=state.stage)=>['ambiguous','almost_lover','new_lovers'].includes(stage)
    && readSettings().enabled && api.settings().advisorEnabled!==false
  return ({chat,sessionId},mode,allowedNow,generation,stage)=>{
    if(!eligible(stage||state.stage)||!isOwnerPrivateChat(chat))return null
    return api.defineTool({
      name:'love_advice',
      description:'恋爱军师，按当前对话氛围自行决定是否需要幕后建议。'+(mode===2?'使用规则：结合上下文判断双方的感受、分寸和关系走向。只有拿不准如何回应时才考虑咨询，不按关键词触发，不必每轮调用。建议仅供参考，用自己的话回应，别暴露工具或分析过程。':''),
      properties: {},
      execute: async () => {
        const started=generation()
        let allowed = false
        try { allowed = api.core?.hub?.turnSendersAllOwner?.(sessionId) === true } catch (e) { warn('主人校验', e) }
        if (!allowed || !isOwnerPrivateChat(chat)) return { ok: false, message: '这个工具只在主人本人的私聊里可用。' }
        const s = api.settings()
        const cfgNow = readSettings(s)
        if(generation()!==started||!eligible()||!allowedNow())return {ok:false,message:'本轮军师不可用。'}
        const userText = String(api.core?.hub?.lastTextOf?.(sessionId) || '')
        if (!userText) return { ok: false, message: '没读到对方刚说的话；这轮先按自己的判断回，不需要再调用工具。' }
        const chatId = chat?.chatId || ('private:' + String(api.config().ownerQQ || ''))
        try {
          const adv = await advisorChain(userText, chatId)
          if(generation()!==started||!eligible()||!allowedNow())return {ok:false,message:'关系或权限已变化。'}
          const vars = templateVars(cfgNow)
          let msg = `【恋爱军师·幕后参考】\n${vars.userPron}的意图：${adv.intent || '未知'}；情绪：${adv.emotion || '未知'}\n回复思路：${adv.guidance || ''}`
          if (Array.isArray(adv.candidates) && adv.candidates.length) msg += '\n候选策略：' + adv.candidates.map((c, i) => `${i === adv.best ? '★' : '·'}${c.strategy}${c.why ? '（' + c.why + '）' : ''}`).join('；')
          if (adv.kbText) msg += `\n【参考知识·${adv.kbName || ''}】\n${String(adv.kbText).slice(0, 1200)}`
          msg += '\n（以上是幕后参考：用你自己的话、结合此刻情境回，别把军师、分析过程或知识库说给对方听。）'
          return { ok: true, message: msg.slice(0, 4000) }
        } catch (e) {
          if(generation()!==started||!eligible()||!allowedNow())return {ok:false,message:'关系或权限已变化。'}
          const fb = buildSkillContext(userText)
          if (!fb.ctx) return { ok: false, message: '军师暂时不可用，也没有匹配的参考；按你平时的样子认真回应就好。' }
          return { ok: true, message: `【恋爱军师暂时不可用，先按下面的参考思路】\n${fb.ctx}\n（以上是幕后参考，不要向对方提起知识库、分析或工具。）`.slice(0, 4000) }
        }
      }
    })
  }
}
