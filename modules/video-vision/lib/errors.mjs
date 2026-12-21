// 统一的错误类型、用户提示与日志脱敏。视频内容永远不进入这里。

export class VideoVisionError extends Error {
  constructor(code, { message = '', userMessage = '', adminDetail = '', retryable = false, cause = null, retryAfterMs = 0, attempts = 0 } = {}) {
    super(message || code)
    this.name = 'VideoVisionError'
    this.code = code
    this.userMessage = userMessage
    this.adminDetail = adminDetail || message || code
    this.retryable = Boolean(retryable)
    this.retryAfterMs = Number(retryAfterMs) || 0
    this.attempts = Number(attempts) || 0
    if (cause) this.cause = cause
  }
}

export const USER_MESSAGES = {
  DISABLED: '视频感知现在关着。',
  NOT_INTERESTED: '现在先不看视频啦。',
  NOT_CONFIGURED: '我还没学会看视频呢，等主人把我的视觉模型配置好再来找我吧。',
  EXTERNAL_NOT_CONFIRMED: '我还没学会看视频呢，等主人把视觉模型和授权都配置好再来找我吧。',
  MISSING_API_KEY: '看视频的本领还没配置完整，等主人补好后再来吧。',
  FFMPEG_MISSING: '我这边还缺少看视频要用的工具，等主人安装好再试试吧。',
  FFPROBE_MISSING: '我这边还缺少看视频要用的工具，等主人安装好再试试吧。',
  FFMPEG_FAILED: '这段视频我这边暂时没处理好，稍后再发一次试试吧。',
  FFMPEG_TIMEOUT: '这段视频有点难处理，我刚刚没来得及看完，稍后再试试吧。',
  PROBE_FAILED: '这段视频我这边打不开，可能是格式不太支持或者文件坏掉了，换一段再试试？',
  CORRUPT_VIDEO: '这段视频我这边打不开，可能是格式不太支持或者文件坏掉了，换一段再试试？',
  UNSUPPORTED_FORMAT: '这段视频的格式我暂时看不了，MP4、MOV、AVI、WebM、MKV 可以发给我试试。',
  FRAME_EXTRACTION_FAILED: '这段视频的画面我这边没能取出来，换一段再试试吧。',
  VIDEO_TOO_LARGE: '这段视频有点大，我这边看不过来，压缩一下或者换一段短一点的发给我吧。',
  VIDEO_TOO_LONG: '这段视频有点长，我这边看不过来，剪短一点再发给我吧。',
  DURATION_INVALID: '这段视频的时长我看不出来，换一段再试试吧。',
  DOWNLOAD_FAILED: '这条视频我这边取不到，可能是链接过期了，再发一次试试吧。',
  DOWNLOAD_TIMEOUT: '这条视频我这边取得太慢了，稍后再发一次试试吧。',
  DOWNLOAD_UNSAFE_URL: '这条视频的地址我这边没法安全地打开，再发一次试试吧。',
  DOWNLOAD_INVALID_TYPE: '这个地址返回的不是能看的视频，换一段再试试吧。',
  DOWNLOAD_REDIRECT: '这条视频的地址跳转有点问题，再发一次试试吧。',
  VISION_UNSUPPORTED: '我现在用的视觉模型还不支持看图片，等主人换一个支持图片理解的模型再试试吧。',
  VISION_TIMEOUT: '我刚刚没来得及看清这段视频，稍后再发一次试试吧。',
  VISION_SERVICE_UNAVAILABLE: '看视频的服务现在有点忙，稍后再发一次试试吧。',
  VISION_QUOTA: '今天的视觉模型额度好像不够了，晚一点或者明天再陪你看吧。',
  VISION_RATE_LIMIT: '看视频的服务现在有点忙，等一小会儿再发一次试试吧。',
  VISION_AUTH: '看视频的本领还没配置好，等主人检查一下密钥吧。',
  VISION_MODEL_NOT_FOUND: '看视频的模型好像找不到，等主人检查一下模型名称吧。',
  VISION_BAD_RESPONSE: '这段视频我还没看清楚，再给我一次机会好不好？',
  VISION_BLOCKED: '这段视频里有我这边不能处理的内容，换一段再试试吧。',
  VISION_HTTP_ERROR: '这段视频我这边暂时没看成，稍后再试试吧。',
  VISION_REQUEST_REJECTED: '这段视频我这边暂时没看成，稍后再试试吧。',
  DISK_FULL: '我这边临时空间不太够，等有空一点再试吧。',
  TEMP_FILE_FAILED: '我这边整理临时文件时出了点问题，稍后再试试吧。',
  DAILY_LIMIT: '今天看视频的额度用完啦，明天再一起看吧。',
  COOLDOWN: '别急呀，让我把刚才那段看完～',
  QUEUE_FULL: '现在排着看的视频有点多，过一会儿再发给我吧。',
  NO_VIDEO: '我还没看到最近有可以分析的视频，先发一段给我吧。',
  NO_CONTEXT: '刚才那个视频我这边没有记着，再发一次给我看好不好？',
  RANGE_INVALID: '时间范围写得不太对，可以用「00:05-00:10」这样的格式。',
  RANGE_TOO_LONG: '这一段有点长，挑一小段让我看看好不好？',
  CANCELLED: '这次先不看了。',
  SHUTDOWN: '模块正在停止，先不处理新的视频了。',
  INTERNAL: '这段视频我这边暂时没看成，稍后再试试吧。',
  NOT_OWNER: '这个命令只有主人可以用哦。',
}

