// 把「一张参考图的构图」拆成能直接用的东西：文字简报、提示词片段、出图参数。
// 纯函数，不联网、不读文件，方便测试。

export const SHOTS = ['extreme close-up', 'close-up', 'medium close-up', 'medium shot', 'cowboy shot', 'full shot', 'wide shot']
export const CAMERA_HEIGHTS = ['low', 'eye level', 'high', 'top-down']
export const FOCALS = ['24mm', '35mm', '50mm', '85mm', '135mm']

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))
const pick = (v, list, fallback) => (list.includes(v) ? v : fallback)

/** 分析结果补默认值，缺的字段给 null 而不是瞎猜。 */
export function normalizeAnalysis(raw = {}) {
  const box = Array.isArray(raw.subjectBox) && raw.subjectBox.length === 4
    ? raw.subjectBox.map((n) => clamp(Number(n) || 0, 0, 100))
    : null
  return {
    aspect: typeof raw.aspect === 'string' ? raw.aspect.trim() : '',
    shot: pick(raw.shot, SHOTS, ''),
    cameraHeight: pick(raw.cameraHeight, CAMERA_HEIGHTS, ''),
    focal: pick(raw.focal, FOCALS, ''),
    subjectBox: box,
    subjectFacing: String(raw.subjectFacing || '').trim(),
    pose: String(raw.pose || '').trim(),
    headroom: Number.isFinite(Number(raw.headroom)) ? clamp(Number(raw.headroom), 0, 50) : null,
    layers: Array.isArray(raw.layers) ? raw.layers.map((x) => String(x).trim()).filter(Boolean).slice(0, 4) : [],
    lightDir: String(raw.lightDir || '').trim(),
    lightTemp: String(raw.lightTemp || '').trim(),
    lightRatio: String(raw.lightRatio || '').trim(),
    dof: raw.dof === 'shallow' ? 'shallow' : raw.dof === 'deep' ? 'deep' : '',
    negativeSpace: String(raw.negativeSpace || '').trim(),
    note: String(raw.note || '').trim(),
  }
}

/** 主体在画面里的位置，用人话讲出来。 */
export function placeOf(box) {
  if (!box) return ''
  const [x, y, w, h] = box
  const cx = x + w / 2
  const cy = y + h / 2
  const hx = cx < 34 ? '左侧' : cx > 66 ? '右侧' : ''
  const vy = cy < 34 ? '偏上' : cy > 66 ? '偏下' : ''
  const where = !hx && !vy ? '画面正中' : hx && vy ? `${hx}${vy}` : hx || `画面${vy}`
  const size = w * h >= 4500 ? '占画面一半以上' : w * h >= 1800 ? '占画面三到五成' : '占画面不到三成'
  return `主体在${where}，${size}（横向 ${Math.round(x)}%–${Math.round(x + w)}%，纵向 ${Math.round(y)}%–${Math.round(y + h)}%）`
}

/** 出一份给人看的简报。 */
export function buildBrief(a) {
  const n = normalizeAnalysis(a)
  const lines = ['【构图简报】']
  const head = [n.aspect && `画幅 ${n.aspect}`, n.shot && `景别 ${n.shot}`, n.cameraHeight && `机位 ${n.cameraHeight}`, n.focal && `等效 ${n.focal}`]
    .filter(Boolean)
  if (head.length) lines.push(head.join('｜'))
  const place = placeOf(n.subjectBox)
  if (place) lines.push(place)
  if (n.headroom !== null) lines.push(`头顶留白约 ${n.headroom}%`)
  if (n.subjectFacing || n.pose) lines.push([n.subjectFacing && `朝向 ${n.subjectFacing}`, n.pose && `姿态 ${n.pose}`].filter(Boolean).join('｜'))
  if (n.layers.length) lines.push(`层次 ${n.layers.join(' / ')}`)
  const light = [n.lightDir && `从${n.lightDir}`, n.lightTemp && n.lightTemp, n.lightRatio && `明暗 ${n.lightRatio}`].filter(Boolean)
  if (light.length) lines.push(`光 ${light.join('，')}`)
  if (n.dof) lines.push(`景深 ${n.dof === 'shallow' ? '浅（背景虚）' : '深（背景清楚）'}`)
  if (n.negativeSpace) lines.push(`留白在${n.negativeSpace}`)
  if (n.note) lines.push(`补充 ${n.note}`)
  return lines.join('\n')
}

/**
 * 拼成能塞进提示词的英文片段：只管构图和机位，不管长相和衣服。
 * 按重要程度排；超过六段先砍朝向和分层，光位与景深必须留下。
 */
export function buildPromptPatch(a) {
  const n = normalizeAnalysis(a)
  const core = []
  if (n.shot) core.push(n.shot)
  if (n.cameraHeight) core.push('camera at ' + n.cameraHeight)
  if (n.focal) core.push('shot on ' + n.focal + ' equivalent lens')
  if (n.subjectBox) {
    const [x, y, w] = n.subjectBox
    const cx = Math.round(x + w / 2)
    core.push(
      'the subject occupies about ' + Math.round(w) + '% of the frame width, its centre at ' +
      cx + '% from the left, top edge at ' + Math.round(y) + '% from the top',
    )
  }
  const tail = []
  if (n.lightDir) {
    tail.push('key light from the ' + n.lightDir + (n.lightTemp ? ', ' + n.lightTemp + ' tone' : ''))
  }
  if (n.dof === 'shallow') tail.push('shallow depth of field')
  else if (n.dof === 'deep') tail.push('deep focus with a readable background')
  const extra = []
  if (n.subjectFacing) extra.push('the subject faces ' + n.subjectFacing)
  if (n.layers.length >= 2) extra.push('depth layers: ' + n.layers.join(', '))

  // 先放「必须留」的，再往剩下的位置里塞次要的
  const must = [...core, ...tail]
  const room = Math.max(0, 6 - must.length)
  return [...must, ...extra.slice(0, room)].join(', ')
}

/**
 * 出图参数建议。
 * 构图像得靠 ControlNet 或低 denoise 的图生图；这里两个都给，谁有就用谁。
 */
export function suggestParams(a, { hasControlNet = false } = {}) {
  const n = normalizeAnalysis(a)
  const poseComplex = /multi|two people|两人|双人|抱|骑|趴|躺|蹲/i.test(n.pose) || (n.note && /多人|双人/i.test(n.note))
  const denoise = n.dof === 'shallow' ? 0.45 : n.dof === 'deep' ? 0.55 : 0.5
  const cnType = poseComplex ? 'openpose' : 'depth'
  const cnWeight = poseComplex ? 0.75 : 0.6
  const lines = [`图生图 denoise ${denoise.toFixed(2)}（越低越贴原图构图）`]
  if (hasControlNet) lines.push(`ControlNet ${cnType} 权重 ${cnWeight}`)
  else lines.push(`没有 ControlNet 就只走图生图；要稳机位就得装 ${cnType} 模型`)
  return { denoise, cnType, cnWeight, hasControlNet, lines }
}

/** 从模型返回的文本里抠 JSON（可能带 ```json 围栏或前后废话）。 */
export function extractJson(text) {
  const raw = String(text || '')
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw)
  const body = fenced ? fenced[1] : raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
}
