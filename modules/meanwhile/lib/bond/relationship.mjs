import { LOG, STAGE_BY_ID, STAGE_IDS, ROMANTIC_FROM, CONFLICT_IDS, INTENT_IDS, FLIRT_IDS, defaultEmotion, normalizeEmotion, decide } from './domain.mjs'
import { ask, parseResult, dayStr } from './runtime.mjs'
import { createEvidence } from './evidence.mjs'
export function registerRelationship(api, state, warn, dialogue, prompts, saveState, ready, generation) {
  const { currentStage, readSettings } = prompts
  const { buildCheckPrompt } = createEvidence(api, state, warn, prompts)
  const cleanEmotionFromModel = (rawMemory, stageId) => {
    const prev = state.emotion || defaultEmotion()
    if (!rawMemory || typeof rawMemory !== 'object') return normalizeEmotion(prev, stageId)
    return normalizeEmotion({
      summary: typeof rawMemory.summary === 'string' ? rawMemory.summary : prev.summary,
      upgradeIntent: INTENT_IDS.includes(rawMemory.upgradeIntent) ? rawMemory.upgradeIntent : prev.upgradeIntent,
      flirt: FLIRT_IDS.includes(rawMemory.flirt) ? rawMemory.flirt : prev.flirt,
      conflict: CONFLICT_IDS.includes(rawMemory.conflict) ? rawMemory.conflict : prev.conflict,
      conflictNote: typeof rawMemory.conflictNote === 'string' ? rawMemory.conflictNote : (rawMemory.conflict === 'none' ? '' : prev.conflictNote),
      updatedAt: Date.now()
    }, stageId)
  }

  let checking = false
  let disposed = false
  api.onDispose?.(() => { disposed = true })
  let lastSkipLog = { key: '', at: 0 }

  // 与原生记忆的 cost.offPeak 同一口径：北京时间工作日 09:00-12:00、14:00-18:00 视为高峰
  const isPeakNow = (t = Date.now()) => {
    const cost = api.config()?.cost || {}
    if (cost.offPeak !== true) return false
    const bj = new Date(t + 8 * 3600000)
    const dow = bj.getUTCDay()
    if (dow === 0 || dow === 6) return false
    const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes()
    if (!((mins >= 9 * 60 && mins < 12 * 60) || (mins >= 14 * 60 && mins < 18 * 60))) return false
    const ds = `${bj.getUTCFullYear()}-${String(bj.getUTCMonth() + 1).padStart(2, '0')}-${String(bj.getUTCDate()).padStart(2, '0')}`
    return !(Array.isArray(cost.offPeakHolidays) && cost.offPeakHolidays.map(String).includes(ds))
  }
  const syncAutoDay = (now = Date.now()) => {
    const d = dayStr(now)
    if (!state.auto || typeof state.auto !== 'object') state.auto = { day: d, attemptsToday: 0, failures: 0, retryAt: 0, lastDoneAt: 0, lastEvidenceKey: '', lastEvidenceAt: 0 }
    if (state.auto.day !== d) {
      state.auto.day = d
      state.auto.attemptsToday = 0
      return true
    }
    return false
  }
  const logAutoSkip = (key, detail) => {
    const now = Date.now()
    if (lastSkipLog.key === key && now - lastSkipLog.at < 6 * 3600000) return
    lastSkipLog = { key, at: now }
    api.log.info(`${LOG} 自动检查暂缓[${key}]：${detail}`)
  }
  const recordCheckFailure = (kind, now, message) => {
    state.lastCheck = { at: now, trigger: kind, ok: false, message }
    if (kind !== 'manual') {
      const auto = state.auto || (state.auto = { day: dayStr(now), attemptsToday: 0, failures: 0, retryAt: 0, lastDoneAt: 0, lastEvidenceKey: '', lastEvidenceAt: 0 })
      auto.failures = Math.min(99, (Number(auto.failures) || 0) + 1)
      auto.retryAt = now + Math.min(120, 10 * Math.pow(2, Math.max(0, auto.failures - 1))) * 60000
    }
    saveState(state)
  }

  let revision = 0
  const stale = () => ({ ok: false, message: '状态已变化，本次结果已丢弃。' })
  async function checkRelationship(kind, autoRun, invalid) {
    const cfg = readSettings()
    const ownerQQ = String(api.config().ownerQQ || '')
    if (!ownerQQ) return { ok: false, message: '还没有设置主人 QQ。' }
    const now = Date.now()
    const prevStage = currentStage()
    const dialogInfo = await dialogue('private:' + ownerQQ)
    if (invalid()) return stale()
    if (autoRun && !reserveAttempt(dialogInfo, cfg, now)) return
    if (!dialogInfo.count) return {ok:false,message:'近两天没有主人私聊记录'}
    const raw = await ask(api, {
        system: '你是 Love Mode Plus 的关系观察员。按实际发言者归属言行，引用、转述、假设、角色扮演和面板操作不作为主人实际行为的证据。只输出一个 JSON 对象，不要任何多余文字。',
        text: api.bodyEvidence()+'\n'+buildCheckPrompt(cfg, dialogInfo),
        maxTokens: 600,
        temperature: 0.3
    }, 60000, '关系评估')
    if (invalid()) return stale()
    const data = parseResult(raw, x => STAGE_IDS.includes(x.stage))
    if (!data) throw new Error('模型没有返回有效的关系阶段，保持现状。')
    const { change, proposedId, proposed, evidence, direction, reason, threshold, outcome, message, fromId, oldEmotion } =
      decide(state, cfg, data, prevStage, now)
    if (change) Object.assign(state, change)
    // 只有关系到达「有点暧昧」及以上才把冲突/修复写进自用情感记忆
    const nextStage = STAGE_BY_ID[state.stage] || prevStage
    state.emotion = cleanEmotionFromModel(data.memory, nextStage.id)
    if (nextStage.index < ROMANTIC_FROM) {
      // 普通关系不加强记录；升级意图/暧昧信号仍保留
      state.emotion.conflict = 'none'
      state.emotion.conflictNote = ''
    }
    state.lastCheck = { at: now, trigger: kind, ok: true, outcome, evidence, threshold, direction, proposed: proposedId, from: fromId, to: state.stage, reason, message: message.slice(0, 300) }
    const auto = state.auto
    auto.lastDoneAt = now
    auto.failures = 0
    auto.retryAt = 0
    if (dialogInfo.fingerprint) {
      auto.lastEvidenceKey = dialogInfo.fingerprint
      auto.lastEvidenceAt = now
    }
    saveState(state)
    api.log.info(`${LOG} 关系观察[${kind}]：${state.lastCheck.message}${oldEmotion.summary !== state.emotion.summary ? '（情感记忆已更新）' : ''}`)
    return {
      ok: true, outcome, message, evidence, threshold, direction,
      from: { id: prevStage.id, name: prevStage.name },
      to: { id: nextStage.id, name: nextStage.name },
      proposed: { id: proposedId, name: proposed.name },
      changed: state.stage !== fromId,
      emotion: state.emotion,
      lastCheck: state.lastCheck
    }
  }

  async function withCheck(kind = 'manual', autoRun = false) {
    if(!ready())return {ok:false,message:"生理状态暂不允许评估"}
    if (disposed) return { ok: false, message: '模块已经停止。' }
    if (checking) return { ok: false, message: '关系检查正在进行，请稍等。' }
    const started=generation()
    const version = revision
    const owner = api.config().ownerQQ
    const invalid = () => generation()!==started || !ready() || disposed || revision !== version || api.config().ownerQQ !== owner
    checking = true
    try { return await checkRelationship(kind, autoRun, invalid) }
    catch (e) {
      if (invalid()) return stale()
      const message = '检查失败：' + e.message
      try { recordCheckFailure(kind, Date.now(), message) }
      catch (failure) { return { ok: false, message: failure.message } }
      api.log.info(`${LOG} 关系检查异常：${e.message}`)
      return { ok: false, message }
    }
    finally { checking = false }
  }
  async function scheduledTick(kind) {
    if (!ready() || disposed || checking) return
    // 与原生 memory.tick 对齐：AuraBot 调试模式只用于看调试对话，不自动跑后台关系检查
    if (api.config()?.debug === true) { logAutoSkip('debug', 'AuraBot 处于调试模式，自动检查暂停；手动检查不受影响'); return }
    const cfg = readSettings()
    if (!cfg.enabled || !cfg.autoCheck) return
    const ownerQQ = String(api.config().ownerQQ || '')
    if (!ownerQQ) return
    const now = Date.now()
    if (syncAutoDay(now)) saveState(state)
    const auto = state.auto
    if (auto.lastDoneAt && now - auto.lastDoneAt < cfg.checkHours * 3600000) return
    if (cfg.checkDailyLimit <= 0) { logAutoSkip('daily-limit', '每日自动检查次数设为 0，仅手动检查'); return }
    if (auto.attemptsToday >= cfg.checkDailyLimit) { logAutoSkip('daily-limit', `今日已用 ${auto.attemptsToday}/${cfg.checkDailyLimit} 次，等明天`); return }
    if (isPeakNow(now)) { logAutoSkip('peak', '当前是高峰时段，推迟到空闲时段'); return }
    if (auto.retryAt > now) { logAutoSkip('backoff', '失败退避中'); return }
    await api.background('关系评估',()=>withCheck(kind,true),()=>!checking&&!disposed&&readSettings().enabled&&readSettings().autoCheck)
  }
  function reserveAttempt(dialogInfo, cfg, now) {
    const current = readSettings()
    if (api.config()?.debug || !current.enabled || !current.autoCheck) return false
    const auto = state.auto
    if (!dialogInfo.count) { logAutoSkip('no-dialog', '还没有可分析的主人私聊流水'); return }
    if (auto.lastEvidenceKey && auto.lastEvidenceKey === dialogInfo.fingerprint) { logAutoSkip('no-new', '主人私聊没有新内容'); return }
    if (cfg.checkIdleMinutes > 0 && dialogInfo.lastAt > 0 && now - dialogInfo.lastAt < cfg.checkIdleMinutes * 60000) {
      logAutoSkip('idle', `主人刚聊过，等对话空闲 ${cfg.checkIdleMinutes} 分钟后再查`)
      return
    }
    auto.attemptsToday += 1
    saveState(state)
    return true
  }
  api.later(45_000, () => { return scheduledTick('startup').catch(e => api.log.info(`${LOG} 启动检查异常：${e.message}`)) })
  api.every(60_000, () => { return scheduledTick('tick').catch(e => api.log.info(`${LOG} 定时检查异常：${e.message}`)) }, 'meanwhile 关系检查')
  const q = (req, k) => { try { return new URL(req?.url || '', 'http://x').searchParams.get(k) } catch { return null } }
  api.route('/set-stage', async (req) => {
    const wanted = q(req, 'stage') || q(req, 'value') || (await api.core.http.body(req)).stage
    const target = STAGE_BY_ID[wanted]
    if (!STAGE_IDS.includes(wanted)) return { ok: false, message: '未知的关系阶段：' + wanted }
    const prev = currentStage()
    const now = Date.now()
    if (target.id !== state.stage) {
      state.stage = target.id
      state.stageSince = now
      state.stageReason = '在设置面板手动调整'
    }
    state.emotion = normalizeEmotion(state.emotion, state.stage)
    state.lastCheck = { at: now, trigger: 'manual-set', ok: true, outcome: state.stage === prev.id ? 'same' : 'manual', from: prev.id, to: state.stage, message: `已手动设为「${target.name}」。` }
    state.auto.lastDoneAt = now
    state.auto.failures = 0
    state.auto.retryAt = 0
    try { saveState(state) }
    catch (e) { return { ok: false, message: e.message } }
    revision++
    api.log.info(`${LOG} 手动设置关系：${prev.name} → ${target.name}`)
    return { ok: true, stage: target.id, name: target.name, message: `已设为「${target.name}」` }
  })
  api.route('/check', async () => await withCheck('manual'))
  return { busy:()=>checking, invalidate:()=>{revision++}, dispose() { disposed = true } }
}
