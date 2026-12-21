// 所有设置、默认值与中文说明。设置通过 Aurabot 的公开 settings 接口保存，密钥字段使用 password 类型。

export const QUALITY_OPTIONS = [
  { value: 'economic', label: '经济（少帧、低分辨率，省成本）' },
  { value: 'standard', label: '标准（均衡）' },
  { value: 'high', label: '高清（更多帧，理解更细，成本更高）' },
]

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  privateEnabled: true,
  groupEnabled: false,
  groupMentionOnly: true,
  externalDataEnabled: false,
  externalConsent: false,
  autoReply: true,
  visionProvider: 'dsh',
  visionBaseUrl: '',
  visionApiKey: '',
  sharedApiKey: '',
  visionModel: '',
  visionMaxTokens: 4096,
  nativeVideoMode: false,
  nativeMaxMB: 12,
  apiTimeoutSec: 60,
  maxRetries: 2,
  imageMaxSide: 1024,
  quality: 'standard',
  smartFrames: true,
  sceneEnabled: true,
  sceneThreshold: 0.3,
  duplicateThreshold: 2,
  maxFrames: 32,
  maxDurationSec: 300,
  maxFileSizeMB: 100,
  asrEnabled: false,
  asrProvider: 'deepseek',
  asrBaseUrl: '',
  asrApiKey: '',
  asrModel: 'deepseek-asr',
  asrLanguage: 'auto',
  cacheTtlMin: 30,
  cleanupSource: true,
  maxConcurrent: 2,
  cooldownSec: 10,
  dailyLimit: 50,
  debugLogs: false,
  ffmpegPath: 'ffmpeg',
  ffprobePath: 'ffprobe',
  downloadTimeoutSec: 90,
  ffmpegTimeoutSec: 45,
})

const text = (key, label, hint = '', placeholder = '') => ({ key, label, type: 'text', hint, placeholder })
const password = (key, label, hint = '', placeholder = '') => ({ key, label, type: 'password', hint, placeholder })
const number = (key, label, min, max, hint = '', step = 1) => ({ key, label, type: 'number', min, max, step, hint })
const toggle = (key, label, hint = '') => ({ key, label, type: 'switch', hint })
const select = (key, label, options, hint = '') => ({ key, label, type: 'select', options, hint })

