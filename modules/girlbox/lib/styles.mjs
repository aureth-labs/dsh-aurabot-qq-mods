// 画风库：每次随机抽一种，加上随机的人物特征，拼成提示词。
//
// 设计：不写死完整提示词，而是「画风 + 人物 + 场景 + 构图」四段随机组合。
// 这样每次出来的东西差异大，盲盒才有惊喜感。

import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 画师画风库（805 条，来自 koishi-plugin-ai-painter-helper 的 P 站人气画师库）。
 *
 * 为什么单独一个 json 文件而不是写在这个 .mjs 里：
 *   122KB 的数据塞进代码文件会让 grep / 阅读都很难受，分开更好维护。
 *   读取时是同步的、只在模块加载时读一次，不影响运行性能。
 *
 * 数据里混进过中文分类名（「日系插画·清新 visual language」这种），
 * 是我们生成时就清掉的，这里只做兜底再清一次。
 */
let ARTISTS = []
try {
  const here = dirname(fileURLToPath(import.meta.url))
  const file = join(here, '..', 'assets', 'artists.json')
  if (existsSync(file)) {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(raw)) {
      ARTISTS = raw
        .filter((x) => x && x.n && x.s)
        .map((x) => ({
          zh: String(x.n),           // 画师名（也当播报用）
          artists: String(x.a || ''), // 画师英文名
          styles: String(x.s)         // 画风词
            .replace(/[\u4e00-\u9fa5·]+\s*visual language,?\s*/g, '')
            .trim(),
          category: String(x.c || ''),
        }))
        .filter((x) => x.styles)
    }
  }
} catch (e) {
  ARTISTS = [] // 读不到就当没有，功能自动退化成只用内置 20 种
}

/** 内置画师画风库有多少条（给面板显示）。 */
export const ARTIST_COUNT = ARTISTS.length
/** 按分类统计（给面板显示）。 */
export function artistCategories () {
  const m = new Map()
  for (const a of ARTISTS) m.set(a.category || '未分类', (m.get(a.category || '未分类') || 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }))
}

/** 画风（美术流派 / 渲染方式）。每个都带英文，因为模型对英文画风词更敏感。 */
export const STYLES = [
  { zh: '日系二次元插画', en: 'anime illustration, cel shading, clean lineart' },
  { zh: '韩系厚涂', en: 'korean semi-realistic digital painting, soft rendering' },
  { zh: '水彩手绘', en: 'watercolor painting, soft washes, paper texture' },
  { zh: '赛璐璐动画风', en: 'cel-shaded anime, flat colors, crisp outlines' },
  { zh: '厚涂油画', en: 'oil painting, thick impasto brush strokes' },
  { zh: '像素画', en: 'pixel art, 16-bit style, limited palette' },
  { zh: '赛博朋克', en: 'cyberpunk, neon lights, futuristic city' },
  { zh: '吉卜力风', en: 'studio ghibli style, warm soft colors, hand-drawn background' },
  { zh: '哥特暗黑', en: 'gothic dark aesthetic, moody lighting, intricate detail' },
  { zh: '国风工笔', en: 'chinese gongbi painting, fine brushwork, traditional' },
  { zh: '印象派', en: 'impressionist painting, loose brushwork, light and shadow' },
  { zh: '蒸汽波', en: 'vaporwave aesthetic, pastel gradients, retro glitch' },
  { zh: '素描手稿', en: 'pencil sketch, graphite, crosshatching' },
  { zh: '扁平插画', en: 'flat vector illustration, minimal geometric shapes' },
  { zh: '3D 渲染', en: '3d render, octane, soft studio lighting' },
  { zh: '黑白漫画', en: 'black and white manga, screentone, ink lines' },
  { zh: '美漫风格', en: 'american comic style, bold outlines, dynamic shading' },
  { zh: '浮世绘', en: 'ukiyo-e woodblock print, flat colors, detailed pattern' },
  { zh: '蒸汽朋克', en: 'steampunk, brass machinery, victorian detail' },
  { zh: '低多边形', en: 'low poly art, faceted geometry, stylized' },
]

