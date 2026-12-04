/**
 * WD Tagger 客户端（SmilingWolf 的 WD14 系列反推模型）。
 *
 * 为什么用它：它是**判别式模型**，输出的每个标签都带置信度，
 * 不会像视觉大模型那样「看着像就编一个」。拿来给「分析」做交叉校验，
 * 能压掉大模型臆造的部分（实测：大模型会凭空写 watercolor texture、
 * pastel tones，而 WD 只在真看到时才给高置信度）。
 *
 * 走的是 HuggingFace 上的公共 Gradio Space：
 *   https://smilingwolf-wd-tagger.hf.space
 *
 * ⚠ 三个实测结论（2026-12-02）：
 *   ① 老式队列协议（fn_index:2 + queue/join + queue/data SSE）目前仍可用；
 *      Space 已经暴露出具名端点 /predict，但老协议没被删——这里仍用老协议，
 *      因为它不需要知道参数名，换模型版本更稳。
 *   ② 延迟抖动很大：同一张图 11s / 20s / 26s 都出现过（公共队列排队）。
 *      所以这个功能必须**可关**，且要有超时。
 *   ③ 只认英文罗马音：'gumi' 认得，'七濑胡桃' / '初音未来' 返回未知。
 *      中文名要靠大模型或联网搜索补，别指望它。
 *
 * @module lib/wdtagger
 */

const DEFAULT_BASE = 'https://smilingwolf-wd-tagger.hf.space'

/** 可选的 WD 模型（Space 支持这几个）。v3 系列更新、更准。 */
export const WD_MODELS = [
  { id: 'SmilingWolf/wd-swinv2-tagger-v3', label: 'SwinV2 v3（默认，综合最好）' },
  { id: 'SmilingWolf/wd-convnext-tagger-v3', label: 'ConvNeXt v3（细节强）' },
  { id: 'SmilingWolf/wd-vit-tagger-v3', label: 'ViT v3（轻快）' },
  { id: 'SmilingWolf/wd-v1-4-moat-tagger-v2', label: 'MoAt v2（老版）' },
  { id: 'SmilingWolf/wd-v1-4-swinv2-tagger-v2', label: 'SwinV2 v2（老版）' },
  { id: 'SmilingWolf/wd-v1-4-convnext-tagger-v2', label: 'ConvNeXt v2（老版）' },
  { id: 'SmilingWolf/wd-v1-4-convnextv2-tagger-v2', label: 'ConvNeXtV2 v2（老版）' },
  { id: 'SmilingWolf/wd-v1-4-vit-tagger-v2', label: 'ViT v2（老版）' },
]

export const DEFAULT_WD_MODEL = WD_MODELS[0].id

/** 安全度四档（WD 的评级顺序固定）。 */
const RATING_ORDER = ['general', 'sensitive', 'questionable', 'explicit']

/** 把 'sensitive' 翻成中文，发出去时好懂。 */
export const RATING_ZH = {
  general: '普通',
  sensitive: '敏感',
  questionable: '擦边',
  explicit: '限制级',
}

/**
 * 从 Gradio 的 SSE 流里揪出最终结果。
 * Gradio 的 data 行是 `data: {...}`，事件有 process_generating / process_completed 等。
 * @param {string} raw
 * @returns {any[]|null}
 */
function pickCompleted (raw) {
  const lines = String(raw || '').split('\n')
  let last = null
  for (const line of lines) {
    const t = line.trim()
    if (!t.startsWith('data:')) continue
    const payload = t.slice(5).trim()
    if (!payload || payload === 'null') continue
    try {
      const j = JSON.parse(payload)
      if (j && j.msg === 'process_completed' && j.output && j.output.data) last = j.output.data
    } catch { /* 半截 JSON，跳过 */ }
  }
  return last
}

/**
 * 读 SSE 直到 process_completed 或超时。
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<string>} 原始文本
 */
