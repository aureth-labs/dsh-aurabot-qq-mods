// 拼提示词：把人设那套九段骨架、配色挑法、以及几条硬规矩，做成可以重复跑的函数。

// 七段的固定开头和结尾，一个字都不能改
export const HEAD = '(masterpiece, best quality, highres:1.2), 1girl, solo, full body,'
export const HEAD_WIDE = '(masterpiece, best quality, highres:1.2), 1girl, solo, wide shot, 16:9 landscape,'
export const HEAD_DUO = '(masterpiece, best quality, highres:1.2), 2girls,'
export const FACE = 'waist-length very dark navy-blue hair fading to pale cyan-white at the tips, dark-blue-to-pale-cyan-white gradient hair, thick centre-parted bangs, long side strands framing her face, one small cowlick, deep sapphire blue eyes, saturated sapphire iris, bright cyan rim light on the lower edge of the iris, dark navy outer rim, small dark pupil, clean white highlight, both ears bare, no earrings'
export const TAIL = '杰作，最高品质, warm clean colours, nothing falling to black, deep focus, the background stays readable, natural adult proportion, highly detailed, delicate skin, exactly two arms and two legs.'
export const TAIL_DUO = '杰作，最高品质, warm clean colours, nothing falling to black, deep focus, the background stays readable, natural adult proportion, highly detailed, delicate skin, exactly two girls, no third person.'
export const TAIL_WIDE = '杰作，最高品质, warm clean colours, nothing falling to black, natural adult proportion, seven and a half heads tall, long slim legs, slim adult build, not chibi, not childlike, not super deformed, highly detailed, delicate skin, exactly two arms and two legs.'

// 配色四选一，句子照人设里的写
export const PALETTES = {
  sunset: 'low warm sun raking in from one side, long shadows, dust in the air, warm brick and orange-pink light, clothes pushed towards cool grey-blue',
  rainy: 'wet night street, cold white street lamps, everything near-neutral dark, one small warm accent, shadows taking up most of the frame',
  lamp: 'one warm lamp in a room that is otherwise cold blue, her skin the only warm surface, two lit areas only: her face and the lamp shade',
  backlit: 'clear sky split into several layers of blue, a thin warm rim of orange-white on the hair tips and ears, no shadows, high-key',
  white: 'plain white background, no environment, no light spots, no blur, no text',
}

// 场景 → 配色。顺序有讲究：先认室内，再认晴天，再认黄昏，最后落到雨夜
const RULES = [
  [/(卧室|床上|台灯|房间|室内|客厅|厨房|桌边|被窝|沙发|家里|窗台)/u, 'lamp'],
  [/(夕|黄昏|日落|傍晚|落日|晚霞)/u, 'sunset'],
  [/(逆光|晴|海边|天空|湖边|草原|白天|阳光)/u, 'backlit'],
  [/(夜|雨|街|路灯|巷|地铁|雨夜|深夜)/u, 'rainy'],
]

/** 认出来的配色；认不出给 null（让调用方自己决定，不硬塞）。 */
export function pickPalette(scene) {
  const text = String(scene || '')
  for (const [re, key] of RULES) if (re.test(text)) return key
  return null
}

// 大哥（红瞳角色）的脸：白发、红瞳、两只耳朵露出来、只有一枚发夹在画面右侧
export const RED_FACE = 'white-haired red-eyed girl, 22 years old, 175cm, slim and tall, long legs, narrow shoulders, long face with a clear jawline, calm gaze, very pale skin; silver-white shoulder-length hair ending above the shoulders, straight with tips curving slightly inward, centre-parted bangs covering the forehead, both sides tucked behind the ears so both ears are fully visible; hair has layers and is split into several bunches with background visible between them; the hair colour is one uniform silver-white with no highlights; only one tiny black-silver hair clip, on the right side of the frame, no clip on the left side, no headband, no ribbon, no bow; eyes long and thin with slightly upturned outer corners; the whites of the eyes only leave narrow pure-white arcs on both sides of the iris; iris and pupil both clearly visible and both saturated deep red, the pupil a deeper red than the iris, not black; the red iris covers most of the visible eye area; the eyes are as deep and translucent as rubies, with crisp small highlights and a glossy sheen; long dense lashes.'