/** 内置基础画法有多少种（给面板显示，别在面板里写死数字）。 */
export const STYLE_COUNT = STYLES.length

/** 人物特征：发色 / 瞳色 / 发型 / 服装风格。分成几组各自随机，组合数很大。 */
export const HAIR_COLORS = [
  ['银白长发', 'silver white long hair'],
  ['乌黑齐肩', 'black shoulder-length hair'],
  ['栗色卷发', 'chestnut brown curly hair'],
  ['粉色双马尾', 'pink twin tails'],
  ['浅金短发', 'pale blonde short hair'],
  ['深蓝长直发', 'deep blue straight long hair'],
  ['酒红马尾', 'wine red ponytail'],
  ['灰紫渐变发', 'gray-purple gradient hair'],
  ['青绿色中长发', 'teal medium hair'],
  ['橙棕短发', 'orange brown bob hair'],
]

export const EYES = [
  ['红瞳', 'crimson red eyes'],
  ['金瞳', 'golden amber eyes'],
  ['翠绿瞳', 'emerald green eyes'],
  ['冰蓝瞳', 'ice blue eyes'],
  ['紫瞳', 'violet purple eyes'],
  ['异色瞳', 'heterochromia, two different colored eyes'],
]

export const OUTFITS = [
  ['白色连衣裙', 'white summer dress'],
  ['黑色哥特礼裙', 'black gothic lolita dress'],
  ['学院制服', 'school uniform with blazer'],
  ['宽松毛衣', 'oversized knit sweater'],
  ['汉服', 'hanfu traditional chinese dress'],
  ['机能风外套', 'techwear jacket with straps'],
  ['水手服', 'sailor uniform'],
  ['皮夹克', 'leather jacket'],
  ['浴衣', 'yukata with floral pattern'],
  ['针织开衫', 'cardigan over blouse'],
]

/** 场景 / 氛围。 */
export const SCENES = [
  ['樱花树下', 'under cherry blossom tree'],
  ['雨夜街头', 'rainy night street, wet reflections'],
  ['图书馆', 'quiet library, tall bookshelves'],
  ['海边黄昏', 'seaside at sunset, golden light'],
  ['天台星空', 'rooftop under starry sky'],
  ['咖啡馆窗边', 'cafe by the window, warm light'],
  ['雪地', 'snowy landscape, soft snowfall'],
  ['复古车站', 'retro train station'],
  ['花田', 'field of flowers, bright daylight'],
  ['赛博都市', 'futuristic neon city street'],
]

/** 构图（影响人物在画面里的位置）。 */
/**
 * 动作 / 姿势。
 *
 * 为什么要单独一组（2026-11-29 使用者反馈）：
 * 原来没有动作描述，模型默认给「站着半身」，几十张全一个样。
 * 加了一组动作之后，站着、坐着、躺着、睡觉、散步、学习……每次不一样。
 *
 * 每条的英文里都带 full body / whole body 之类的词，
 * 配合下面的 SHAPES 一起，把画面从「半身」拉到「全身」。
 */
