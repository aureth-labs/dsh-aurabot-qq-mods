// 把机位参数拼成能直接塞进提示词的句子。
//
// 原则：能数的都给数（角度、米、百分比），不能数的才用形容词。
// 「侧面」这种词模型不当真，但「镜头和她成 90 度、只能看见一条侧脸线」它认。

import { AZIMUTHS, ELEVATIONS, FRAMINGS, GAZES } from './angles.mjs'

/** 脸在画面里的落点。方位角越大，脸越往一边偏；俯仰高处脸往下走。 */
function faceAnchor(azimuth, elevation, framing) {
  const base = { close: 34, bust: 26, full: 20, wide: 42 }[framing.id] ?? 26
  const drop = elevation.id === 'high' ? 6 : elevation.id === 'top' ? 14 : elevation.id === 'low' ? -4 : 0
  const across = azimuth.id === 'front' || azimuth.id === 'back' ? 50
    : azimuth.id === 'quarter' ? 56
      : azimuth.id === 'profile' ? 59
        : 62
  return { x: across, y: Math.max(6, Math.min(80, base + drop)) }
}

/** 身体和头各自转了多少度。 */
function rotation(azimuth, gaze, overrideHead) {
  const body = azimuth.azimuth
  // 头默认跟身体同向；要看镜头就得把头拧回来
  let head = 0
  if (gaze.id === 'camera' && body > 0) head = body
  if (gaze.id === 'down') head = -12
  if (gaze.id === 'up') head = 8
  if (Number.isFinite(overrideHead)) head = overrideHead
  return { body, head }
}

/** 这个机位下什么看得见、什么看不见。 */
function visibility(azimuth) {
  if (azimuth.id === 'front') return '两只眼、两侧脸颊、整张嘴都在画面里'
  if (azimuth.id === 'quarter') return '一只眼完整、另一只被鼻梁压窄，远的半边脸颊只露一条边'
  if (azimuth.id === 'profile') return '只有一侧：额头、鼻梁、嘴唇、下巴连成一条轮廓线，另一只眼基本看不见，远侧的耳朵看不见'
  if (azimuth.id === 'back') return '后脑、后颈、肩胛、后背；五官一个都不出现'
  return '后脑和肩背占前景，只有一小截侧脸露在肩线外面'
}

const DIRECTION_CN = { front: '正前方', quarter: '观者左侧四十五度', profile: '观者左侧九十度', back: '正后方', 'over-shoulder': '观者左后方一百三十五度' }

/** 景别决定画幅：竖图留给人和脸，横图留给环境。写「都行」等于没定，模型会按最保守的来。 */
function aspectFor(framing) {
  if (framing.id === 'wide') return '16:9 横幅'
  if (framing.id === 'full') return '2:3 竖幅'
  return '3:4 竖幅'
}

/**
 * 生成可用的机位段。
 * @returns {{ title: string, camera: string, body: string, frame: string, en: string, negative: string, notes: string[], aspect: string }}
 */
export function composeAngle({ azimuth, elevation, framing, gaze, head }) {
  const rot = rotation(azimuth, gaze, head)
  const anchor = faceAnchor(azimuth, elevation, framing)
  const aspect = aspectFor(framing)

  const camera = [
    `${aspect}，镜头在${DIRECTION_CN[azimuth.id] || `偏 ${azimuth.azimuth} 度`}、`,
    `${elevation.id === 'eye' ? '和她双眼同高' : elevation.id === 'low' ? '比她的眼睛低、朝上看' : elevation.id === 'high' ? '比她的头顶高、朝下看' : '几乎在她头顶正上方、垂直朝下'}，`,
    `距离约 ${framing.distance} 米，${framing.note}`,
  ].join('')

  const body = [
    `身体和镜头成 ${rot.body} 度夹角，`,
    rot.body === 0 ? '正面朝镜头，肩线是横的；' : rot.body >= 90 ? '侧对镜头，两条肩线叠成一条竖线；' : '斜对镜头，肩线是一条斜线；',
    rot.head === 0
      ? '头不转，脸和身体同一个朝向。'
      : rot.head >= 60
        ? `头向镜头方向拧回 ${rot.head} 度，等于回头看，脖子会拧出皱褶。`
        : `头偏 ${rot.head} 度。`,
    `${visibility(azimuth)}。`,
  ].join('')

  const frameLine = [
    `脸中心落在画面横向 ${anchor.x}%、纵向 ${anchor.y}%，`,
    `${framing.crop}；`,
    azimuth.id === 'back' ? '不要给任何正脸或侧脸。' : '',
  ].join('')

  // 英文锚点：MOSS 对英文方位词更敏感，和中文一起写不冲突
  const en = [
    `${azimuth.azimuth} degree camera azimuth,`,
    azimuth.id === 'profile' ? 'side view of the face, profile shot, only one side of the face visible,' : '',
    azimuth.id === 'back' ? 'seen from behind, back view, no face visible,' : '',
    azimuth.id === 'quarter' ? 'three-quarter view, three-quarter face,' : '',
    azimuth.id === 'over-shoulder' ? 'over the shoulder shot, shoulder in foreground,' : '',
    elevation.id === 'low' ? 'low angle shot, camera below eye level,' : '',
    elevation.id === 'high' ? 'high angle shot, camera above head,' : '',
    elevation.id === 'top' ? 'top down view, bird eye view,' : '',
    `${framing.id === 'close' ? 'close-up' : framing.id === 'bust' ? 'upper body' : framing.id === 'full' ? 'full body' : 'wide shot'},`,
    gaze.id === 'camera' ? 'looking at viewer,' : gaze.id === 'closed' ? 'eyes closed,' : 'looking away from camera,',
  ].filter(Boolean).join(' ')

  return {
    title: `${azimuth.name} · ${elevation.name} · ${framing.name}`,
    camera,
    body,
    frame: frameLine,
    en,
    negative: negativeFor(azimuth, framing),
    notes: [azimuth.note, elevation.note, gaze.note].filter(Boolean),
    aspect,
  }
}

/** 这个机位要额外压的词。压错方向比不压还糟，所以只给这一档真正需要的那几条。 */
export function negativeFor(azimuth, framing) {
  const out = []
  if (azimuth.id === 'profile') out.push('front view', 'facing camera', 'symmetrical face', 'both eyes visible', 'full frontal')
  if (azimuth.id === 'back') out.push('visible face', 'front view', 'profile view', 'visible eyes', 'turned head')
  if (azimuth.id === 'quarter') out.push('full frontal', 'symmetrical face')
  if (azimuth.id === 'over-shoulder') out.push('front view', 'flat frontal')
  if (framing.id === 'close') out.push('cropped eyes', 'cropped chin')
  if (framing.id === 'full') out.push('cropped feet', 'cropped head')
  return out.join(', ')
}

/** 一段话，直接贴进提示词第二段（构图与机位）。 */
export function renderCameraBlock(params) {
  const c = composeAngle(params)
  return [
    `【机位】${c.title}`,
    '',
    `${c.camera}`,
    `${c.body}`,
    `${c.frame}`,
    '',
    `英文锚点：${c.en}`,
    c.negative ? `要加进负面的：${c.negative}` : '',
  ].filter(Boolean).join('\n')
}
