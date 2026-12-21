// 视频感知运行时：接住 QQ 视频消息 / 引用、调用公开 get_msg、排队分析、写入短期上下文，
// 并把结构化结果只交给 Aurabot 原来的人格聊天流程。这里不生成自动回复文案（命令回执除外）。

import { copyFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeSettings } from './config.mjs'
import { adminDetailOf, newError, userMessageOf } from './errors.mjs'
import { principalHash } from './security.mjs'
import { withTaskDir } from './security.mjs'
import { downloadVideo } from './downloader.mjs'
import { probeVideo, validateVideoLimits, checkTool, resolveMediaToolPath } from './ffmpeg.mjs'
import { sniffContainer, SUPPORTED_FORMATS } from './formats.mjs'
import { readHead, sha256File, retainOriginal, findRetained } from './file-utils.mjs'
import { extractVideoData, extractVideoSegments, videoUrls, messageIdParam, isVideoOnlyText } from './qq-video.mjs'
import { analysisSignature, analyzeVideoFile, normalizeWindow } from './video-analyzer.mjs'
import { buildPromptInjection } from './analysis.mjs'
import { createAnalysisCache } from './cache.mjs'
import { createContextManager } from './context-manager.mjs'
import { TaskQueue } from './task-queue.mjs'
import { createUsageTracker } from './usage.mjs'
import { callVision, preflightVision } from './vision-provider.mjs'
import { parseTimeRange, parseNaturalTimeRange, looksLikeSegmentRequest, looksLikeReanalyzeRequest } from './time-range.mjs'
import {
  formatSummary, formatDetailed, formatTranscript, formatEvaluation, formatFocus,
  formatUsage, formatConfig, formatStatus, formatHelp, visionProviderLabel,
} from './presenter.mjs'

const PENDING_TTL_MS = 10 * 60_000
const QUOTE_CACHE_TTL_MS = 30_000
const CONTEXT_INJECTION_MAX_CHARS = 5200
const TEST_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAyklEQVR42u3awQ2DMBBE0akkNVFJzpwpjEqohFM6IIvB8jB8yQX8J/kA3tXnu/U969L1CAAAAAAAWAP2eXoSYJ+nyrEDFLt7SDQq/S6GxqZfZ8ikvtkgn/o2g6zqGwxyqz9rkGH9KYM86+sG2dYXDS8ADKyvGNIBw+v/GgA4A0zqjw0AAABIBVjVHxi4QgAAAPAF8DkN4DqAn3oDAA9bBoDHv40mvE4nzAcSJjQJM7KEKWXCnDhhUh+yKxGyrZKzL8TKGQAAAN4G+AGhq8u9fl4Q6AAAAABJRU5ErkJggg=='

function clockNow(fn) {
  const n = Number(typeof fn === 'function' ? fn() : Date.now())
  return Number.isFinite(n) ? n : Date.now()
}