export const ACTIONS = [
  { zh: '站着', en: 'standing, full body shot, casual standing pose' },
  { zh: '坐着', en: 'sitting on a chair, full body visible, relaxed sitting pose' },
  { zh: '躺着', en: 'lying down, full body in frame, relaxed lying pose' },
  { zh: '睡觉', en: 'sleeping peacefully, lying on bed, full body visible' },
  { zh: '散步', en: 'walking on the street, full body, mid-stride, hair flowing' },
  { zh: '学习', en: 'studying at a desk, sitting with books and notebooks, full body' },
  { zh: '看书', en: 'reading a book, holding book, full body view' },
  { zh: '喝咖啡', en: 'holding a coffee cup, sitting by the window, full body' },
  { zh: '拍照', en: 'holding a camera taking a photo, standing, full body' },
  { zh: '跳起来', en: 'jumping in the air, dynamic full body pose, energetic' },
  { zh: '回头看', en: 'looking back over shoulder, standing full body' },
  { zh: '伸懒腰', en: 'stretching arms upward, full body, morning stretch' },
  { zh: '抱着玩偶', en: 'hugging a plush toy, sitting, full body visible' },
  { zh: '撑伞', en: 'holding an umbrella, standing, full body' },
  { zh: '骑车', en: 'riding a bicycle, full body, motion' },
  { zh: '整理头发', en: 'adjusting hair with one hand, standing, full body' },
  { zh: '倚着墙', en: 'leaning against a wall, standing, full body' },
  { zh: '蹲着', en: 'crouching down, full body visible' },
  { zh: '跳舞', en: 'dancing gracefully, dynamic full body pose' },
  { zh: '弹乐器', en: 'playing a musical instrument, sitting, full body' },
]

/**
 * 构图：**统一拉成全身**。
 *
 * 原来 portrait 是 upper body focus（半身），这就是「全是半身图」的直接原因。
 * 现在三种构图都显式写 full body，只是取景宽窄不同。
 * 排序把竖图放第一位：1024×1536 的比例最容易装下整个人。
 */
export const SHAPES = [
  { key: 'portrait', zh: '竖图', en: 'full body portrait, entire body from head to toe in frame, vertical composition' },
  { key: 'wide', zh: '宽幅', en: 'wide cinematic full body shot, entire body visible, detailed background' },
  { key: 'square', zh: '方图', en: 'square composition, full body centered, whole body in frame' },
]

/** 竖图权重更高：默认多出竖图，全身更容易画全。 */
const SHAPE_POOL = ['portrait', 'portrait', 'portrait', 'wide', 'square']
export const pickShape = (rnd = Math.random) => {
  const key = SHAPE_POOL[Math.floor(rnd() * SHAPE_POOL.length)] || 'portrait'
  return SHAPES.find((s) => s.key === key) || SHAPES[0]
}

/**
 * 固定「人物」二次元：开关打开时，把**人物本身**定成二次元角色。
 *
 * ★ 只固定人物，不固定画法 ★
 * 使用者明确要求：这个开关只管人物是二次元角色，
 * 画法（水彩 / 赛博朋克 / 像素 / 油画…）依然从 STYLES 里随机。
 *
 * 所以英文里刻意只说 "anime girl character"，不带 "anime style" 这种
 * 会连画面渲染方式一起定死的说法——后面接的 style.en 才是这次的画法。
 */
export const ANIME_BASE = {
  zh: '二次元人物',
  en: 'anime girl character, 2d anime girl, big expressive anime eyes, anime facial features',
}

/** 随机取一个。 */
export const pickOne = (list, rnd = Math.random) => list[Math.floor(rnd() * list.length)] || list[0]

/**
 * 抽一个「画风」——可能是内置的 20 种基础画法，也可能是 805 个画师画风之一。
 *
 * 混合策略（2026-11-29 使用者选的）：
 *   · 60% 抽画师画风（805 条，更新鲜）
 *   · 40% 抽内置基础画法（20 条，稳定、不容易跑偏）
 * 两者都返回统一形状 { zh, en, artists? }：
 *   · 基础画法：zh=画法名，en=画法英文
 *   · 画师画风：zh=画师名，en=画师 + 画风词
 *
 * 抽不到画师库（文件缺失）时自动退回只用内置，不会崩。
 */
/**
 * 抽一个「画风」——可能是内置的 20 种基础画法，也可能是 805 个画师画风之一。
 *
 * 由面板两个开关决定（2026-11-29 使用者要求）：
 *   useArtist=false, useBase=true   → 只用基础画法
 *   useArtist=true,  useBase=false  → 只用画师画风
 *   useArtist=true,  useBase=true   → 按 6:4 混合（画师占多数）
 *   两个都关                        → 退回全随机（不给用户「什么都没有」的死路）
 *
 * @param {{useArtist?:boolean, useBase?:boolean, rnd?:Function}} opts
 */