// 红瞳角色（大哥）不吃冷蓝：人设里写死了只走白底或暖夕照
const RED_EYES = /(大哥|白发|红瞳|银白发|dage)/iu

/** 这段描述是不是在画红瞳角色。 */
export function isRedEyes(scene) {
  return RED_EYES.test(String(scene || ''))
}

// 人设里点名「不许写」的词：写了会跟负面词打架
const BANNED = /(赛璐璐|平涂|厚涂|线稿|动漫风|cartoon|cel shading|lineart|flat colou?r|linm1|发色锚点)/giu

/** 把不该出现在提示词里的词剪掉，顺便压掉多余的空格和标点。 */
export function scrub(text) {
  return String(text || '')
    .replace(BANNED, '')
    .replace(/\s*[,，]\s*(?=[,，])/gu, '')
    .replace(/\s{2,}/gu, ' ')
    .replace(/^[\s,，。.]+|[\s,，]+$/gu, '')
    .trim()
}

/** 场景一句话：去掉句末标点，别让它跟后面的逗号打架。 */
export const sentence = (text) => scrub(text).replace(/[。.！!？?]+$/u, '').trim()

/**
 * 拼一条完整提示词。
 * mode: 'portrait'（竖图全身）| 'wallpaper'（16:9 横幅）
 */
export function composePrompt({
  scene = '',
  outfit = '',
  expression = '',
  palette = '',
  mode = 'portrait',
  extra = '',
  poseBlock = '',
  duo = false,
  redEyes = false,
} = {}) {
  const wide = mode === 'wallpaper'
  const parts = [wide ? HEAD_WIDE : duo ? HEAD_DUO : HEAD]

  const body = sentence(scene)
  if (body) parts.push(body)

  // 难姿势的约束（来自 pose-guard）：单独一行，不改七段骨架本身
  const pose = String(poseBlock || '').trim()
  if (pose) parts.push(pose)

  if (wide) {
    parts.push('her whole body visible from head to feet, she is small in the frame, her height is about 40% of the image height, standing on the ground with a little space under her feet')
  }

  const wear = sentence(outfit)
  if (wear) parts.push(wear)

  const face = sentence(expression)
  if (face) parts.push(face)

  // 红瞳角色不套她的脸，换成人设卡里那套（这里只留占位，真正的眼睛段落由调用方给）
  parts.push(redEyes ? RED_FACE : FACE)

  const key = palette || (redEyes ? 'white' : '')
  const lightLine = key && PALETTES[key] ? PALETTES[key] : ''
  const extraText = sentence(extra)
  const bg = [lightLine, extraText].filter(Boolean).join(', ')
  if (bg) parts.push(bg)

  parts.push(wide ? TAIL_WIDE : duo ? TAIL_DUO : TAIL)
  return parts.filter(Boolean).join('\n')
}

/** 拼完之后看一眼：缺哪段、有没有踩禁忌词。 */
export function auditPrompt(text) {
  const body = String(text || '')
  const issues = []
  if (!/(?:^|[\s,])(?:1girl|2girls)(?:[\s,]|$)/u.test(body)) issues.push('缺开头')
  if (/\bshallow depth of field\b/u.test(body) && /16:9 landscape/u.test(body)) issues.push('横幅里写了浅景深，会把人压扁')
  if (BANNED.test(body)) issues.push('混进了画风词（赛璐璐/平涂/线稿这类），会跟负面词打架')
  BANNED.lastIndex = 0
  if (/(close-up|bust|upper body|portrait|half body|cowboy shot|medium shot|from waist up)/iu.test(body) && /16:9/u.test(body)) {
    issues.push('横幅里写了半身词，人物会被压扁')
  }
  const heads = body.split('\n').filter(Boolean).length
  if (heads < 5) issues.push('段数太少，骨架没走全')
  return { ok: issues.length === 0, issues }
}