export function createVideoVisionRuntime(api, deps = {}) {
  const now = deps.clock || Date.now
  const getNow = () => clockNow(now)
  const _download = deps.downloadVideo || downloadVideo
  const _readHead = deps.readHead || readHead
  const _probe = deps.probeVideo || probeVideo
  const _hashFile = deps.sha256File || sha256File
  const _analyzeVideo = deps.analyzeVideoFile || analyzeVideoFile
  const _checkTool = deps.checkTool || checkTool
  const _retainOriginal = deps.retainOriginal || retainOriginal
  const _findRetained = deps.findRetained || findRetained
  const _callVision = deps.callVision || callVision
  const _askCurrentModel = deps.askCurrentModel || (typeof api.ask === 'function' ? api.ask.bind(api) : null)
  const _sniff = deps.sniffContainer || sniffContainer

  let lastSettings = normalizeSettings({})
  let stopped = false
  let disposePromise = null
  let globalEpoch = 0
  const epochs = new Map()
  const pending = new Map()
  const quoteCache = new Map()
  const lastNewTrigger = new Map()
  const activeControllers = new Set()
  let nextSequence = 1
  let toolsCache = null

  const originalsRoot = api.dataDir('originals')
  const contexts = createContextManager({
    file: api.dataDir('context.json'),
    now,
    log: { warn: (message) => { try { api.log?.warn?.(`[video-vision] ${message}`) } catch {} } },
  })
  const usage = createUsageTracker({
    file: api.dataDir('usage.json'),
    now,
    log: { warn: (message) => { try { api.log?.warn?.(`[video-vision] ${message}`) } catch {} } },
  })
  const cache = createAnalysisCache({ dir: api.dataDir('cache'), now })
  const queue = new TaskQueue({ maxConcurrent: lastSettings.maxConcurrent, maxQueued: 64 })

  function builtinVideoConflict() {
    try { return typeof api.has === 'function' && Boolean(api.has('video-understand')) } catch { return false }
  }
  if (builtinVideoConflict()) {
    try {
      api.log?.warn?.('[video-vision] 检测到内置「video-understand（视频理解）」仍在运行；它先注册 message 钩子并会接管视频消息。请在 Aurabot 面板关闭内置「视频理解」后再使用本模块。')
    } catch {}
  }

  function readSettings() {
    try {
      const next = normalizeSettings(api.settings())
      // 留空 / ffmpeg / ffprobe 占位时自动找本机可执行文件（含 Windows WinGet 安装）；显式绝对路径优先。
      next.ffmpegPath = resolveMediaToolPath('ffmpeg', next.ffmpegPath)
      next.ffprobePath = resolveMediaToolPath('ffprobe', next.ffprobePath)
      lastSettings = next
    } catch {}
    return lastSettings
  }

  function nextOrder() {
    return nextSequence++
  }

  function principalOf(chatId, userId) {
    return principalHash(String(chatId || ''), String(userId || ''))
  }

  function isOwner(userId) {
    try { return Boolean(api.isOwner?.(String(userId || ''))) } catch { return false }
  }

  function logDebug(event, details = {}) {
    const settings = readSettings()
    if (!settings.debugLogs) return
    const extras = Object.entries(details)
      .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
      .map(([key, value]) => `${key}=${String(value).replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 40)}`)
    try { api.log?.debug?.(`[video-vision] ${event}${extras.length ? ` ${extras.join(' ')}` : ''}`) } catch {}
  }

  function logWarning(event, error, settings = readSettings()) {
    try { api.log?.warn?.(`[video-vision] ${event} ${adminDetailOf(error, settings)}`) } catch {}
  }

  async function replySafely(msg, text) {
    try { await api.reply(msg, String(text)); return true } catch (error) {
      logWarning('reply_failed', error)
      return false
    }
  }

  async function oneBotGetMessage(messageId) {
    if (!messageId || typeof api.onebot !== 'function') return null
    return api.onebot('get_msg', { message_id: messageIdParam(messageId) }, { timeoutMs: 8000, retries: 0 })
  }

  function pruneQuoteCache() {
    const at = getNow()
    for (const [key, item] of quoteCache) if (at - Number(item.at || 0) > QUOTE_CACHE_TTL_MS) quoteCache.delete(key)
    while (quoteCache.size > 180) quoteCache.delete(quoteCache.keys().next().value)
  }

  async function quotedVideoData(messageId, principal) {
    const id = String(messageId || '')
    if (!id) return []
    const key = `${principal}|${id}`
    const cached = quoteCache.get(key)
    if (cached && getNow() - cached.at <= QUOTE_CACHE_TTL_MS) return cached.datas
    let datas = []
    try {
      const payload = await oneBotGetMessage(id)
      if (payload) datas = extractVideoData(payload)
    } catch (error) {
      logDebug('get_msg_failed', { code: error?.code || 'ERROR' })
    }
    quoteCache.set(key, { at: getNow(), datas })
    pruneQuoteCache()
    return datas
  }

  async function freshSegmentData(locator) {
    try {
      const payload = await oneBotGetMessage(locator?.messageId)
      if (!payload) return null
      const datas = extractVideoData(payload)
      return datas[Number(locator.videoIndex) || 0] || null
    } catch (error) {
      logDebug('get_msg_refresh_failed', { code: error?.code || 'ERROR' })
      return null
    }
  }

  function cleanupPending() {
    const at = getNow()
    for (const [key, item] of pending) if (at - Number(item.at || 0) > PENDING_TTL_MS) pending.delete(key)
  }

  function rememberPending(principal, msg, datas) {
    cleanupPending()
    pending.set(principal, {
      at: getNow(),
      messageId: String(msg.messageId || ''),
      datas: datas.map((data) => ({ ...data })),
    })
    logDebug('group_video_pending', { segments: datas.length })
  }

  function takePending(principal) {
    cleanupPending()
    const item = pending.get(principal) || null
    pending.delete(principal)
    return item
  }

  function bumpEpoch(principal) {
    epochs.set(principal, (epochs.get(principal) || 0) + 1)
  }

  async function acquireDownloaded({ baseData, locator, settings, workDir, principal, signal, fallbackRecord }) {
    const destPath = join(workDir, 'source.bin')
    const tried = new Set()
    let downloaded = false
    let lastError = null
    const tryData = async (data) => {
      if (!data || downloaded) return
      for (const url of videoUrls(data)) {
        if (downloaded || tried.has(url)) continue
        tried.add(url)
        try {
          await _download(url, destPath, {
            maxBytes: Math.round(Number(settings.maxFileSizeMB) * 1024 * 1024),
            timeoutMs: Math.max(1000, Number(settings.downloadTimeoutSec) * 1000),
            signal,
          })
          downloaded = true
          return
        } catch (error) {
          lastError = error
          if (error?.code === 'CANCELLED' || signal?.aborted) throw error
          logDebug('download_attempt_failed', { code: error?.code || 'DOWNLOAD_FAILED' })
        }
      }
    }
    await tryData(baseData)
    if (!downloaded) {
      const fresh = await freshSegmentData(locator)
      await tryData(fresh)
    }
    if (!downloaded && !settings.cleanupSource && fallbackRecord) {
      try {
        const video = fallbackRecord.result?.video || {}
        const fmt = SUPPORTED_FORMATS[video.container]
        if (fmt?.ext && video.sha256) {
          const retained = await _findRetained(originalsRoot, principal, video.sha256, fmt.ext)
          if (retained) {
            await copyFile(retained, destPath)
            downloaded = true
            logDebug('retained_fallback_used', { ok: true })
          }
        }
      } catch (error) { logDebug('retained_fallback_failed', { code: error?.code || 'ERROR' }) }
    }
    if (!downloaded) throw lastError || newError('DOWNLOAD_FAILED', { message: '视频段没有可用的 http(s) 下载地址' })
    const head = await _readHead(destPath, 8192)
    const format = _sniff(head)
    if (!format) throw newError('UNSUPPORTED_FORMAT', { message: '文件头不是受支持的 MP4 / MOV / AVI / WebM / MKV 容器' })
    const meta = await _probe({
      filePath: destPath,
      container: format.format,
      ffprobePath: settings.ffprobePath,
      timeoutMs: Math.max(1000, Number(settings.ffmpegTimeoutSec) * 1000),
      cwd: workDir,
      signal,
    })
    validateVideoLimits(meta, settings)
    return { filePath: destPath, container: format.format, format, meta }
  }

  async function storeContextResult({ chatId, userId, locator, kind, result, window, order }) {
    if (kind === 'focus') {
      return contexts.setFocus({
        chatId, userId,
        messageId: locator.messageId,
        videoIndex: locator.videoIndex,
        range: { startSec: window.startSec, endSec: window.endSec },
        result,
        at: getNow(),
      })
    }
    return contexts.addRecord({
      chatId, userId,
      messageId: locator.messageId,
      videoIndex: locator.videoIndex,
      locator: { messageId: locator.messageId, videoIndex: locator.videoIndex },
      result,
      order,
      at: getNow(),
    })
  }

  /**
   * 分析一个视频（可带片段范围）。先在临时目录下载/验证/哈希，命中缓存不花费 API；
   * 只有真正要调用模型时才扣每日额度。临时目录在成功或失败后都删除。
   */
  async function analyzeOne({
    chatId, userId, data = null, locator, order = null, range = null, force = false,
    kind = 'video', fallbackRecord = null, trigger = 'message',
  }) {
    const settings = readSettings()
    preflightVision(settings)
    const principal = principalOf(chatId, userId)
    const loc = { messageId: String(locator?.messageId || ''), videoIndex: Math.max(0, Math.floor(Number(locator?.videoIndex) || 0)) }
    const assignedOrder = order === null || order === undefined ? nextOrder() : Number(order)
    const rangePart = range ? `${Number(range.startSec).toFixed(3)}-${Number(range.endSec).toFixed(3)}` : 'full'
    const dedupeKey = [principal, loc.messageId, loc.videoIndex, kind, rangePart, force ? 'force' : 'normal'].join('|')
    queue.setMaxConcurrent(settings.maxConcurrent)

    return queue.enqueue(async () => {
      if (stopped) throw newError('SHUTDOWN', { message: '模块已停止，视频任务取消' })
      const epochAtStart = { principal: epochs.get(principal) || 0, global: globalEpoch }
      const epochCurrent = () => !stopped && (epochs.get(principal) || 0) === epochAtStart.principal && globalEpoch === epochAtStart.global
      const controller = new AbortController()
      activeControllers.add(controller)
      const startMs = getNow()
      try {
        return await withTaskDir(async (workDir) => {
          if (!epochCurrent()) throw newError('CANCELLED', { message: '视频缓存已被清除，本次分析结果不再保存' })
          const acquired = await acquireDownloaded({ baseData: data, locator: loc, settings, workDir, principal, signal: controller.signal, fallbackRecord })
          if (!epochCurrent()) throw newError('CANCELLED', { message: '视频缓存已被清除，本次分析结果不再保存' })
          const videoHash = await _hashFile(acquired.filePath)
          if (!settings.cleanupSource) {
            try {
              await _retainOriginal(acquired.filePath, {
                root: originalsRoot, ownerKey: principal, videoHash,
                ext: SUPPORTED_FORMATS[acquired.container]?.ext || 'bin',
              })
            } catch (error) { logDebug('retain_original_failed', { code: error?.code || 'ERROR' }) }
          }
          const window = normalizeWindow(acquired.meta, range ? { startSec: range.startSec, endSec: range.endSec } : {})
          if (window.durationSec > Number(settings.maxDurationSec) + 0.05) throw newError('RANGE_TOO_LONG', { message: '指定片段超过最大时长' })
          const signature = analysisSignature(settings, {
            startSec: window.startSec, endSec: window.endSec, videoDurationSec: acquired.meta.durationSec,
          })
          let cached = null
          if (!force) {
            try { cached = await cache.get(principal, { videoHash, signature, ttlMs: settings.cacheTtlMin * 60_000 }) } catch (error) {
              logDebug('cache_read_failed', { code: error?.code || 'ERROR' })
            }
          }
          if (cached) {
            usage.recordCacheHit(userId)
            if (epochCurrent()) {
              try { await storeContextResult({ chatId, userId, locator: loc, kind, result: cached, window, order: assignedOrder }) } catch (error) {
                logDebug('context_write_failed', { code: error?.code || 'ERROR' })
              }
            }
            logDebug('cache_hit', { ms: getNow() - startMs })
            return { result: cached, cached: true, stored: epochCurrent(), videoHash, window, discarded: !epochCurrent() }
          }
          const quota = usage.tryConsume(userId, settings.dailyLimit)
          if (!quota.allowed) throw newError('DAILY_LIMIT', { message: `今日视频分析次数已达到上限 ${quota.limit}` })
          let result
          try {
            result = await _analyzeVideo({
              filePath: acquired.filePath, container: acquired.container, meta: acquired.meta, settings, workDir,
              videoHash, startSec: window.startSec, endSec: window.endSec, signal: controller.signal, now,
              deps: { askImpl: _askCurrentModel, fetchImpl: deps.fetchImpl, sleep: deps.sleep, onRetry: deps.onRetry },
            })
          } catch (error) {
            usage.recordFailure(userId, { apiAttempts: error?.attempts || 0 })
            throw error
          }
          usage.recordResult(userId, {
            frames: result?.selection?.sentFrames || 0,
            inputTokens: result?.usage?.inputTokens || 0,
            outputTokens: result?.usage?.outputTokens || 0,
            apiAttempts: result?.usage?.apiAttempts || 0,
          })
          let stored = false
          if (epochCurrent()) {
            try { await cache.set(principal, { videoHash, signature, result, ttlMs: settings.cacheTtlMin * 60_000 }) } catch (error) {
              logDebug('cache_write_failed', { code: error?.code || 'ERROR' })
            }
            try { await storeContextResult({ chatId, userId, locator: loc, kind, result, window, order: assignedOrder }); stored = true } catch (error) {
              logDebug('context_write_failed', { code: error?.code || 'ERROR' })
            }
          }
          logDebug('analysis_complete', {
            cached: false, stored, frames: result?.selection?.sentFrames || 0, warnings: result?.warnings?.length || 0, ms: getNow() - startMs,
          })
          return { result, cached: false, stored, videoHash, window, discarded: !epochCurrent() }
        }, { onCleanupFailed: () => logDebug('temp_cleanup_failed', {}) })
      } finally {
        activeControllers.delete(controller)
      }
    }, { key: dedupeKey })
  }

  async function handleVideoBatch({ msg, datas, sourceMessageId, trigger, skipExisting }) {
    const settings = readSettings()
    const chatId = String(msg.chatId || '')
    const userId = String(msg.userId || '')
    const principal = principalOf(chatId, userId)
    const videoOnly = isVideoOnlyText(msg.text)
    try { preflightVision(settings) } catch (error) {
      logWarning('vision_preflight_failed', error, settings)
      await replySafely(msg, userMessageOf(error))
      return { claimed: true, successes: [], errors: [error] }
    }
    const ttl = settings.cacheTtlMin * 60_000
    const toRun = []
    datas.forEach((data, videoIndex) => {
      const locator = { messageId: String(sourceMessageId || ''), videoIndex }
      const existing = skipExisting ? contexts.find({ chatId, userId, messageId: locator.messageId, videoIndex, ttlMs: ttl }) : null
      if (!existing) toRun.push({ data, locator })
    })
    if (!toRun.length) {
      logDebug('duplicate_message_skipped', { segments: datas.length })
      return { claimed: !settings.autoReply && videoOnly, successes: [], errors: [], deduped: true }
    }
    let cooldownStamp = null
    if (['message', 'quote', 'pending'].includes(trigger) && Number(settings.cooldownSec) > 0) {
      const at = getNow()
      const last = Number(lastNewTrigger.get(userId) || 0)
      const waitMs = last + Number(settings.cooldownSec) * 1000 - at
      if (waitMs > 0) {
        await replySafely(msg, userMessageOf(newError('COOLDOWN')))
        return { claimed: true, successes: [], errors: [newError('COOLDOWN', { message: `冷却中，还需 ${Math.ceil(waitMs / 1000)} 秒` })] }
      }
      cooldownStamp = at
      lastNewTrigger.set(userId, at)
    }
    pending.delete(principal)
    const successes = []
    const errors = []
    for (const item of toRun) {
      try {
        const out = await analyzeOne({
          chatId, userId, data: item.data, locator: item.locator, order: nextOrder(),
          kind: 'video', trigger,
        })
        if (out.discarded) throw newError('CANCELLED', { message: '视频缓存被清除，结果未保存' })
        successes.push(out)
      } catch (error) {
        errors.push(error)
        logWarning(`video_analysis_failed_${trigger}`, error, settings)
        if (['SHUTDOWN', 'CANCELLED', 'QUEUE_FULL', 'DAILY_LIMIT', 'COOLDOWN'].includes(error?.code)) break
      }
    }
    if (!successes.length && cooldownStamp !== null && errors.some((e) => e?.code === 'QUEUE_FULL') && lastNewTrigger.get(userId) === cooldownStamp) {
      lastNewTrigger.delete(userId)
    }
    if (successes.length && errors.length) await replySafely(msg, userMessageOf(errors[0]))
    if (!successes.length) {
      await replySafely(msg, userMessageOf(errors[0] || newError('INTERNAL', { message: '没有成功分析任何视频' })))
      return { claimed: true, successes, errors }
    }
    return { claimed: !settings.autoReply && videoOnly, successes, errors }
  }

  async function handleMessageInner(msg) {
    const settings = readSettings()
    if (stopped || !settings.enabled || !msg || typeof msg !== 'object') return false
    const kind = msg.kind === 'group' ? 'group' : msg.kind === 'private' ? 'private' : ''
    if (!kind) return false
    const chatId = String(msg.chatId || '')
    const userId = String(msg.userId || '')
    if (!chatId || !userId) return false
    const principal = principalOf(chatId, userId)
    const group = kind === 'group'
    const ownDatas = extractVideoSegments(msg.raw).map((segment) => segment.data)
    if (ownDatas.length) {
      // 类别关闭时也不把只有 [视频] 占位的消息交给主模型，避免它在没看过内容时编造。
      if (group ? !settings.groupEnabled : !settings.privateEnabled) return true
      if (group && settings.groupMentionOnly && !msg.mentioned) {
        rememberPending(principal, msg, ownDatas)
        return true
      }
      const result = await handleVideoBatch({
        msg, datas: ownDatas, sourceMessageId: String(msg.messageId || ''), trigger: 'message', skipExisting: true,
      })
      return result.claimed
    }
    if (group ? !settings.groupEnabled : !settings.privateEnabled) return false
    if (group && settings.groupMentionOnly && !msg.mentioned) return false

    if (msg.replyId) {
      const quoted = await quotedVideoData(msg.replyId, principal)
      if (quoted.length) {
        const result = await handleVideoBatch({
          msg, datas: quoted, sourceMessageId: String(msg.replyId), trigger: 'quote', skipExisting: false,
        })
        return result.claimed
      }
    }
    if (group && settings.groupMentionOnly && msg.mentioned) {
      const item = takePending(principal)
      if (item) {
        const result = await handleVideoBatch({
          msg, datas: item.datas, sourceMessageId: item.messageId, trigger: 'pending', skipExisting: true,
        })
        return result.claimed
      }
    }

    let latest = null
    try { latest = contexts.latest({ chatId, userId, ttlMs: settings.cacheTtlMin * 60_000 }) } catch {}
    if (latest) {
      const text = String(msg.text || '')
      const range = parseNaturalTimeRange(text)
      if (range && looksLikeSegmentRequest(text)) {
        try {
          const normalized = normalizeWindow({ durationSec: latest.result.video.durationSec }, { startSec: range.startSec, endSec: range.endSec })
          if (normalized.durationSec > Number(settings.maxDurationSec) + 0.05) throw newError('RANGE_TOO_LONG', { message: '指定片段超过最大时长' })
          await analyzeOne({
            chatId, userId, data: null, locator: latest.locator, range: normalized, order: latest.order,
            kind: 'focus', fallbackRecord: latest, trigger: 'natural-segment',
          })
          return false
        } catch (error) {
          logWarning('natural_segment_failed', error, settings)
          await replySafely(msg, userMessageOf(error))
          return true
        }
      }
      if (looksLikeReanalyzeRequest(text)) {
        try {
          await analyzeOne({
            chatId, userId, data: null, locator: latest.locator, order: latest.order,
            kind: 'video', force: true, fallbackRecord: latest, trigger: 'natural-reanalyze',
          })
          return false
        } catch (error) {
          logWarning('natural_reanalyze_failed', error, settings)
          await replySafely(msg, userMessageOf(error))
          return true
        }
      }
    }
    return false
  }

  async function handleMessage(msg) {
    try { return await handleMessageInner(msg) } catch (error) {
      logWarning('message_hook_unexpected', error, readSettings())
      // 视频消息在意外异常时也由模块接管，避免主模型只看到“[视频]”占位就编造内容。
      try {
        if (msg?.raw && extractVideoSegments(msg.raw).length) {
          await replySafely(msg, userMessageOf(error))
          return true
        }
      } catch {}
      return false
    }
  }

  function handlePrompt(content, info = {}) {
    const settings = readSettings()
    if (stopped || !settings.enabled) return undefined
    const chat = info?.chat || {}
    const kind = chat.kind
    if (kind !== 'private' && kind !== 'group') return undefined
    if (kind === 'group' && !settings.groupEnabled) return undefined
    if (kind === 'private' && !settings.privateEnabled) return undefined
    const chatId = String(chat.chatId || info?.chatId || '')
    const senderId = String(info?.senderId || chat.userId || '')
    if (!chatId || !senderId) return undefined
    let records = []
    try { records = contexts.recent({ chatId, userId: senderId, limit: 2, ttlMs: settings.cacheTtlMin * 60_000 }) } catch { return undefined }
    if (!records.length) return undefined
    const text = buildPromptInjection(records, { maxChars: CONTEXT_INJECTION_MAX_CHARS })
    if (!text) return undefined
    const block = { type: 'text', text }
    if (Array.isArray(content)) return [...content, block]
    return `${String(content ?? '')}\n\n${text}`
  }

  async function analyzeForCommand({ msg, datas, sourceMessageId, skipExisting }) {
    const settings = readSettings()
    preflightVision(settings)
    const chatId = String(msg.chatId || '')
    const userId = String(msg.userId || '')
    for (let videoIndex = 0; videoIndex < datas.length; videoIndex++) {
      const locator = { messageId: String(sourceMessageId || ''), videoIndex }
      if (skipExisting) {
        const existing = contexts.find({ chatId, userId, messageId: locator.messageId, videoIndex, ttlMs: settings.cacheTtlMin * 60_000 })
        if (existing) continue
      }
      await analyzeOne({ chatId, userId, data: datas[videoIndex], locator, order: nextOrder(), kind: 'video', trigger: 'command' })
    }
  }

  async function resolveLatestForCommand(msg, { preferNew = true, preferQuote = true } = {}) {
    const settings = readSettings()
    const chatId = String(msg.chatId || '')
    const userId = String(msg.userId || '')
    if (preferNew) {
      const own = extractVideoSegments(msg.raw).map((segment) => segment.data)
      if (own.length) await analyzeForCommand({ msg, datas: own, sourceMessageId: String(msg.messageId || ''), skipExisting: true })
    }
    if (preferQuote && msg.replyId) {
      const quoted = await quotedVideoData(msg.replyId, principalOf(chatId, userId))
      if (quoted.length) await analyzeForCommand({ msg, datas: quoted, sourceMessageId: String(msg.replyId), skipExisting: false })
    }
    return contexts.latest({ chatId, userId, ttlMs: settings.cacheTtlMin * 60_000 })
  }

  async function requireLatest(msg) {
    const settings = readSettings()
    const rec = contexts.latest({ chatId: String(msg.chatId || ''), userId: String(msg.userId || ''), ttlMs: settings.cacheTtlMin * 60_000 })
    if (!rec) throw newError('NO_CONTEXT', { message: '当前聊天/用户没有未过期的视频上下文' })
    return rec
  }

  async function commandAnalyze(msg, style = 'summary') {
    const rec = await resolveLatestForCommand(msg)
    if (!rec) throw newError('NO_CONTEXT', { message: '没有可用的视频上下文' })
    if (style === 'detailed') return formatDetailed(rec.result)
    if (style === 'transcript') return formatTranscript(rec.result)
    if (style === 'evaluation') return formatEvaluation(rec.result)
    if (style === 'summaryOnly') return formatSummary(rec.result, { heading: '视频摘要' })
    return formatSummary(rec.result)
  }

  async function commandReanalyze(msg) {
    const rec = await requireLatest(msg)
    const out = await analyzeOne({
      chatId: String(msg.chatId), userId: String(msg.userId), data: null, locator: rec.locator,
      order: rec.order, kind: 'video', force: true, fallbackRecord: rec, trigger: 'command-reanalyze',
    })
    return `重新看过了。\n\n${formatSummary(out.result)}`
  }

  async function commandSegment(arg, msg) {
    const parsed = parseTimeRange(arg)
    if (!parsed) throw newError('RANGE_INVALID', { message: '时间范围格式无效' })
    const rec = await requireLatest(msg)
    const settings = readSettings()
    const normalized = normalizeWindow({ durationSec: rec.result.video.durationSec }, { startSec: parsed.startSec, endSec: parsed.endSec })
    if (normalized.durationSec > Number(settings.maxDurationSec) + 0.05) throw newError('RANGE_TOO_LONG', { message: '指定片段超过最大时长' })
    const out = await analyzeOne({
      chatId: String(msg.chatId), userId: String(msg.userId), data: null, locator: rec.locator,
      range: normalized, order: rec.order, kind: 'focus', fallbackRecord: rec, trigger: 'command-segment',
    })
    return formatFocus(out.result, out.result.window)
  }

  async function clearPrincipal(chatId, userId) {
    const principal = principalOf(chatId, userId)
    bumpEpoch(principal)
    pending.delete(principal)
    for (const key of [...quoteCache.keys()]) if (key.startsWith(`${principal}|`)) quoteCache.delete(key)
    contexts.clear({ chatId, userId })
    await cache.clear(principal)
    await rm(join(originalsRoot, principal), { recursive: true, force: true }).catch(() => {})
  }

  async function clearEverything() {
    globalEpoch++
    epochs.clear()
    pending.clear()
    quoteCache.clear()
    contexts.clearAll()
    await cache.clearAll()
    await rm(originalsRoot, { recursive: true, force: true }).catch(() => {})
  }

  async function commandClear(arg, msg) {
    const targetAll = /^(?:全部|所有|all|\*)$/i.test(String(arg || '').trim())
    if (targetAll) {
      if (!isOwner(msg.userId)) throw newError('NOT_OWNER', { message: '非主人尝试清除全部用户缓存' })
      await clearEverything()
      return '好，所有用户的视频缓存、短期上下文和保留的原片都清掉了。'
    }
    await clearPrincipal(String(msg.chatId || ''), String(msg.userId || ''))
    return '好，你在这个聊天里的视频缓存、短期上下文和保留的原片都清掉了。'
  }

  function commandUsage(arg, msg) {
    const targetAll = /^(?:全部|所有|all|\*)$/i.test(String(arg || '').trim())
    if (targetAll && !isOwner(msg.userId)) throw newError('NOT_OWNER', { message: '非主人尝试查看全部用户用量' })
    if (targetAll) return formatUsage(usage.totals(), { all: true })
    return formatUsage(usage.snapshot(String(msg.userId || '')), { all: false })
  }

  function assertOwner(msg) {
    if (!isOwner(msg?.userId)) throw newError('NOT_OWNER', { message: '非主人尝试执行管理命令' })
  }

  async function commandSetEnabled(enabled, msg) {
    assertOwner(msg)
    await api.saveSettings({ enabled: Boolean(enabled) })
    return enabled
      ? '视频识别已全局开启。群聊是否识别仍由「群聊视频识别」设置决定；未确认外部授权时不会调用公网模型。'
      : '视频识别已全局关闭。之后不会再自动解析或拦截视频消息。'
  }

  async function buildToolsStatus(force = false) {
    const settings = readSettings()
    const key = `${settings.ffmpegPath}\u0000${settings.ffprobePath}`
    const at = getNow()
    if (!force && toolsCache && toolsCache.key === key && at - toolsCache.at < 60_000) return toolsCache
    const out = { at, key, ffmpeg: '不可用', ffprobe: '不可用' }
    try { out.ffmpeg = await _checkTool(settings.ffmpegPath) } catch (error) { out.ffmpeg = `不可用（${error?.code || 'ERROR'}）` }
    try { out.ffprobe = await _checkTool(settings.ffprobePath) } catch (error) { out.ffprobe = `不可用（${error?.code || 'ERROR'}）` }
    toolsCache = out
    return out
  }

  async function commandTestVision(msg) {
    assertOwner(msg)
    const settings = readSettings()
    preflightVision(settings)
    const started = getNow()
    const result = await _callVision({
      settings,
      prompt: '这是一张用于视觉模型连通性测试的小图片。请只回复 OK。',
      frames: [{ mimeType: 'image/png', dataBase64: TEST_PNG_BASE64, timestampSec: 0 }],
      nativeVideo: null,
      parseText: null,
      signal: null,
      askImpl: _askCurrentModel,
      fetchImpl: deps.fetchImpl,
      sleep: deps.sleep,
    })
    if (!String(result?.text || '').trim()) throw newError('VISION_BAD_RESPONSE', { message: '连通性测试没有返回文字' })
    return `视觉模型连通正常（${visionProviderLabel(settings)}，请求 ${result.attempts || 1} 次，耗时 ${getNow() - started}ms）。`
  }

  async function commandTestFfmpeg(msg) {
    assertOwner(msg)
    const settings = readSettings()
    const ffmpeg = await _checkTool(settings.ffmpegPath)
    const ffprobe = await _checkTool(settings.ffprobePath)
    return `FFmpeg 测试通过：${ffmpeg}\nFFprobe 测试通过：${ffprobe}`
  }

  async function commandConfigStatus(msg) {
    assertOwner(msg)
    const settings = readSettings()
    const tools = await buildToolsStatus()
    return formatConfig(settings, { ffmpeg: { ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe }, queue: queue.stats })
  }

  async function commandStatus(msg) {
    const settings = readSettings()
    const chatId = String(msg.chatId || '')
    const userId = String(msg.userId || '')
    const latest = contexts.latest({ chatId, userId, ttlMs: settings.cacheTtlMin * 60_000 })
    const tools = await buildToolsStatus()
    let cacheStats = { entries: 0 }
    try { cacheStats = await cache.stats(principalOf(chatId, userId)) } catch {}
    const status = formatStatus({
      settings,
      latest,
      queue: queue.stats,
      usage: usage.snapshot(userId),
      cache: cacheStats,
      tools: { ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe },
    })
    return builtinVideoConflict()
      ? `${status}\n\n⚠️ 内置「video-understand（视频理解）」仍在运行并会先接管视频消息。请到 Aurabot 面板的模块列表关闭内置视频理解，再发送视频；否则本模块收不到那些消息。`
      : status
  }

  function commandHelp() {
    return formatHelp()
  }

  function commandError(label, error, { admin = false } = {}) {
    const settings = readSettings()
    logWarning(`command_${label}_failed`, error, settings)
    const code = error?.code ? String(error.code) : 'INTERNAL'
    const base = userMessageOf(error)
    return admin ? `${base}\n（错误码：${code}；详细原因已脱敏写入本机日志）` : base
  }

  async function dispose() {
    if (disposePromise) return disposePromise
    stopped = true
    queue.close()
    for (const controller of activeControllers) { try { controller.abort() } catch {} }
    disposePromise = queue.whenIdle().finally(() => { activeControllers.clear() })
    return disposePromise
  }

  return {
    handleMessage,
    handlePrompt,
    commandHelp,
    commandStatus,
    commandAnalyze,
    commandReanalyze,
    commandSegment,
    commandClear,
    commandUsage,
    commandSetEnabled,
    commandTestVision,
    commandTestFfmpeg,
    commandConfigStatus,
    commandError,
    dispose,
    _internals: { contexts, cache, usage, queue, readSettings },
  }
}