function pickStyleAny ({ useArtist = true, useBase = true, rnd = Math.random } = {}) {
  const artistOk = ARTISTS.length > 0 && useArtist
  const baseOk = useBase

  // 两个都关 → 退回都开（免得一次都抽不出来）
  if (!artistOk && !baseOk) return pickStyleAny({ useArtist: true, useBase: true, rnd })

  let pickArtist
  if (artistOk && baseOk) pickArtist = rnd() < 0.6      // 混合：画师 60%
  else pickArtist = artistOk                              // 只有一个可选

  if (pickArtist) {
    const a = ARTISTS[Math.floor(rnd() * ARTISTS.length)]
    if (a) {
      // 画师名总是要进提示词（模型靠它才能模仿那个画师）。
      // ⚠ 之前写成「artists !== zh 才拼」，当两者相同（比如 "zuo daoxing"）时
      //   就把画师名漏掉了，画风等于没生效（2026-11-29 复查发现）。
      const hasArtist = a.artists && a.styles.toLowerCase().includes(a.artists.toLowerCase())
      const en = hasArtist ? a.styles : (a.artists ? `${a.artists}, ${a.styles}` : a.styles)
      return { zh: a.zh, en, artists: a.artists || a.zh, isArtist: true }
    }
  }
  const base = pickOne(STYLES, rnd)
  return { zh: base.zh, en: base.en, artists: '', isArtist: false }
}

/**
 * 生成这一次的「盲盒配方」：画风 + 人物 + 动作 + 场景 + 构图。
 *
 * @param {object} opts
 * @param {boolean} opts.animeBase  是否固定二次元基调（面板开关）
 * @param {Function} opts.rnd        随机源（测试用）
 * @returns {{style, hair, eyes, outfit, action, scene, shape, prompt, label, anime:boolean}}
 */
export function rollBox ({ animeBase = false, useArtist = true, useBase = true, rnd = Math.random } = {}) {
  // 兼容老调用：rollBox(rnd)
  if (typeof animeBase === 'function') { rnd = animeBase; animeBase = false; useArtist = true; useBase = true }

  const style = pickStyleAny({ useArtist, useBase, rnd })
  const hair = pickOne(HAIR_COLORS, rnd)
  const eyes = pickOne(EYES, rnd)
  const outfit = pickOne(OUTFITS, rnd)
  const action = pickOne(ACTIONS, rnd)
  const scene = pickOne(SCENES, rnd)
  const shape = pickShape(rnd)

  // 提示词用英文（模型对英文画风词更准），中文标签用来播报
  const parts = [`a beautiful girl, ${hair[1]}, ${eyes[1]}, wearing ${outfit[1]}`]
  // 二次元基调放最前面：模型对开头和结尾的权重更高，放前面能把人物定成二次元底子
  if (animeBase) parts.unshift(ANIME_BASE.en)
  // 动作放在人物后面、场景前面：先定「她在做什么」，再交给场景和画风渲染
  parts.push(action.en, scene[1], style.en, shape.en, 'highly detailed, best quality')
  // 结尾再强调一次全身：模型对末尾的词很敏感，这一句是「别裁成半身」的保险
  parts.push('full body shot, whole body visible, head to toe')
  const prompt = parts.join(', ')

  // 播报文案：只报画风 + 发色瞳色。
  // 动作不写进播报（2026-11-29 使用者要求）——留着当彩蛋，出图才知道是什么姿势。
  // 「固定二次元人物」也是设定不是抽到的东西，同样不写。
  // 画师画风时 zh 就是画师名，播报出来是「ask·清透水感 · 银白长发红瞳」这种。
  const label = `${style.zh} · ${hair[0]}${eyes[0]}`

  return { style, hair, eyes, outfit, action, scene, shape, prompt, label, anime: Boolean(animeBase), isArtist: Boolean(style.isArtist) }
}