export function newError(code, options = {}) {
  return new VideoVisionError(code, { userMessage: USER_MESSAGES[code] || USER_MESSAGES.INTERNAL, ...options })
}

export function asVisionError(error, fallbackCode = 'INTERNAL') {
  if (error instanceof VideoVisionError) return error
  const raw = String(error?.message || error || '')
  if (error?.code === 'ENOENT') return newError(fallbackCode === 'FFPROBE_MISSING' ? 'FFPROBE_MISSING' : 'FFMPEG_MISSING', { message: raw, cause: error })
  if (error?.code === 'ENOSPC') return newError('DISK_FULL', { message: raw, cause: error })
  if (error?.name === 'AbortError') return newError('CANCELLED', { message: raw, cause: error })
  return newError(fallbackCode, { message: raw || fallbackCode, cause: error })
}

export function userMessageOf(error, fallback = USER_MESSAGES.INTERNAL) {
  if (error instanceof VideoVisionError && error.userMessage) return error.userMessage
  return fallback
}

/**
 * 给管理员看的错误摘要。只保留错误码和经过脱敏的短消息；不记录响应正文、视频地址原文或密钥。
 * 所有日志与命令回执在输出前都应调用它。
 */
export function redactSensitive(input, secrets = [], maxLength = 420) {
  let text = String(input ?? '')
  for (const raw of secrets) {
    const secret = String(raw || '')
    if (secret.length >= 3) text = text.split(secret).join('[密钥已隐藏]')
  }
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, '[链接已隐藏]')
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [凭据已隐藏]')
  text = text.replace(/((?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|authorization|cookie|rkey|sign|sig)\\s*[=:]\\s*)[^&\\s"'<>]+/gi, '$1[已隐藏]')
  text = text.replace(/[?&](?:key|api_key|apikey|token|access_token|sig|sign|rkey|pkey)=[^&\s"'<>]+/gi, '[查询凭据已隐藏]')
  text = text.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[密钥已隐藏]')
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (text.length > maxLength) text = text.slice(0, Math.max(0, maxLength - 1)) + '…'
  return text
}

export function adminDetailOf(error, settings = {}) {
  const secrets = [settings.visionApiKey, settings.asrApiKey, settings.sharedApiKey].filter(Boolean)
  if (error instanceof VideoVisionError) {
    return redactSensitive(`${error.code}: ${error.adminDetail || error.message}`, secrets)
  }
  return redactSensitive(String(error?.message || error || '未知错误'), secrets)
}

export function classifyHttpStatus(status, bodyText = '', { provider = 'api' } = {}) {
  const snippet = String(bodyText || '').replace(/\s+/g, ' ').slice(0, 500)
  const lower = snippet.toLowerCase()
  const vision = provider === 'vision'
  const detail = `HTTP ${status}${snippet ? `：${snippet}` : ''}`
  const common = vision ? 'VISION' : 'ASR'
  if (status === 401 || status === 403) return newError(`${common}_AUTH`, { message: detail, adminDetail: detail })
  if (status === 404) return newError(`${common}_MODEL_NOT_FOUND`, { message: detail, adminDetail: detail })
  if (status === 402) return newError(`${common}_QUOTA`, { message: detail, adminDetail: detail })
  if (status === 429) {
    if (/(quota|billing|insufficient|balance|credit|exceeded|limit.*(?:day|month)|额度|余额|欠费)/i.test(lower)) {
      return newError(`${common}_QUOTA`, { message: detail, adminDetail: detail })
    }
    return newError(`${common}_RATE_LIMIT`, { message: detail, adminDetail: detail, retryable: true })
  }
  if (status === 408 || status === 409 || status === 425) return newError(`${common}_TIMEOUT`, { message: detail, adminDetail: detail, retryable: true })
  if (status === 400 || status === 422) {
    if (vision && /(image|vision|multimodal|multi[- ]?modal|modality|visual|content.*(?:type|support)|invalid.*image|not.*support)/i.test(lower)
      && /(support|invalid|unrecognized|not allowed|unsupported|not a|only.*text|unknown|无法|不支持)/i.test(lower)) {
      return newError('VISION_UNSUPPORTED', { message: detail, adminDetail: detail })
    }
    return newError(vision ? 'VISION_REQUEST_REJECTED' : 'ASR_BAD_RESPONSE', { message: detail, adminDetail: detail })
  }
  if (status >= 500) return newError(`${common}_SERVICE_UNAVAILABLE`, { message: detail, adminDetail: detail, retryable: true })
  return newError(vision ? 'VISION_HTTP_ERROR' : 'ASR_BAD_RESPONSE', { message: detail, adminDetail: detail })
}

// ASR 失败只记在 warnings，不应让用户误以为“看不了视频”；这里补齐码表。
USER_MESSAGES.ASR_AUTH = USER_MESSAGES.VISION_AUTH
USER_MESSAGES.ASR_MODEL_NOT_FOUND = USER_MESSAGES.VISION_MODEL_NOT_FOUND
USER_MESSAGES.ASR_QUOTA = USER_MESSAGES.VISION_QUOTA
USER_MESSAGES.ASR_RATE_LIMIT = USER_MESSAGES.VISION_RATE_LIMIT
USER_MESSAGES.ASR_TIMEOUT = USER_MESSAGES.VISION_TIMEOUT
USER_MESSAGES.ASR_SERVICE_UNAVAILABLE = USER_MESSAGES.VISION_SERVICE_UNAVAILABLE
USER_MESSAGES.ASR_BAD_RESPONSE = USER_MESSAGES.VISION_BAD_RESPONSE