async function readSSE (url, timeoutMs) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ac.signal })
    if (!res.ok) throw new Error(`读结果失败 HTTP ${res.status}`)
    if (!res.body) throw new Error('读结果失败：没有响应体')
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let text = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      text += dec.decode(value, { stream: true })
      // 拿到完成事件就可以停了，别等 Space 主动关流
      if (text.includes('"process_completed"')) {
        try { reader.cancel() } catch { /* 忽略 */ }
        break
      }
      if (text.length > 2_000_000) break // 防御：异常大的流直接掐
    }
    return text
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 调 WD Tagger 识别一张图。
 *
 * @param {Buffer} buf 图片字节
 * @param {object} [opts]
 * @param {string} [opts.base] Space 地址
 * @param {string} [opts.model] 模型 id
 * @param {number} [opts.generalThreshold=0.35] 通用标签阈值
 * @param {number} [opts.characterThreshold=0.85] 角色标签阈值
 * @param {number} [opts.timeoutMs=60000] 总超时
 * @param {Function} [opts.log] 日志函数
 * @returns {Promise<{ok:boolean, tags:string[], tagScores:Array<{tag:string,score:number}>,
 *   rating:string, ratingZh:string, ratingScores:Array<{label:string,zh:string,score:number}>,
 *   character:string, characterScores:Array<{name:string,score:number}>, ms:number,
 *   error?:string}>}
 */
