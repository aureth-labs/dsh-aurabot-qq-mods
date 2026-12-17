// 机位词表：把口语里的「侧面机位」「俯拍」「过肩」拆成六个可测量的量。
//
// 为什么不是「一个词对一段提示词」：
// 「侧面」这三个字在中文里至少指三种画面，模型只会挑它最熟的那种（通常是四分之三正面），
// 于是要侧面出来还是正面。所以这里先把口语拆成参数，再由 compose.mjs 拼成句子：
//
//   azimuth    方位角。0 = 镜头正对她胸前，90 = 镜头在她观者左侧，180 = 背后
//   elevation  俯仰。负 = 仰拍，0 = 平视，正 = 俯拍
//   framing    景别。决定镜头离多远、画面裁到哪
//   body       身体相对镜头的朝向（度）
//   head       头相对身体的转向（度）。0 = 同向，90 = 回头看向镜头
//   gaze       视线落点：camera / off / down / up / closed
//
// 参数是「相对量」，不是绝对坐标，所以换个场景照样能用。

/** 方位角。名字里的方向按观者视角说，不说「她的左边」。 */
export const AZIMUTHS = [
  {
    id: 'front',
    name: '正面',
    aliases: ['正视', '正对', 'front', 'frontal'],
    azimuth: 0,
    face: 'full-frontal',
    note: '整张脸左右对称地对着镜头。最容易画，也最不像有情绪的一张。',
  },
  {
    id: 'quarter',
    name: '四分之三侧',
    aliases: ['四分之三', '三分之二', '侧四十五', '45度', 'quarter', 'three-quarter'],
    azimuth: 45,
    face: 'three-quarter',
    note: '脸转开四十五度，一只眼全、一只眼窄。人像里最耐看的一档。',
  },
  {
    id: 'profile',
    name: '正侧',
    aliases: ['侧面', '侧脸', '侧身', 'profile', 'side view'],
    azimuth: 90,
    face: 'profile',
    note: '镜头在她观者左侧九十度，只能看见一侧的轮廓：额头、鼻梁、嘴唇、下巴连成一条线。另一只眼基本看不见。',
  },
  {
    id: 'back',
    name: '背面',
    aliases: ['背影', '背对', 'back', 'rear', 'from behind'],
    azimuth: 180,
    face: 'hidden',
    note: '后脑、后颈、肩胛、后背。脸一点不露。',
  },
  {
    id: 'over-shoulder',
    name: '过肩',
    aliases: ['越肩', '肩后', 'over shoulder', 'over-the-shoulder'],
    azimuth: 135,
    face: 'partial-back',
    note: '镜头从她肩后越过去，看见后脑和一小截侧脸，前景压一大块肩膀。',
  },
]

/** 俯仰角。正数往下看，负数往上看。 */
export const ELEVATIONS = [
  {
    id: 'low',
    name: '仰拍',
    aliases: ['低机位', '从下往上', 'low angle', 'from below'],
    elevation: -30,
    note: '镜头低于她的眼睛、朝上。腿长、气场压人；下巴和鼻孔会变重。',
  },
  {
    id: 'eye',
    name: '平视',
    aliases: ['同高', 'eye level', 'flat'],
    elevation: 0,
    note: '镜头和她双眼同高。最中性的一档。',
  },
  {
    id: 'high',
    name: '俯拍',
    aliases: ['高机位', '从上往下', 'high angle', 'from above'],
    elevation: 35,
    note: '镜头高于她的头顶、朝下。显小、显弱；头顶和肩背占的面积会变大。',
  },
  {
    id: 'top',
    name: '顶拍',
    aliases: ['正上方', '鸟瞰', 'top down', "bird's eye"],
    elevation: 80,
    note: '几乎垂直往下。只能看见头顶、肩线和一点胸前；脸会被压扁，慎用。',
  },
]

