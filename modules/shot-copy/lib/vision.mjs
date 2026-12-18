// 调一次视觉模型，让它把参考图的构图说清楚。
// 只发我们要的字段，不把整张图或聊天内容带出去。

export const SYSTEM = [
  '你只做一件事：看一张参考图，把它的构图和机位讲成结构化数据。',
  '不要描述人物长相、服装品牌、画风好坏，也不要评价。',
  '只输出一个 JSON 对象，不要解释、不要围栏以外的话。',
].join('')

export const SCHEMA_HINT = `字段（能判断就给，判断不了就留空字符串或 null，不要编）：
{
  "aspect": "画幅，如 3:4 / 16:9",
  "shot": "景别，取值 extreme close-up / close-up / medium close-up / medium shot / cowboy shot / full shot / wide shot",
  "cameraHeight": "机位高度，取值 low / eye level / high / top-down",
  "focal": "等效焦距感，取值 24mm / 35mm / 50mm / 85mm / 135mm",
  "subjectBox": [x, y, w, h] 主体框，百分比，原点左上,
  "subjectFacing": "朝向，如 three-quarter left / facing camera / back to camera",
  "pose": "姿态一句话",
  "headroom": 头顶留白百分比（数字）,
  "layers": ["前景", "主体", "背景"] 画面分层，最多 4 条,
  "lightDir": "主光方向，如 right / upper left",
  "lightTemp": "色温，如 warm / cool / neutral",
  "lightRatio": "明暗比例，如 7:3",
  "dof": "deep 或 shallow",
  "negativeSpace": "留白在哪一侧",
  "note": "一句必要的补充"
}`

/** 组请求体（OpenAI 兼容的 /chat/completions）。 */
export function buildRequest({ model, imageUrl, extra = '' }) {
  const text = `看这张参考图，把构图和机位填进 JSON。\n${SCHEMA_HINT}${extra ? `\n补充要求：${extra}` : ''}`
  return {
    model,
    temperature: 0,
    max_tokens: 700,
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text },
          { type: 'image_url', image_url: { url: imageUrl } },
        ],
      },
    ],
  }
}

/** 调接口；失败把原因说清楚，别抛裸错误。 */
export async function callVision({ endpoint, apiKey, model, imageUrl, extra = '', timeoutMs = 30000, fetchImpl }) {
  const url = String(endpoint || '').trim().replace(/\/+$/u, '')
  if (!url) return { ok: false, message: '还没填视觉模型的接口地址' }
  if (!model) return { ok: false, message: '还没填模型名' }
  const doFetch = fetchImpl || ((...args) => fetch(...args))
  if (typeof doFetch !== 'function') return { ok: false, message: '当前环境没有 fetch' }

  const body = buildRequest({ model, imageUrl, extra })
  let timer
  try {
    const res = await Promise.race([
      doFetch(`${url}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify(body),
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('超时')), Math.max(3000, Number(timeoutMs) || 30000))
      }),
    ])
    if (!res.ok) {
      const t = await res.text().catch(() => '')
      return { ok: false, message: `接口返回 ${res.status}：${String(t).slice(0, 200)}` }
    }
    const json = await res.json()
    const text = json?.choices?.[0]?.message?.content
    const flat = Array.isArray(text) ? text.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : String(text || '')
    if (!flat.trim()) return { ok: false, message: '模型没返回内容' }
    return { ok: true, text: flat }
  } catch (error) {
    const msg = /超时/u.test(error.message) ? '接口超时，图太大或服务太慢' : `调不通：${error.message}`
    return { ok: false, message: msg }
  } finally {
    clearTimeout(timer)
  }
}