export const SETTINGS = Object.freeze([
  toggle('enabled', '启用视频感知', '总开关。关闭后不解析视频，也不拦截视频消息。'),
  toggle('privateEnabled', '识别私聊视频', '开启后自动处理私聊里的视频消息。'),
  toggle('groupEnabled', '识别群聊视频', '默认关闭。开启后仍受「群聊仅被 @ 时触发」和群聊原有回复策略限制。'),
  toggle('groupMentionOnly', '群聊仅被 @ 时触发', '开启后，未 @ 机器人的群视频只记一个临时的消息引用，不下载、不调用模型；等发送者随后 @ 时再分析。'),
  toggle('autoReply', '自动回复视频', '关闭后，仅含视频的消息会安静解析并留给后续追问，不自动回应；带文字提问的消息仍正常回复。'),
  toggle('externalDataEnabled', '允许模块直连公网模型 API', '默认关闭。仅在 provider 使用 OpenAI / Gemini / DeepSeek 直连或公网 ASR 时需要；复用 DSH 当前模型或本机 / 局域网本地模型不受此项限制。'),
  toggle('externalConsent', '确认授权：将抽帧、音轨等发送给上面直连的公网 API', '请先阅读 README 的外部访问与隐私说明。复用 DSH 当前模型走宿主已有授权，不需要此项；只开启上一项但未确认这里，模块直连的公网服务不会被调用。'),
  select('visionProvider', '视频理解模型类型', [
    { value: 'dsh', label: '复用当前 DSH 模型（推荐，无需本模块 API Key）' },
    { value: 'deepseek', label: 'DeepSeek 官方 API（deepseek-flash，共用 Key）' },
    { value: 'openai', label: 'OpenAI 兼容多模态 API' },
    { value: 'gemini', label: 'Gemini 多模态 API' },
    { value: 'local', label: '本地 OpenAI 兼容视觉模型' },
  ], '默认复用当前 DSH 模型及其认证（只要模型支持图片输入，例如 deepseek-flash）。选 DeepSeek 官方 API 时直连 https://api.deepseek.com；只有直连 provider 才需要下面的 Base URL / Key。'),
  text('visionBaseUrl', '视觉模型 API Base URL（直连时使用）', 'DeepSeek 官方 API 可留空，默认 https://api.deepseek.com；其他 provider 通常写到 /v1 这一级。复用 DSH 当前模型时忽略此项。不要放 API Key 或查询参数。', 'https://api.deepseek.com'),
  password('visionApiKey', '视觉模型 API Key（直连时使用）', '只通过 Aurabot 官方 password 设置保存。复用 DSH 当前模型不需要；DeepSeek 官方 API 优先使用上面的「DeepSeek 共用 API Key」。openai / gemini 直连时必填。'),
  password('sharedApiKey', 'DeepSeek 共用 API Key（视觉与语音可共用）', '仅当宿主无法复用 DSH 当前认证、改用 DeepSeek 官方 API（视觉 deepseek-flash / 语音 /v1/tools/asr）时填写；同一把 Key 可同时供视觉和语音使用。不需要时留空，绝不会写入日志、缓存或上下文。'),
  text('visionModel', '视觉模型名称（直连时使用）', 'DeepSeek 官方 API 留空即用 deepseek-flash；其他 provider 例如 gpt-4o-mini、gemini-2.5-flash、qwen2.5-vl 或本地模型名。复用 DSH 当前模型时忽略此项。', 'deepseek-flash'),
  number('visionMaxTokens', '视觉模型最大输出 Token', 128, 8192, '默认 4096；DSH 复用模式最低按 4096 使用（旧配置的 1200 也不会再截断），仍解析失败时重试提高到 8192。直连 provider 设太小可能截断 JSON。', 64),
  toggle('nativeVideoMode', '原生视频理解模式（仅 Gemini）', '默认关闭。开启后，小体积的 MP4 / MOV / WebM 会直接交给 Gemini；过大或格式不支持时自动退回抽帧+图片。'),
  number('nativeMaxMB', '原生视频最大原始体积（MB）', 1, 25, '超过此体积就不走原生视频，改用抽帧。Gemini 内联请求有体积上限，建议不超过 12MB。', 1),
  number('apiTimeoutSec', '模型 API 请求超时（秒）', 5, 300, '单次视觉或语音请求的超时；超时按「失败重试次数」重试。', 1),
  number('maxRetries', '失败重试次数', 0, 5, '首次请求之外最多再试几次。只对超时、限流、5xx、网络异常和格式异常重试；密钥错误、额度不足等不会白白重试。', 1),
  number('imageMaxSide', '抽帧图片最长边（像素）', 256, 2048, '压缩画面以节省视觉 API 成本；经济模式最多 768，标准和高清使用这里的值。不会放大原图。', 64),
  select('quality', '视频分析精度', QUALITY_OPTIONS, '经济约取标准帧数的 60%，高清约 150%；都受上面的最大抽帧数量限制。'),
  toggle('smartFrames', '智能抽帧（场景变化 + 均匀）', '开启时结合场景切换和均匀采样，并保留开头、结尾；关闭时只做均匀抽帧。'),
  toggle('sceneEnabled', '场景变化检测', '仅在智能抽帧开启时生效。检测失败或超时会自动退回均匀抽帧，不影响整段视频分析。'),
  number('sceneThreshold', '场景变化阈值', 0.05, 0.95, '越小越容易把小幅变化当作转场；默认 0.3。', 0.05),
  number('duplicateThreshold', '重复画面过滤阈值', 0, 20, '感知哈希汉明距离；越小过滤越严格。0 只去掉几乎完全相同的画面。', 1),
  number('maxFrames', '最大抽帧数量', 1, 128, '硬上限。默认时长档位为：10 秒内≤6、30 秒内≤10、60 秒内≤16、3 分钟内≤24、5 分钟内≤32。', 1),
  number('maxDurationSec', '最大视频时长（秒）', 1, 3600, '默认 300 秒。超限直接拒绝，不调用模型。', 1),
  number('maxFileSizeMB', '最大文件大小（MB）', 1, 2048, '默认 100MB。下载时按字节流限制，不会先把超大文件全部读入内存。', 1),
  toggle('asrEnabled', '语音识别', '默认关闭。开启后提取单声道 16kHz WAV，发送给下面配置的 DeepSeek ASR 或 Whisper / 兼容接口；失败不影响画面分析。'),
  select('asrProvider', '语音识别服务类型', [
    { value: 'deepseek', label: 'DeepSeek 官方 ASR（/v1/tools/asr，共用 Key）' },
    { value: 'openai', label: 'Whisper / OpenAI 兼容（云端）' },
    { value: 'local', label: '本地 OpenAI 兼容服务（whisper.cpp、faster-whisper 等）' },
  ], 'DeepSeek 官方 ASR 默认地址 https://api.deepseek.com/v1/tools/asr，使用共用 API Key；其它两项使用 /audio/transcriptions。公网直连同样受上面的外部传输授权控制。'),
  text('asrBaseUrl', '语音识别 API Base URL', 'DeepSeek 官方 ASR 可留空，默认 https://api.deepseek.com（自动补 /v1/tools/asr）；其它兼容接口写到 /v1 这一级。不要放 API Key 或查询参数。', 'https://api.deepseek.com'),
  password('asrApiKey', '语音识别 API Key（非 DeepSeek 或直连备用）', '仅保存在官方模块设置；本地服务可留空。DeepSeek 官方 ASR 优先使用「DeepSeek 共用 API Key」，两者设有同一个 Key 时共用即可。'),
  text('asrModel', '语音识别模型名称', 'DeepSeek 官方 ASR 不使用此字段（保留供状态显示）；OpenAI / 本地 Whisper 兼容服务按其模型名填写，如 whisper-1。', 'deepseek-asr'),
  select('asrLanguage', '语音识别语言', [
    { value: 'auto', label: '自动识别' },
    { value: 'zh', label: '中文' },
    { value: 'en', label: '英文' },
  ], '选择中文 / 英文会作为语言提示发给服务；自动则不发送 language 字段。'),
  number('cacheTtlMin', '分析结果缓存（分钟）', 1, 1440, '同一用户、同一聊天、同一视频内容与同一配置才会命中；默认 30 分钟。'),
  toggle('cleanupSource', '原始文件自动清理', '默认开启：随机临时目录中的视频、音频、图片在成功或失败后都会删除。关闭会把验证过的原始视频留在模块数据目录，直到清除缓存或卸载；会增加隐私与磁盘占用。'),
  number('maxConcurrent', '最大并发任务', 1, 8, '每个正在下载/解析/调用模型的视频分析算一个任务；超出的排队，不会丢下不管。', 1),
  number('cooldownSec', '单用户触发冷却（秒）', 0, 600, '只限制新视频 / 引用视频的自动触发，避免连发刷请求；追问片段、重新分析命令不受此冷却限制。0 = 不限制。', 1),
  number('dailyLimit', '每日分析次数上限', 0, 10000, '按用户、按东八区自然日计算真正进入分析流程的次数；命中缓存不计。0 = 不限制。', 1),
  toggle('debugLogs', '调试日志', '只记录脱敏的阶段、耗时、数量和错误码；不记录消息原文、视频地址、图片内容或密钥。'),
  text('ffmpegPath', 'FFmpeg 可执行文件路径', '留空或保留 ffmpeg 会自动探测（环境变量、PATH、Aurabot 常用位置、Windows WinGet 包目录）；也可填绝对路径。不会通过 shell 执行。', 'ffmpeg'),
  text('ffprobePath', 'FFprobe 可执行文件路径', '通常和 FFmpeg 在同一目录；留空或保留 ffprobe 会自动探测。', 'ffprobe'),
  number('downloadTimeoutSec', '视频下载超时（秒）', 5, 600, '整个下载过程的总超时，包含读取响应体。', 1),
  number('ffmpegTimeoutSec', 'FFmpeg / FFprobe 单步超时（秒）', 5, 300, '每个探测、抽帧、转写音轨、场景检测子进程的超时；超时会终止该进程。', 1),
])