/** 景别。决定镜头距离和裁切位置。 */
export const FRAMINGS = [
  {
    id: 'close',
    name: '特写',
    aliases: ['大特写', '贴脸', 'close-up', 'closeup', 'tight'],
    distance: 0.6,
    crop: '画面下缘切在锁骨',
    note: '只有脸和一点脖子。眼睛、睫毛、嘴是主体。',
  },
  {
    id: 'bust',
    name: '半身',
    aliases: ['胸像', '上半身', 'bust', 'half body', 'upper body'],
    distance: 1.6,
    crop: '画面下缘切在胯或大腿上段',
    note: '头肩胸都进画面，手能进得来。',
  },
  {
    id: 'full',
    name: '全身',
    aliases: ['站姿', '整身', 'full body', 'full-body'],
    distance: 3.2,
    crop: '脚要完整进画面，脚底留一点地',
    note: '从头到脚，服装和站姿都看得见。',
  },
  {
    id: 'wide',
    name: '远景',
    aliases: ['大全景', '广角', 'wide shot', 'long shot'],
    distance: 8,
    crop: '人只占画面高度的一小部分',
    note: '环境是主角，人是比例尺。',
  },
]

/** 视线。 */
export const GAZES = [
  { id: 'off', name: '不看镜头', aliases: ['视线偏开', 'off camera', 'looking away'], note: '视线落向画面外，最自然的一档。' },
  { id: 'camera', name: '看镜头', aliases: ['对视', '看过来', 'eye contact', 'looking at camera'], note: '和镜头对视。侧面机位要看镜头就得回头，见 conflicts.mjs。' },
  { id: 'down', name: '垂眼', aliases: ['低头', '看下面', 'looking down'], note: '视线落在下方，安静、蔫。' },
  { id: 'up', name: '抬眼', aliases: ['往上看', 'looking up'], note: '眼皮压着但视线往上，挑衅或不耐烦。' },
  { id: 'closed', name: '闭眼', aliases: ['闭上眼睛', 'eyes closed'], note: '闭眼只在少数情绪里成立。' },
]

const ALL = [...AZIMUTHS, ...ELEVATIONS, ...FRAMINGS, ...GAZES]

/** 按别名查一档。返回 { kind, entry } 或 null。 */
export function findEntry(word) {
  const w = String(word || '').trim().toLowerCase()
  if (!w) return null
  for (const [kind, list] of [['azimuth', AZIMUTHS], ['elevation', ELEVATIONS], ['framing', FRAMINGS], ['gaze', GAZES]]) {
    for (const entry of list) {
      if (entry.id === w || entry.name === w) return { kind, entry }
      if (entry.aliases.some((a) => a.toLowerCase() === w)) return { kind, entry }
    }
  }
  return null
}

/** 这一档属于哪一类。 */
export function kindOf(word) {
  return findEntry(word)?.kind || null
}

/**
 * 把一句话拆成机位参数。
 * 认不出的词原样留在 rest 里，不猜。
 */
export function parseAngle(text) {
  const raw = String(text || '').trim()
  const tokens = raw.split(/[\s,，、+＋/]+/).filter(Boolean)
  const out = {
    raw,
    azimuth: null,
    elevation: null,
    framing: null,
    gaze: null,
    rest: [],
    unknown: [],
  }
  for (const token of tokens) {
    const hit = findEntry(token)
    if (!hit) {
      out.unknown.push(token)
      continue
    }
    if (out[hit.kind]) {
      // 同一类说了两次，后说的盖前面的，但留个记号
      out.unknown.push(token)
      out[hit.kind] = hit.entry
      continue
    }
    out[hit.kind] = hit.entry
  }
  return out
}

/** 列某一类或全部机位名字，给命令回执用。 */
export function listNames(kind) {
  const list = kind === 'azimuth' ? AZIMUTHS
    : kind === 'elevation' ? ELEVATIONS
      : kind === 'framing' ? FRAMINGS
        : kind === 'gaze' ? GAZES
          : ALL
  return list.map((e) => e.name).join(' / ')
}