export async function tagImage (buf, opts = {}) {
  const t0 = Date.now()
  const empty = {
    ok: false,
    tags: [],
    tagScores: [],
    rating: '',
    ratingZh: '',
    ratingScores: [],
    character: '',
    characterScores: [],
    ms: 0,
  }
  if (!Buffer.isBuffer(buf) || !buf.length) return { ...empty, error: '没有图片' }

  const base = String(opts.base || DEFAULT_BASE).replace(/\/+$/, '')
  const model = String(opts.model || DEFAULT_WD_MODEL)
  const gTh = Number.isFinite(opts.generalThreshold) ? opts.generalThreshold : 0.35
  const cTh = Number.isFinite(opts.characterThreshold) ? opts.characterThreshold : 0.85
  // 默认 60 秒（原来 45 秒）。实测 4.9MB 的图光上传就要 30 秒，
  // 再排队 + 推理，45 秒经常不够。给足余量，反正它是并行跑的，不影响主流程。
  const timeoutMs = Math.max(5000, Number(opts.timeoutMs) || 60000)
  const log = typeof opts.log === 'function' ? opts.log : () => {}

  try {
    // ---- ① 上传 ----
    // ⚠ 这里原来写死 Math.min(timeoutMs, 30000)，2026-12-02 实测踩到：
    //   4.9MB 的图上传要 30 秒以上，被这条硬上限掐掉，整个识别白等。
    //   现在用完整超时预算的 70%（留 30% 给后面排队和推理）。
    const hash = Date.now() + Math.floor(Math.random() * 1e6)
    const fd = new FormData()
    // 文件名随便，Space 只看字节
    fd.append('files', new Blob([buf]), 'image.png')
    const upRes = await fetch(`${base}/gradio_api/upload?upload_id=${hash}`, {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(Math.max(15000, Math.round(timeoutMs * 0.7))),
    })
    if (!upRes.ok) throw new Error(`上传失败 HTTP ${upRes.status}`)
    const upJson = await upRes.json()
    const path = Array.isArray(upJson) ? upJson[0] : upJson?.files?.[0]
    if (!path) throw new Error('上传失败：没拿到文件路径')

    // ---- ② 入队（老协议，fn_index 固定 2）----
    const body = {
      data: [
        { path, size: null, mime_type: '' },
        model,
        gTh, false,   // 通用标签阈值 / 是否用 MCut
        cTh, false,   // 角色标签阈值 / 是否用 MCut
      ],
      event_data: null,
      fn_index: 2,
      trigger_id: 18,
      session_hash: String(hash),
    }
    const joinRes = await fetch(`${base}/gradio_api/queue/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(10000, Math.round(timeoutMs * 0.3))),
    })
    if (!joinRes.ok) throw new Error(`入队失败 HTTP ${joinRes.status}`)

    // ---- ③ 读结果 ----
    // 这里才是真正要等排队+推理的地方，给它完整预算。
    const raw = await readSSE(`${base}/gradio_api/queue/data?session_hash=${hash}`, timeoutMs)
    const data = pickCompleted(raw)
    if (!data || !Array.isArray(data)) throw new Error('没等到识别结果（可能排队超时）')

    // ---- ④ 拆结果 ----
    // data[0] = 逗号分隔的标签串
    // data[1] = 安全度 {label, confidences:[{label,confidence}]}
    // data[2] = 角色   {label, confidences:[...]}
    // data[3] = 带分数的标签 {label, confidences:[...]}
    const tagsStr = String(data[0] || '')
    const tags = tagsStr.split(',').map((x) => x.trim()).filter(Boolean)

    const ratingObj = data[1] || {}
    const rating = String(ratingObj.label || '')
    const ratingScores = (ratingObj.confidences || []).map((x) => ({
      label: String(x.label || ''),
      zh: RATING_ZH[String(x.label || '')] || String(x.label || ''),
      score: Number(x.confidence) || 0,
    }))

    const charObj = data[2] || {}
    const character = String(charObj.label || '')
    const characterScores = (charObj.confidences || []).map((x) => ({
      name: String(x.label || ''),
      score: Number(x.confidence) || 0,
    }))

    const tagObj = data[3] || {}
    const tagScores = (tagObj.confidences || []).map((x) => ({
      tag: String(x.label || ''),
      score: Number(x.confidence) || 0,
    }))

    const ms = Date.now() - t0
    log(`WD Tagger：${tags.length} 标签 / 角色=${character || '未知'} / 安全=${rating} / ${ms}ms`)

    return {
      ok: true,
      tags,
      tagScores,
      rating,
      ratingZh: RATING_ZH[rating] || rating,
      ratingScores,
      character,
      characterScores,
      ms,
    }
  } catch (error) {
    const ms = Date.now() - t0
    const m = String((error && error.message) || error)
    log(`WD Tagger 失败（${ms}ms）：${m}`)
    return { ...empty, ms, error: m.slice(0, 160) }
  }
}

/**
 * 把 WD 的结果整理成「给大模型看的事实清单」。
 *
 * 用途：把这份清单塞进「分析」的第二轮提示词，
 * 让大模型在**已确认的事实**基础上补描述，而不是从零开始编。
 *
 * @param {object} r tagImage 的返回值
 * @param {object} [opts]
 * @param {number} [opts.minScore=0.5] 只列置信度够高的标签
 * @param {number} [opts.maxTags=40] 最多列几个
 * @returns {string}
 */
export function factsForPrompt (r, opts = {}) {
  if (!r || !r.ok) return ''
  const minScore = Number.isFinite(opts.minScore) ? opts.minScore : 0.5
  const maxTags = Math.max(1, Number(opts.maxTags) || 40)

  const lines = []

  if (r.character) {
    const top = (r.characterScores || [])[0]
    const pct = top ? Math.round(top.score * 100) : 0
    lines.push(`· 角色：${r.character}${pct ? `（${pct}%）` : ''}`)
  } else {
    lines.push('· 角色：没认出来（不是知名角色，或者角度/画风太特殊）')
  }

  if (r.rating) {
    lines.push(`· 画面分级：${r.ratingZh}（${r.rating}）`)
  }

  // 只挑高置信度的，按分数降序
  const strong = (r.tagScores || [])
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxTags)
  if (strong.length) {
    lines.push('· 已确认的标签（置信度≥' + Math.round(minScore * 100) + '%）：')
    lines.push('  ' + strong.map((x) => `${x.tag}(${Math.round(x.score * 100)}%)`).join(', '))
  }

  return lines.join('\n')
}

/**
 * 探测这个功能现在通不通（面板「检测」按钮用）。
 * 用一张 1x1 的透明 PNG 走完整流程，不依赖用户图。
 *
 * @param {object} [opts] 同 tagImage
 * @returns {Promise<{ok:boolean, ms:number, message:string}>}
 */
export async function probe (opts = {}) {
  // 最小的合法 PNG（1x1 透明）
  const tiny = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
  )
  const r = await tagImage(tiny, { ...opts, timeoutMs: Math.min(Number(opts.timeoutMs) || 60000, 60000) })
  if (r.ok) {
    return { ok: true, ms: r.ms, message: `能用（${r.ms}ms，识别出 ${r.tags.length} 个标签）` }
  }
  return { ok: false, ms: r.ms, message: r.error || '连不上' }
}