const ENUM_VALUES = new Map(SETTINGS.filter((s) => s.type === 'select').map((s) => [s.key, s.options.map((o) => o.value)]))
const LIMITS = new Map(SETTINGS.filter((s) => s.type === 'number').map((s) => [s.key, [s.min, s.max]]))

export function normalizeSettings(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const out = {}
  for (const def of SETTINGS) {
    const fallback = DEFAULT_SETTINGS[def.key]
    const value = source[def.key]
    if (def.type === 'switch') out[def.key] = typeof value === 'boolean' ? value : Boolean(value ?? fallback)
    else if (def.type === 'number') {
      const n = Number(value)
      const [min, max] = LIMITS.get(def.key)
      out[def.key] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
    } else if (def.type === 'select') {
      out[def.key] = ENUM_VALUES.get(def.key).includes(value) ? value : fallback
    } else {
      out[def.key] = String(value ?? fallback).trim()
    }
  }
  return out
}

export function publicSettings(settings) {
  const s = normalizeSettings(settings)
  return {
    enabled: s.enabled,
    privateEnabled: s.privateEnabled,
    groupEnabled: s.groupEnabled,
    groupMentionOnly: s.groupMentionOnly,
    autoReply: s.autoReply,
    externalDataEnabled: s.externalDataEnabled,
    externalConsent: s.externalConsent,
    visionProvider: s.visionProvider,
    visionBaseUrl: s.visionBaseUrl,
    visionModel: s.visionModel,
    sharedApiKeyConfigured: Boolean(s.sharedApiKey),
    visionMaxTokens: s.visionMaxTokens,
    nativeVideoMode: s.nativeVideoMode,
    apiTimeoutSec: s.apiTimeoutSec,
    maxRetries: s.maxRetries,
    imageMaxSide: s.imageMaxSide,
    quality: s.quality,
    smartFrames: s.smartFrames,
    sceneEnabled: s.sceneEnabled,
    maxFrames: s.maxFrames,
    maxDurationSec: s.maxDurationSec,
    maxFileSizeMB: s.maxFileSizeMB,
    asrEnabled: s.asrEnabled,
    asrProvider: s.asrProvider,
    asrBaseUrl: s.asrBaseUrl,
    asrModel: s.asrModel,
    asrLanguage: s.asrLanguage,
    cacheTtlMin: s.cacheTtlMin,
    cleanupSource: s.cleanupSource,
    maxConcurrent: s.maxConcurrent,
    cooldownSec: s.cooldownSec,
    dailyLimit: s.dailyLimit,
    debugLogs: s.debugLogs,
    ffmpegPath: s.ffmpegPath,
    ffprobePath: s.ffprobePath,
    downloadTimeoutSec: s.downloadTimeoutSec,
    ffmpegTimeoutSec: s.ffmpegTimeoutSec,
    visionApiKeyConfigured: Boolean(s.visionApiKey),
    asrApiKeyConfigured: Boolean(s.asrApiKey),
  }
}
