// 内置模块：画图。主人在 QQ 里直接说「画图 白发红瞳美少女」，插件就调生图模型画好、把图发回聊天。
//
// 两种交付方式（面板「画完交给 ta 发」开关）：
//   - 关（默认）：画好直接发 QQ，不经过人格、不进对话，最快；
//   - 开：画好后把图交给 AI 人格，由她按自己的人设配一句话再发出去。
//
// 和「生图」模块的分工：
//   - 生图（imagegen）：她自己决定画不画，用 qq_draw_image 工具；
//   - 画图（本模块）：主人打「画图 …」，走的是关键词直通。
// 两页各有各的服务地址 / Key / 模型：本页填了就用本页的，没填就借用「生图」页的。

import { readFileSync, readdirSync, statSync, unlinkSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { basename, extname, isAbsolute, join } from 'node:path'
import { loadLearn, saveLearn, learnWord, dictWithLearned, candidatesOf, pruneMissed, MAX_DICT_LINES, webSearch } from './lib/learn.mjs'
// ★ 2026-11-30：下面这些原本取的是插件内部源码，全部换成模块自带的 lib/。
// 这样不再依赖插件内部结构，能上架模块市场（不会因为插件升级就崩）。
import { createImageGen, fetchOpenAIModels } from './lib/imagegen.mjs'
import { mimeOf, metaOf, dataDir } from './lib/common.mjs'
import { redact } from './lib/redact.mjs'
import { segmentBytes } from './lib/net.mjs'
import { readBody, readQuery, sendRaw } from './lib/http.mjs'
// WD14 反推模型：给「分析」做交叉校验，压掉视觉模型的幻觉（2026-12-02 加）
import { tagImage, factsForPrompt, probe as wdProbe, WD_MODELS, DEFAULT_WD_MODEL, RATING_ZH } from './lib/wdtagger.mjs'

/**
 * 存图自己管，**不借用「生图」那边的 paintings.js**。
 * 为什么：Aurabot 1.3.0 起 paintings.js 取消了子目录参数（dir 一传就被忽略），
 * 画图的图会和生图的图混在一个文件夹里；而且它的根目录写死成数据目录，
 * 跟着「生图」页的「存图目录」一起搬盘也失效了。
 * 所以这里自己算目录：
 *   - 面板「存图目录」填了绝对路径 → 就用它；
 *   - 没填 → 数据目录下 imagegen/paintcmd/（和生图分开）。
 */
const PAINT_SUB = 'paintcmd'
const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

/** 存图相关的几个小工具在 setup 里可能被调用得比较晚，这里留一份 api 引用（setup 时赋值）。 */
let apiRef = null

/** 当前该用的存图目录（每次现算：面板一改立刻生效，不用重启）。 */
const galleryDir = () => {
  const raw = String(apiRef?.settings?.().dir ?? '').trim()
  if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(raw)) return raw.replace(/[\\/]+$/, '')
  return join(dataDir('imagegen'), PAINT_SUB)
}

/** 纯文件名才算数，挡住 ../ 之类。 */
const safeName = (file) => {
  const name = String(file || '').trim()
  if (!name || name !== basename(name)) return ''
  if (isAbsolute(name) || name.includes('\0')) return ''
  return IMG_EXT.has(extname(name).toLowerCase()) ? name : ''
}

/** 存一张，返回绝对路径；失败返回 ''。 */
/**
 * 存一张，返回绝对路径；失败返回 ''。
 * @param {Buffer} buf
 * @param {string} prompt   用户原话（拿来生成文件名，好认）
 * @param {string} expanded 扩写后的 tag（可空；只记进日志，不进文件名）
 * @param {Date} now
 */
const savePainting = (buf, prompt, expanded = '', now = new Date()) => {
  // 兼容老调用 savePainting(buf, prompt, someDate)
  if (expanded instanceof Date) { now = expanded; expanded = '' }
  try {
    const d = galleryDir()
    mkdirSync(d, { recursive: true })
    const p = (n) => String(n).padStart(2, '0')
    const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
    const slug = String(prompt || '图').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 20)
    const ext = ({ 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' })[mimeOf(buf)] || 'png'
    const file = join(d, `${stamp}-${slug}.${ext}`)
    writeFileSync(file, buf)
    return file
  } catch (error) {
    return ''
  }
}

/** 最近画的那几张（新的在前）。 */
const listPaintings = (limit = 20) => {
  const n = Math.min(50, Math.max(1, Math.round(Number(limit) || 20)))
  const folder = galleryDir()
  let names = []
  try {
    names = readdirSync(folder).filter((f) => IMG_EXT.has(extname(f).toLowerCase()))
  } catch (error) {
    return { items: [], total: 0, limit: n }
  }
  const all = []
  for (const file of names) {
    try {
      const st = statSync(join(folder, file))
      const m = metaOf(file)
      all.push({ file, bytes: st.size, at: m.at || st.mtimeMs, prompt: m.prompt })
    } catch (error) {}
  }
  all.sort((a, b) => b.at - a.at)
  return { items: all.slice(0, n), total: all.length, limit: n }
}

/** 这张图在本机的绝对路径；不合法或不存在返回 ''。 */
const paintingPath = (file) => {
  const name = safeName(file)
  if (!name) return ''
  const full = join(galleryDir(), name)
  return existsSync(full) ? full : ''
}

/** 删掉一张。 */
const removePainting = (file) => {
  const name = safeName(file)
  if (!name) return { ok: false, message: '文件名不对' }
  const full = join(galleryDir(), name)
  if (!existsSync(full)) return { ok: false, message: '这张已经不在了' }
  try {
    unlinkSync(full)
    return { ok: true, message: '删掉了', file: name }
  } catch (error) {
    return { ok: false, message: '删不掉：' + error.message }
  }
}

/** 用系统文件管理器打开存图目录。 */
const openPaintFolder = () => {
  const d = galleryDir()
  try {
    mkdirSync(d, { recursive: true })
    const opts = { detached: true, stdio: 'ignore' }
    if (process.platform === 'win32') spawn('explorer.exe', [d], opts).unref()
    else if (process.platform === 'darwin') spawn('open', [d], opts).unref()
    else spawn('xdg-open', [d], opts).unref()
    return { ok: true, message: '打开了：' + d, path: d }
  } catch (error) {
    return { ok: false, message: '打不开文件夹：' + error.message, path: d }
  }
}

/**
 * 指令词：**只留「画图」一个**。
 * 别的写法（画一张 / 生图 / 出图 / 帮我画 …）容易和「生图」那边搞混，已经去掉。
 */
const VERBS = ['画图']

/** 结尾的构图词：方图 / 竖图 / 横图 / 宽幅（含常见别名）。 */
const SHAPES = { 方图: 'square', 方形: 'square', 正方形: 'square', 竖图: 'portrait', 竖版: 'portrait', 横图: 'landscape', 横版: 'landscape', 宽幅: 'wide' }

/** 开画之前先说的那句（让人知道在画了），面板里可以改。 */
export const NOTICE_DEFAULT = '在画了喵'

/**
 * 分析开始前先说的那句（2026-12-02 使用者要求）。
 *
 * 为什么要：分析要 20~40 秒（WD 校验 + 视觉模型），中途没任何反馈，
 * 用户会以为没触发、又发一遍。给一句提示就安心了。
 * 面板里可以改；留空 = 不说。
 */
export const ANALYZE_NOTICE_DEFAULT = '正在识别，请稍等...'

/** 备用接口最多几个（和生图那边一样是「按顺序试」的有序列表；这里限 9 个，够用又不至于刷屏）。 */
export const MAX_FALLBACKS = 9

/**
 * 「AI 扩写」的默认自定义词典。
 *
 * 为什么需要：光靠通用规则，模型会把群里的昵称/黑话直译成生物特征。
 * 2026-11-29 实测：「大肥鱼」被扩写成 anthropomorphic whale girl + whale tail + dorsal fin，
 * 画出来是一条鲸鱼娘，完全不是用户想要的角色。
 *
 * 格式：一行一条，`词 = 应该怎么理解`。面板里可以自己加，加的词优先级高于默认规则。
 */
export const DEFAULT_EXPAND_DICT = [
  '大肥鱼 = 圆润可爱的女孩（chubby cute girl），不是鱼、不是鲸鱼',
  '肥鱼 = 同上，圆润可爱的女孩',
  '拟人 = 画成人类角色，保留原物的配色/符号/气质，不是画原物本身',
  'deepseek = 蓝色科技感品牌，用蓝白配色 + 科技元素',
].join('\n')

/** 备用接口的槽位：1..9。槽位号一旦分配就不变，Key 按槽位存，所以「上移 / 下移」不会把 Key 弄错位。 */
export const SLOT_RANGE = Array.from({ length: MAX_FALLBACKS }, (_, i) => i + 1)

/** 取这条备用接口占着的槽位（老数据没写 slot 时按数组位置补一个）。 */
const slotOf = (e, index) => {
  const n = Math.round(Number(e?.slot) || 0)
  if (n >= 1 && n <= MAX_FALLBACKS) return n
  return Math.min(MAX_FALLBACKS, index + 1)
}

/**
 * 把「备用接口」列表整理成能给 createImageGen 用的形状。
 * 每条备用接口是**另一家服务商**，所以地址 / 模型 / Key 都是它自己的：
 *   fallbacks:    [{ slot, baseUrl, model }, …]
 *   fallbackKeys: { '1': key, '2': key, … }   ← 按槽位存，不进 fallbacks 数组
 * 为什么 Key 单独一张表：fallbacks 是数组，面板保存时整组替换，
 * 数组项里夹 Key 很容易在「保存 → 再编辑」时被空串冲掉；按槽位存就稳，
 * 而且 core/config.js 的 registerSecretField 是按路径脱敏的，固定 9 条路径正好能预先登记。
 * 缺地址或缺模型的整条丢掉（用户可能刚点「添加」还没填）。
 * @param {any} s 模块设置（api.settings() 的返回值）
 * @returns {Array<{baseUrl:string, model:string, apiKey:string}>}
 */
export function normalizeFallbacks(s) {
  const list = Array.isArray(s?.fallbacks) ? s.fallbacks : []
  const keys = s?.fallbackKeys && typeof s.fallbackKeys === 'object' ? s.fallbackKeys : {}
  const out = []
  for (let i = 0; i < Math.min(list.length, MAX_FALLBACKS); i++) {
    const e = list[i] || {}
    const baseUrl = String(e.baseUrl || '').trim()
    const model = String(e.model || '').trim()
    if (!baseUrl || !model) continue
    out.push({ baseUrl, model, apiKey: String(keys[String(slotOf(e, i))] || '').trim() })
  }
  return out
}

/** 新加一条备用接口时，挑一个还没被占的槽位。 */
export function nextSlot(list) {
  const used = new Set((Array.isArray(list) ? list : []).map((e, i) => slotOf(e, i)))
  for (const n of SLOT_RANGE) if (!used.has(n)) return n
  return 0
}

/** 这句话是不是在要动图（和「生图」那边的口径一致：明确说动图才画动图）。 */
export function wantsGif(text) {
  return /(动图|动起来|会动|gif|GIF|循环动画|让画面动)/.test(String(text || ''))
}

/**
 * 「画图 改成这种风格」后面跟着一张图 → 那张图就是参考图。
 * 只要这条消息本身带了图（不管图出现在文字前面还是后面，QQ 里都算同一条），
 * 就把最后一张当参考图；没带图就返回 false，走普通的纯文字画图。
 * 图片本身不在这里读，交给 hub.referenceImage('last') —— 它只认这个聊天最近收到的图，
 * 不接受路径 / 网址，安全口径和「生图」那边一致。
 * @param {{images?: any[]}} msg
 */
export function hasReferenceImage(msg) {
  return Boolean(msg && Array.isArray(msg.images) && msg.images.length > 0)
}

/**
 * 数一张 GIF 有几帧（跳过压缩数据，不解码整图）。
 * 和「生图」模块 features/image-format.js 里的 gifFrameCount 同一套逻辑：
 * 判「是不是真的多帧」，单帧 GIF 说明接口没按动图生成，得报错而不是当动图发出去。
 */
export function gifFrameCount(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 14 || !/^GIF8[79]a$/.test(buf.toString('ascii', 0, 6))) return 0
  let p = 13 + ((buf[10] & 128) ? 3 * (1 << ((buf[10] & 7) + 1)) : 0)
  let frames = 0
  const skipBlocks = () => {
    while (p < buf.length) {
      const n = buf[p++]
      if (!n) return true
      p += n
      if (p > buf.length) return false
    }
    return false
  }
  while (p < buf.length) {
    const tag = buf[p++]
    if (tag === 0x3b) return frames
    if (tag === 0x21) { if (p >= buf.length) return 0; p++; if (!skipBlocks()) return 0 }
    else if (tag === 0x2c) {
      if (p + 9 > buf.length) return 0
      const packed = buf[p + 8]; p += 9
      if (packed & 128) p += 3 * (1 << ((packed & 7) + 1))
      if (p >= buf.length || buf[p] < 2 || buf[p] > 8) return 0
      p++
      if (!buf[p] || !skipBlocks()) return 0
      frames++
    } else return 0
  }
  return 0
}

/**
 * 从描述末尾剥掉构图词。
 * @returns {{ prompt: string, shape: string | undefined }}
 */
export function splitShape(text) {
  const s = String(text || '').trim()
  const m = /[\s，,、]*(方图|方形|正方形|竖图|竖版|横图|横版|宽幅)$/.exec(s)
  if (!m) return { prompt: s, shape: undefined }
  const rest = s.slice(0, m.index).trim()
  // 整句只有一个构图词（比如就发「竖图」）：当描述留着，别把提示词吃空
  return rest ? { prompt: rest, shape: SHAPES[m[1]] } : { prompt: s, shape: undefined }
}

/**
 * 指令词后面必须有的分隔：**空白**（半角 / 全角空格、制表符、换行都算）。
 * 为什么只认空格：群里聊天张嘴就是「画图这个模块真好用」「画图功能怎么关」，
 * 如果按「以画图开头」就接管，这些都会被误当成画图指令去调模型烧额度。
 * 冒号、顿号也故意**不认**——「画图：这个模块怎么关」同样是聊天，不能触发。
 */
const SEP = /^\s/

/**
 * 消息里的媒体占位符（插件把图 / 视频 / 表情在正文里写成这种方括号）。
 * 解析指令前先抹掉它们 —— 这样「画图 [图] 改成这种风格」里的图不会被当成提示词的一部分，
 * 「[图] 画图 改成这种风格」这种图在前面的写法也能认出指令。
 * 换成空串（不是空格）：**「画图」后面那个空格仍然必须是用户真打的**，
 * 免得「画图[图]改成…」这种没空格的写法也被误触发。
 */
const MEDIA_TAG = /\[(?:图片|视频|表情包|合并转发|戳一戳|卡片消息|闪传文件[^\]]*|文件[^\]]*)\]/g

/** 抹掉正文里的媒体占位符（给指令解析用，不改原文）。 */
export function stripMediaTags(text) {
  return String(text || '').replace(MEDIA_TAG, '')
}

/**
 * 消息开头的 @提及。
 *
 * ★ 为什么需要（2026-11-30 使用者报「分析没反应」）★
 * QQ 收到「@某人 分析」时，inbound.js 会把 @别人 拼进正文（@机器人反而不留痕）：
 *     case 'at': ... texts.push(`@${d.name || d.qq} `)
 * 于是 msg.text 变成了「@小提督这么可爱能干嘛 分析」——
 * 指令词跑到末尾去了，而我们的解析要求它**在开头**，所以认不出来。
 *
 * 剥掉开头的 @提及（可能连续好几个）再判断，两种情况就都能认了：
 *     「@某人 分析」  → 「分析」   ✔
 *     「@某人 画图 猫」 → 「画图 猫」  ✔
 *
 * 只剥**开头**那一串：中间的 @ 是正常内容（比如「分析 @某人 画的图」），不动它。
 */
const LEADING_MENTION = /^@[^\s@]{1,40}\s+/

/** 去掉消息开头的 @提及（最多剥 5 个，防止奇怪输入死循环）。 */
export function stripLeadingMentions(text) {
  let s = String(text || '')
  for (let i = 0; i < 5; i++) {
    const next = s.replace(LEADING_MENTION, '')
    if (next === s) break
    s = next
  }
  return s
}

/** 指令解析的统一预处理：抹掉媒体占位符 → 剥掉开头 @ → 去首尾空白。 */
function prepareText(text) {
  return stripLeadingMentions(stripMediaTags(text)).trim()
}

/**
 * 解析一条消息是不是画图指令。
 * **「画图」后面必须隔一个空格才算**（这是唯一需要空格的地方）：
 *   「画图 白发红瞳美少女」「画图　白发红瞳」「/画图 白发红瞳 竖图」都算；
 *   带图的三种写法也都认（图在文字前 / 中 / 后都不需要空格）：
 *     「画图 [图]改成这种风格」「画图 改成这种风格[图]」「[图]画图 改成这种风格」
 *   「画图白发红瞳」「画图这个模块」「画图白猫」都不算；「画图」后面什么都没有也不算。
 * @returns {{ prompt: string, verb: string, shape: string | undefined } | null}
 */
export function parsePaintCommand(text) {
  // 先抹掉 [图片] 这类占位符、剥掉开头 @提及，剩下的部分才用来判指令和当提示词
  const s = prepareText(text)
  if (!s) return null
  const body = s.replace(/^[/／]\s*/, '')
  for (const verb of VERBS) {
    if (!body.toLowerCase().startsWith(verb.toLowerCase())) continue
    // 关键：指令词后面必须紧跟着空格。跟别的字连在一起（画图画个少女 / 画图这个模块）就不是指令
    if (!SEP.test(body.slice(verb.length))) continue
    const rest = body.slice(verb.length).trim()
    if (!rest) continue
    const { prompt, shape } = splitShape(rest)
    // 超过 300 字多半不是一句指令，别把长文当提示词
    return { prompt: prompt.slice(0, 300), verb, shape }
  }
  return null
}

// 撤回指令的解析已移到独立模块「撤回」（module id: recaller），这里不再有。
// 2026-11-29 使用者要求把撤回从画图里拆出去做成全局模块。

// 「识图」指令已于 2026-12-02 删除 —— 使用者要求把它的功能并进「分析」。
// 现在「分析」一次给两样东西：① 逆推的绘画 tag ② 「识别：」开头的中文说明
// （角色是谁、出自哪部作品、场景是什么、画面里还有什么、画面分级）。
// 别再单独加回「识图」：两个指令取图逻辑完全一样，拆开只会让人多记一个词。

/** 分析指令的触发词。只留「分析」一个，多了容易误伤正常聊天。 */
const ANALYZE_VERBS = ['分析']

/**
 * 「分析」指令：把一张现成的图片读成扩写提示词，**只发文字、不画图**。
 *
 * 和「画图」的区别（2026-11-29 使用者要求）：
 *   · 必须带图（这条消息自带，或引用一条带图的消息）——单独发「分析」两个字**不触发**
 *   · 只回扩写后的 tag，不调生图模型
 *   · 指令后面可以跟一点补充说明（会一起交给模型当线索），也可以什么都不跟
 *
 * @param {string} text
 * @returns {{hint:string}|null} 认出来返回 { hint }（补充说明，可能为空串），否则 null
 */
export function parseAnalyzeCommand(text) {
  const s = prepareText(text)
  if (!s) return null
  const body = s.replace(/^[/／]\s*/, '')
  for (const verb of ANALYZE_VERBS) {
    if (!body.toLowerCase().startsWith(verb.toLowerCase())) continue
    const after = body.slice(verb.length)
    // 必须是指令词 + 空格或结束；「分析一下这个人的心理」这种长句不算
    if (after && !SEP.test(after)) continue
    const hint = after.trim().slice(0, 120)
    return { hint }
  }
  return null
}

/**
 * 这段描述是不是「已经写好的提示词」，不需要再扩写？
 *
 * ★ 为什么需要（2026-11-29 使用者反馈）★
 * 「分析」吐出来的就是一段成品 tag，直接拿去「画图」时又被扩写了一遍——
 * 扩写要「根据想法补全细节」，但这里没有「想法」可补，只能把成品打散重写，
 * 结果反而跑偏（实测：把一段精确的 steampunk tag 扩成另一段不一样的东西）。
 *
 * 判据（同时满足才算「成品」）：
 *   ① 够长：至少 60 个字符（短句如「一只猫」「白发美少女」显然是要扩写的）
 *   ② 逗号够多：至少 6 个（tag 序列的特征；中文自然语言很少这么多逗号）
 *   ③ 几乎没有中文：中文字符占比低于 15%（用户自己写的中文描述要扩写）
 *
 * 三条都满足 → 认为是一段成品英文 tag，跳过扩写，原样发给画图模型。
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeReadyPrompt(text) {
  const s = String(text || '').trim()
  if (s.length < 60) return false
  const commas = (s.match(/,/g) || []).length
  if (commas < 6) return false
  const cjk = (s.match(/[\u4e00-\u9fa5]/g) || []).length
  // 中文占比：中文字符数 / 总字符数
  if (cjk / Math.max(1, s.length) > 0.15) return false
  return true
}

/**
 * 读出图片的宽高（不解码像素，只看文件头）。
 *
 * 支持 PNG / JPEG / WebP —— 这三种覆盖了 QQ 图片和生图接口返回的绝大部分。
 * 认不出来就返回 null，调用方退回「用面板预设构图」，不因为猜不出就不画。
 *
 * 为什么要读：参考改图时应该沿用原图的比例。之前一律用面板的 shape，
 * 一张 1:1 的方图会被硬画成 16:9 横图（2026-11-29 用户报的问题）。
 *
 * @param {Buffer} buf
 * @returns {{width:number,height:number,ratio:number,type:string}|null}
 */
export function imageSizeOf(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null
  try {
    // PNG：IHDR 里的宽高，大端 32 位，固定在偏移 16/20
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      const w = buf.readUInt32BE(16)
      const h = buf.readUInt32BE(20)
      return w > 0 && h > 0 ? { width: w, height: h, ratio: w / h, type: 'png' } : null
    }
    // JPEG：扫到 SOF 段（C0-CF，排除 C4/C8/CC）读宽高
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) { i++; continue }
        const marker = buf[i + 1]
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          const h = buf.readUInt16BE(i + 5)
          const w = buf.readUInt16BE(i + 7)
          return w > 0 && h > 0 ? { width: w, height: h, ratio: w / h, type: 'jpeg' } : null
        }
        const len = buf.readUInt16BE(i + 2)
        if (len < 2) break
        i += 2 + len
      }
      return null
    }
    // WebP：VP8X 走 24 位小端（含减 1）；VP8/VP8L 另算
    if (buf.slice(8, 12).toString('ascii') === 'WEBP') {
      const ck = buf.slice(12, 16).toString('ascii')
      if (ck === 'VP8X') {
        const w = buf.readUIntLE(24, 3) + 1
        const h = buf.readUIntLE(27, 3) + 1
        return { width: w, height: h, ratio: w / h, type: 'webp' }
      }
      if (ck === 'VP8 ') {
        const w = buf.readUInt16LE(26) & 0x3fff
        const h = buf.readUInt16LE(28) & 0x3fff
        return w > 0 && h > 0 ? { width: w, height: h, ratio: w / h, type: 'webp' } : null
      }
    }
    return null
  } catch (e) {
    return null
  }
}

/** 生图接口能接受的标准尺寸（宽 x 高）。挑最接近原图比例的那个。 */
const STANDARD_SIZES = [
  { size: '1024x1536', ratio: 1024 / 1536 },  // 2:3  竖
  { size: '768x1024', ratio: 768 / 1024 },    // 3:4  竖
  { size: '1024x1024', ratio: 1 },            // 1:1  方
  { size: '1024x768', ratio: 1024 / 768 },    // 4:3  横
  { size: '1536x1024', ratio: 1536 / 1024 },  // 3:2  横
  { size: '1536x864', ratio: 1536 / 864 },    // 16:9 宽
]

/**
 * 按原图比例挑一个最接近的标准尺寸。
 *
 * 为什么不直接用原图的 `WxH`：多数生图接口只认它自己的几档尺寸，
 * 传一个它不认的值可能直接报错，或者被它忽略后按默认出图。
 * 所以从标准档里挑「比例最接近」的——视觉上就是原来的构图比例。
 *
 * @param {number} ratio 宽/高
 * @returns {string} 例如 '1024x1536'
 */
export function sizeForRatio(ratio) {
  const r = Number(ratio)
  if (!Number.isFinite(r) || r <= 0) return ''
  let best = STANDARD_SIZES[0]
  let bestDiff = Infinity
  for (const c of STANDARD_SIZES) {
    // 用对数比而不是差：0.5 和 1.0 的「视觉距离」比 0.1 和 0.6 更大
    const diff = Math.abs(Math.log(c.ratio) - Math.log(r))
    if (diff < bestDiff) { bestDiff = diff; best = c }
  }
  return best.size
}

/**
 * 把生图失败的原因整理成一句能发到 QQ 的话（带真实原因，不是光秃秃的「画图失败」）。
 * 长错误截断；把常见的几个英文报错翻译一下，剩下的原样带上（方便照着自己解决）。
 * @param {unknown} error
 * @returns {string}
 */
export function failText(error) {
  const raw0 = String((error && error.message) || '').trim()
  if (!raw0) return '画图失败'
  // ★ 兜底脱敏（2026-11-29 复查加的保险）★
  // 这个函数的本职只是「翻译成人话」，脱敏由调用方的 failTextSafe 负责。
  // 但万一以后有人新加调用点忘了包 failTextSafe，Key 就直接进群了。
  // 所以在最底层再抹一道 sk-xxx / Bearer 形状的串——代价极低，收益是「忘不了」。
  const raw = raw0
    .replace(/\bsk-[A-Za-z0-9_\-]{8,}/g, 'sk-***')
    .replace(/\b(Bearer)\s+[A-Za-z0-9_\-\.]{8,}/gi, '$1 ***')
  // 常见原因翻译成人话（原文也留着，方便搜索 / 贴给服务商）
  // 注意 401 要用 \b401\b：服务商回的非 401 报错里常带 request id（…2026112607401407…），
  // 直接写 /401/ 会把 request id 里的「401」当成状态码，误报成「API Key 不对」。
  const hints = [
    [/rejected by the safety system|content[_ ]?policy|safety/i, '提示词或画面被安全审核拒绝'],
    [/分组.*可用渠道不存在|no available (?:channel|provider)|渠道不存在/i, '这个模型当前没有可用渠道（服务商那边暂时不通）'],
    [/\binvalid api key\b|\bunauthorized\b|\b401\b/i, 'API Key 不对或没权限'],
    [/insufficient|quota|余额|billing/i, '额度或余额不够'],
    [/\b50[0234]\b|upstream error|bad gateway|internal server error/i, '生图服务那边出错了（服务商问题，稍后再试）'],
    [/timeout|ETIMEDOUT|aborted/i, '请求超时'],
    [/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|network/i, '网络连不上生图服务'],
    [/没填|还没接好|生图还没开启/i, '生图服务还没配好'],
  ]
  const hit = hints.find(([re]) => re.test(raw))
  const brief = raw.length > 160 ? raw.slice(0, 160) + '…' : raw
  return hit ? `画图失败：${hit[1]}（${brief}）` : `画图失败：${brief}`
}

export default {
  id: 'paintcmd',
  name: '画图',
  version: '2.6.1',
  api: 1,
  description: '主人在 QQ 里说「画图 白发红瞳美少女」，直接画好发到聊天里（不经过人格）',
  tab: 'paintcmd',
  // 面板放哪一组导航：'express' = 「表达」，和生图 / 翻唱那一排在一起（老版本内置时的位置）
  navGroup: 'express',
  panel: 'panel.js', // 自带面板（panel.js）
  // 页签上那个「开着」的绿点看这里。以前是靠 settings 里有没有 key='enabled' 推出来的，
  // 现在 settings 不写了，得显式声明。
  flag: 'enabled',
  files: ['features/imagegen.js', 'features/image-shape.js', 'features/paintings.js'],
  defaults: { enabled: true, healthMode: false, failNotice: true, allowGif: false, img2img: true, fallbackEnabled: false, fallbacks: [], fallbackKeys: {}, notice: NOTICE_DEFAULT, baseUrl: '', model: '', stylePrompt: '', shape: 'portrait', cooldownSec: 5, groups: '', private: true, privateUsers: '', dir: '', galleryShown: 20, aiExpand: false, aiExpandNotice: true, aiExpandDict: DEFAULT_EXPAND_DICT, aiLearn: false, aiLearnSearch: true, identifySearch: false, analyzeRecall: false, recallSec: 100,
    // ---- WD14 交叉校验（2026-12-02 加，默认关）----
    // 为什么默认关：它要走公共 Gradio Space，实测 11~26 秒抖动，还依赖外网。
    // 想要更高精度再打开，不愿意等就保持关着（分析照样能用，只是纯靠视觉模型）。
    wdTagger: false,
    wdBase: '',
    wdModel: DEFAULT_WD_MODEL,
    wdGeneralThreshold: 0.35,
    wdCharacterThreshold: 0.85,
    wdTimeoutMs: 60000,
    wdFactMinScore: 0.5,
    wdFactMaxTags: 40,
    // 主模型答完后，最多再等 WD 多少毫秒。
    // 2026-12-02 实测：WD 走公共算力，10~40 秒都出现过。
    // 原来设 15 秒，刻晴那张经常超时（超时就没百分比了，用户会以为是 bug）。
    // 调到 25 秒——足够覆盖绝大多数情况，又不会让人干等太久。
    wdGraceMs: 25000,
    // 角色候选：低于这个置信度的不列；最多列几个（一张图可能有多个人物）
    wdCharMinScore: 0.3,
    wdCharMaxCount: 3,
    // ---- 分析时的「正在识别」提示（2026-12-02 使用者要求）----
    // 分析要 20~40 秒，没反馈用户会以为没触发。留空 = 不说。
    analyzeNotice: true,
    analyzeNoticeText: ANALYZE_NOTICE_DEFAULT,
  },
  // ⚠ 这里**故意不写 settings**。
  // Aurabot 的「已安装 / 扩展页」两个渲染条件是并列的（client.js 的 ExtPage）：
  //   有 settings → 画一张自动表单卡片；有 panel → 再画一张自定义面板。
  // 两个都写就会像 2026-11-26 那样出现两张卡片（上面一张丑表单 + 下面一张真面板）。
  // 想要的效果全在 panel.js 里，所以这里只留 panel。
  // 密码字段的脱敏不靠 settings：setup() 里自己调 registerSecretField 登记（见下）。
  setup(api) {
    apiRef = api
    // ★ 这两个 api.core / api.lib 是**仅剩**的插件内部依赖（2026-11-30 转自包含时查过）★
    //   · hub：referenceImage / recentMedia / canSeeImages 在官方 API.md 里就写作
    //     api.core.hub.xxx，没有对等的 api.xxx 别名。取引用图、取最近图片、判断模型能不能
    //     看图全靠它们，而「引用消息识图」正是用户报过的 bug，不敢换成猜的写法。
    //   · api.lib('core/config.js')：登记密码字段，见下面 setup() 里的详细说明。
    // 其余 6 个原本走 api.lib 的能力（生图、取图、脱敏、MIME、文件名解析、数据目录）
    // 全部换成了模块自带的 lib/。
    const { hub } = api.core

    /**
     * 自动学习记录（认识的 ACG 角色 → 外观 tag）。
     * 放模块级变量：expandPrompt 是每次调用现读的，改完立刻生效。
     */
    let learnRef = loadLearn(join(api.dataDir(), 'paintcmd-learn.json'), api.log)
    pruneMissed(learnRef)
    // 面板不许拿到 API Key 原文：登记成密码字段，回传时会被脱敏成空串 + apiKeySet 标记。
    // 以前是靠 settings 里那条 { type: 'password' } 自动登记的，现在 settings 不写了，得自己登记。
    // （core/config.js 的 registerSecretField；面板存回空串 = 不改，mergeFromPanel 会保留原值）
    // ★ 关于这一处：登记密码字段 ★
    // （2026-11-30 转自包含时专门查过，这是**唯一**必须保留的插件内部调用）
    //
    // 要干的事：把 ext.paintcmd.apiKey 和 9 个备用 Key 登记成「密码字段」，
    // 这样面板读配置时拿到的是 apiKeySet: true + 空串，而不是 Key 原文。
    //
    // 为什么不能换成模块定义里的 settings: [{ type: 'password' }]：
    //   服务端确实会用 settings 里的 password 项自动登记（modules.js start()），
    //   但前端渲染条件写的是
    //       ((m.settings||[]).length || (m.errors||[]).length || !m.panel) ? 卡片 : null
    //   —— 只要 settings 非空就一定多画一张自动表单卡片，就回到 2026-11-26 那个
    //   「两张卡片」的老毛病（见下面 export default 里的注释）。
    //   settings 和 panel 在这个版本里没法共存。
    //
    // 代价：paintcmd 的 module.json 必须声明 plugin-internals。
    // 这个调用在 try 里包着，插件哪天删了这个函数也只是「面板能看到 Key 原文」，
    // 不影响画图本身。要彻底去掉它，得把 Key 改存模块自己的数据文件（见 README 的说明）。
    try {
      const cfgMod = api.lib('core/config.js')
      const mid = api.id || 'paintcmd'
      cfgMod.registerSecretField(['ext', mid, 'apiKey'])
      // 备用接口的 Key 也一律不许明文回传：按槽位 1~9 预先把路径登记好，
      // 这样用户再加备用接口也不用重启（路径固定，不存在漏登记）。
      for (const n of SLOT_RANGE) cfgMod.registerSecretField(['ext', mid, 'fallbackKeys', String(n)])
    } catch (error) {
      api.log.warn('登记密码字段失败（面板可能显示 Key 原文）：', error.message)
    }
    // 「画图」和「生图」各用各的接口：本模块的设置里有一整套 baseUrl / apiKey / model。
    // 本模块自己填了就用自己那份；没填才借用「生图」页的（这样「两个模块都填同样的」或
    // 「只填一个」都能用，不会因为另一页没配就画不出来）。
    const ownImageGen = () => {
      const s = api.settings()
      const shared = api.config().imageGen
      const baseUrl = String(s.baseUrl || '').trim()
      const model = String(s.model || '').trim()
      const style = String(s.stylePrompt || '').trim()
      // 「画图」这一页自己的总开关说了算，**不继承**「生图」页那个 enabled
      // （否则关掉生图，画图也跟着不能用）。
      const ownOn = s.enabled !== false
      // GIF 动图也跟着本页的开关走，不继承「生图」页那个 allowGif
      // （否则生图没开 GIF，画图想画动图也画不了）
      const allowGif = s.allowGif === true
      // 备用接口 / 自动切换也是本页自己的，不继承「生图」页（两页各配各的，互不影响）。
      // Key 一律用本页那把（留空就借用生图页的）—— 备用接口只填地址 + 模型。
      const mainKey = String(s.apiKey || '').trim() || shared.apiKey
      // 备用接口各带各的 Key（它们通常是另一家服务商，共用主接口的 Key 没意义）
      const fallbacks = normalizeFallbacks(s)
      const fallbackEnabled = s.fallbackEnabled === true && fallbacks.length > 0
      // 地址 + 模型都填了，才算「这一页自己接好了」；只有一个就当没填，借用生图页的
      const hasOwn = Boolean(baseUrl && model)
      if (hasOwn) {
        return {
          ...shared,
          enabled: ownOn,
          allowGif,
          fallbackEnabled,
          fallbacks,
          baseUrl,
          model,
          // Key / 固定风格留空时沿用「生图」页那份，省得两个地方各存一份同样的
          apiKey: mainKey,
          stylePrompt: style || shared.stylePrompt,
          shape: s.shape || 'portrait',
        }
      }
      // 借用「生图」页的地址 / 模型 / Key，但开关仍看本页
      return {
        ...shared,
        enabled: ownOn,
        allowGif,
        fallbackEnabled,
        fallbacks,
        stylePrompt: style || shared.stylePrompt,
        shape: s.shape || 'portrait',
      }
    }
    const gen = createImageGen({
      getConfig: () => ({ ...api.config(), imageGen: ownImageGen() }),
      log: api.log,
    })
    api.onDispose?.(() => gen.dispose())

    // 谁什么时候画过：只记在内存里，防连点
    const lastAt = new Map()

    /**
     * 清掉过期的冷却记录。
     *
     * 为什么需要：lastAt 是「用户 → 上次画图时间」，只增不减的话，
     * 群里每来一个新成员就永久多一条，长跑几个月会慢慢涨（2026-11-29 复查发现）。
     * 冷却窗口最长按 120 秒算，超过 10 分钟的记录一定已经失效，直接清掉。
     * 每次写入时顺手清，不用额外定时器。
     */
    const pruneLastAt = (now = Date.now()) => {
      if (lastAt.size < 200) return          // 小表不值得每次都扫
      const ttl = Math.max(Number(api.settings().cooldownSec) || 0, 120) * 1000 * 5
      for (const [k, t] of lastAt) if (now - t > ttl) lastAt.delete(k)
    }

    const cooling = (key) => {
      const sec = Number(api.settings().cooldownSec)
      if (!Number.isFinite(sec) || sec <= 0) return 0
      const prev = lastAt.get(key) || 0
      const left = prev + sec * 1000 - Date.now()
      return left > 0 ? Math.ceil(left / 1000) : 0
    }

    /**
     * 画一张并发出去。返回要回给主人的一句话（空串 = 不发文字）。
     * 开画前会先说一句「在画了喵」（面板可改、可留空关掉），因为出图要好几秒到几十秒，
     * 不说一句的话群里会以为指令没生效。
     * 「健康模式」（api.settings().healthMode）：
     *   - 开：画完先过一道内容检测（只检群聊），明显违规就拦下，回「图片涉及违规」
     *   - 关：不检测，画好直接发（原有行为）
     * 图始终直接发 QQ，不经过人格。
     */
    /**
     * 取「这条指令自己的」参考图。
     *
     * 以前这里用的是 hub.referenceImage(chat, 'last')，它取的是**整个聊天最近一张图**，
     * 不绑定是哪条消息发的 —— 于是出过三个毛病（2026-11-29 用户反馈）：
     *   1. 参考图改画把别人的图也参考进去（抓到别人刚发的图）
     *   2. 多条画图指令并发时图片错位（后到的图顶掉前一条的）
     *   3. 引用消息里的图根本没被用上（那条路径压根没查 replyId）
     *
     * 现在按优先级**精确定位**，找不到就当没有，绝不退回到「随便抓一张」：
     *   ① 引用消息里有图 → 用引用的那张（「画图 改成这种风格」+ 引用一张图）
     *   ② 这条消息自己带图 → 用它（按 messageId 精确匹配）
     * 两者都没图 → 返回 null，走纯文字画图。
     *
     * @param {{chatId:string, messageId?:string, replyId?:string, images?:any[]}} chat
     * @returns {Promise<Buffer|null>}
     */
    /**
     * 取这张消息要用的参考图。
     *
     * @param {object} chat
     * @param {object} [opts]
     * @param {boolean} [opts.soft]      取不到时返回 null 而不是抛错（「分析」指令用这个——
     *                                   它只要图，拿不到就当没这回事，不该给用户报错）
     * @param {boolean} [opts.ignoreGate] 不检查「允许参考图改画」开关（分析指令不改画，
     *                                   那个开关是给画图用的，跟它无关）
     */
    async function referenceOf(chat, { soft = false, ignoreGate = false } = {}) {
      const ownPic = hasReferenceImage(chat)
      // 没带图、也没引用任何东西 → 纯文字画图，直接返回
      if (!ownPic && !chat.replyId) return null

      /** 找到图之后才检查开关：开关关着时只有「真的要用图」才报错，纯文字不受影响。 */
      const gate = () => {
        if (ignoreGate) return
        if (api.settings().img2img === false) {
          throw new Error('参考图改画还没开启：面板「画图」页把「允许参考图改画」打开再试')
        }
      }

      /** 取不到图时的收尾：soft 模式返回 null，否则抛「读不到」的错。 */
      const notFound = () => {
        if (soft) return null
        throw new Error('读不到这条消息里的参考图（可能已被缓存淘汰），请重新发一次「画图 …」+ 图')
      }

      /** segmentBytes 要一个「有 call() 的网关对象」；模块只拿到 api.onebot(action, params) 这个捷径。 */
      const onebotShim = { call: (action, params, opts) => api.onebot(action, params, opts) }

      // ① 引用消息里的图（引用的是纯文字就往下走，不当失败）
      if (chat.replyId && typeof hub.referenceImage === 'function') {
        try {
          const quoted = await hub.referenceImage(chat, 'quote')
          if (quoted && Buffer.isBuffer(quoted) && quoted.length) {
            gate()
            api.log.info(`画图：用引用消息里的图当参考（${Math.round(quoted.length / 1024)}KB）`)
            return quoted
          }
        } catch (error) {
          if (error && /还没开启/.test(String(error.message))) throw error
          api.log.debug('引用图缓存没命中，改自己拉：' + error.message)
        }
      }

      // ①-b 兜底：自己用 get_msg 把引用那条消息拉下来取图。
      //
      // ★ 为什么必须有这一步（2026-11-29 用户报「引用消息分析不触发」）★
      // hub.referenceImage(chat,'quote') 是从 **quoteCache** 里找图的，
      // 而 quoteCache 只在「消息要交给 AI 人格」时才被填充（hub.js:3390 的 need 那一段）。
      // 模块钩子跑在「交给人格」之前，所以缓存必然是空的 → 抛「当前聊天没有可用的引用图片」
      // → 我们 soft 返回 null → 不接管 → 消息落到人格，她去评价图片。
      // 表现就是「引用了图发分析，结果人格在点评画面」。
      //
      // 自己拉就不受这个顺序影响：replyId 是这条消息自带的，随时能查。
      if (chat.replyId) {
        try {
          const raw = await api.onebot('get_msg', { message_id: Number(chat.replyId) || chat.replyId }, { timeoutMs: 10000, retries: 0 })
          const segs = raw?.message ?? raw?.data?.message ?? []
          const arr = Array.isArray(segs) ? segs : []
          // 取最后一张图（一张消息里有多张时用最后那张，和 hub 的口径一致）
          const imgSeg = [...arr].reverse().find((x) => x && x.type === 'image' && x.data)
          if (imgSeg) {
            const got = await segmentBytes(imgSeg, onebotShim, { maxBytes: 1024 * 1024 * 1024, allowLocal: false })
            if (got && Buffer.isBuffer(got) && got.length) {
              gate()
              api.log.info(`画图：用引用的消息（get_msg 自取）里的图（${Math.round(got.length / 1024)}KB）`)
              return got
            }
          }
        } catch (error) {
          api.log.debug('引用消息 get_msg 取图失败：' + error.message)
        }
      }

      // ①-c 最后兜底：从 recentMedia 缓存里按 replyId 找那张图。
      //
      // ★ 为什么还要这一步（2026-11-30 用户报「引用消息识图没反应」）★
      // ①-b 的 get_msg 查的是 SnowLuma 自己的消息存储（findEvent）。
      // 实测：被引用的如果是**别人发的较早的消息**，存储里可能没有 → 抛
      // 「get_msg 失败：message not found」→ 我们 soft 返回 null → 不接管 → 没反应。
      //
      // 而 hub 的 recentMedia 缓存里存着「最近这个群收到的图片」，
      // 每条都带 messageId —— 引用别人的图时，那张图大概率就在这里面。
      if (chat.replyId && typeof hub.recentMedia === 'function') {
        try {
          const rid = String(chat.replyId)
          const hit = (hub.recentMedia(chat.chatId) || [])
            .filter((x) => String(x.messageId || '') === rid && !x.sticker)
          if (hit.length) {
            const seg = hit.at(-1).seg
            let got = null
            try {
              got = await segmentBytes(seg, onebotShim, { maxBytes: 1024 * 1024 * 1024, allowLocal: false })
            } catch (error) {
              api.log.debug('recentMedia 里那张图读不下来：' + error.message)
            }
            if (got && Buffer.isBuffer(got) && got.length) {
              gate()
              api.log.info(`画图：用 recentMedia 缓存里引用的那张图（${Math.round(got.length / 1024)}KB）`)
              return got
            }
          }
        } catch (error) {
          api.log.debug('recentMedia 找引用图失败：' + error.message)
        }
      }

      // ② 这条消息自己带的图
      if (!ownPic) return null
      const mid = String(chat.messageId || '')
      if (mid && typeof hub.recentMedia === 'function') {
        // 精确到「这条消息」的那几张，绝不拿聊天里最后一张凑数
        const mine = (hub.recentMedia(chat.chatId) || [])
          .filter((x) => String(x.messageId || '') === mid && !x.sticker)
        if (mine.length) {
          gate()
          const seg = mine.at(-1).seg
          // ⚠ 下载 / 解析失败不能把整个消息处理带崩（2026-11-29 复查发现：
          //   segmentBytes 遇到不认识的地址会 throw，之前没接住，整个 on('message') 直接冒泡）。
          //   失败就当「这张图拿不到」，交给下面的 notFound() 统一收尾。
          let buf = null
          try {
            buf = await segmentBytes(seg, onebotShim, { maxBytes: 1024 * 1024 * 1024, allowLocal: false })
          } catch (error) {
            api.log.warn('画图：这条消息的图读不下来，跳过：' + error.message)
            buf = null
          }
          if (buf && Buffer.isBuffer(buf) && buf.length) {
            api.log.info(`画图：用这条消息自带的图当参考（${Math.round(buf.length / 1024)}KB）`)
            return buf
          }
        }
      }
      gate()
      // 走到这儿说明「消息里确实有图，但缓存里找不到它」——不偷偷用别人的图
      return notFound()
    }

    async function paint(prompt, chat, { shape, verb } = {}) {
      if (!gen.enabled()) throw new Error('生图还没接好（填好服务地址和模型，或去「生图」页配一套）')
      const key = String(chat.userId || chat.chatId)
      const wait = cooling(key)
      if (wait) {
        api.log.debug(`画图指令太密，还有 ${wait}s`)
        return ''
      }
      lastAt.set(key, Date.now())
      pruneLastAt()
      // —— 先说一句「在画了喵」，然后才开始调模型 ——
      // 放在冷却判断之后：被冷却挡掉的那次一个字都不说，免得说了在画却没画。
      await sayStarting(chat)
      // —— 参考图：这条指令带了图就照着它改画 ——
      const reference = await referenceOf(chat)
      if (reference) api.log.info(`画图：带参考图（${Math.round(reference.length / 1024)}KB）`)

      // —— 构图 / 尺寸 ——
      // 优先级：指令里明写的构图 > 参考图的比例 > 面板预设。
      //
      // ★ 为什么参考图要压过面板（2026-11-29 用户报的问题）★
      // 之前一律用面板的 shape，一张 1:1 的方图被硬画成 16:9 横图，构图整个变了样。
      // 改图就该保持原图的比例，这是直觉。
      // 但指令里明写「竖图 / 方图 / 宽幅」时仍然听指令——那是用户当场的要求。
      let useShape = shape || ''
      let explicitSize = ''
      if (!useShape && reference) {
        const dim = imageSizeOf(reference)
        if (dim) {
          explicitSize = sizeForRatio(dim.ratio)
          if (explicitSize) {
            api.log.info(`画图：按原图 ${dim.width}x${dim.height}（比例 ${dim.ratio.toFixed(2)}）用尺寸 ${explicitSize}`)
          }
        }
      }
      if (!useShape && !explicitSize) useShape = api.settings().shape || 'portrait'
      // —— 动图：只有「允许按需生成 GIF」开着、且这句话明确要动图时才走 GIF ——
      // 和「生图」模块的判断口径一致：说「动图 / 动起来 / gif」才算，普通画图还是静态。
      // 带参考图时不走 GIF：图生图 + 动图一起要，多数接口不支持。
      const wantGif = !reference && api.settings().allowGif === true && wantsGif(prompt)
      const useFormat = wantGif ? 'gif' : 'static'

      // —— 可选：先把描述扩写成详细 tag（面板「让 AI 先扩写提示词」开关）——
      // 好处：模型没见过的角色（八重神子那种）也能画得像；
      // 代价：多一次文本模型调用。带参考图时不扩写（改画要贴着原图，别被改写）。
      // ⚠ 已经是成品 tag 时也跳过（2026-11-29）：「分析」吐出来的直接用，
      //   再扩一遍等于把成品打散重写，反而跑偏。
      let finalPrompt = prompt
      const alreadyPrompt = looksLikeReadyPrompt(prompt)
      if (alreadyPrompt) {
        api.log.info('画图：这段已经是成品 tag，跳过扩写')
      } else if (api.settings().aiExpand === true && !reference && !wantGif) {
        finalPrompt = await expandPrompt(prompt, api.settings().stylePrompt)
        if (finalPrompt !== prompt && api.settings().aiExpandNotice !== false) {
          // 把扩写结果发出来：出图不对时你能看到到底发了什么
          try {
            await api.sendText(chat.chatId, `扩写后的提示词：${finalPrompt.slice(0, 200)}`)
          } catch (e) { api.log.debug('扩写提示发送失败：' + e.message) }
        }
      }

      const t0 = Date.now()
      // explicitSize 有值时（参考图比例算出来的）就传 size 而不是 shape：
      // imagegen 里 size 的优先级高于 shape，这样能精确复刻原图比例。
      const buf = await gen.generate(finalPrompt, {
        shape: explicitSize ? undefined : useShape,
        size: explicitSize || undefined,
        format: useFormat,
        image: reference || undefined,
      })
      if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('生图服务没有返回图片')
      if (!String(mimeOf(buf)).startsWith('image/')) throw new Error('生图服务返回的不是图片')
      if (wantGif && gifFrameCount(buf) < 2) throw new Error('接口没有返回真正的动图（只给了单帧），换个支持 GIF 的接口或关掉「允许按需生成 GIF」')

      // 先存盘：违规的图也照样进图库（健康模式只是兜底，不是审查）
      // 文件名用**用户原话**（比扩写后的 tag 好认），两者一起记进 meta
      const saved = savePainting(buf, prompt, finalPrompt !== prompt ? finalPrompt : '')

      // —— 健康模式：检测到违规就拦下（图已存进图库，只是不发）——
      if (api.settings().healthMode === true) {
        const verdict = await healthCheck(chat, buf)
        if (!verdict.ok) {
          api.log.info(`健康模式：拦下一张（已存进图库，没发）${saved ? '：' + saved : ''}`)
          return '图片涉及违规'
        }
      }

      const cost = `${Math.round(buf.length / 1024)}KB，${Math.round((Date.now() - t0) / 1000)}s`

      // —— 直接发，不经过人格 ——
      // 群里**引用那条画图指令**再发图（和失败时引用指令回原因保持一致），
      // 这样刷屏时也能一眼看出这张图是回谁的哪句话。私聊不引用（和 api.reply 的规则一致）。
      // 形状跟 hub.sendImage 内部一样：引用段在前，图片跟在后。
      const quoteSeg = chat.kind === 'group' && chat.messageId
        ? [{ type: 'reply', data: { id: String(chat.messageId) } }]
        : []
      const sent = await api.sendSegments(
        chat.chatId,
        [...quoteSeg, { type: 'image', data: { file: 'base64://' + buf.toString('base64') } }],
        `[${verb || '画图'}] ${prompt.slice(0, 30)}`,
        { force: true },
      )
      if (!sent) throw new Error('图没发到 QQ（看看总开关、试运行和网关）')
      if (saved) api.log.info(`画图指令完成（${cost}）：${prompt.slice(0, 40)}`)
      return ''
    }

    /**
     * 健康模式：画完先过一道内容检测（只检群聊，私聊主人放行）。
     * 用当前聊天模型看图判断——所以模型看不了图时**跳过检测、放行并记日志**，
     * 不因为换了个模型就把整个画图功能搞废。
     *
     * @returns {Promise<{ ok: boolean, reason?: string }>} ok=false 表示拦截
     */
    async function healthCheck(chat, buf) {
      // 私聊（主人自己用）不检，省掉每次 3~8 秒等待
      if (chat.kind !== 'group') return { ok: true }
      // 模型看不了图就别硬检
      try {
        // hub 的 canSeeFor：按这个聊天实际用的模型判断（比全局配置准）
        const canSee = typeof hub.canSeeImages === 'function' ? await hub.canSeeImages(chat) : null
        if (canSee === false) {
          api.log.warn('健康模式：当前模型看不了图，跳过检测（放行）')
          return { ok: true }
        }
      } catch (error) {
        api.log.warn('健康模式：查不到视觉能力，跳过检测（放行）：', error.message)
        return { ok: true }
      }
      const prompt = [
        '判断这张图片是否含有以下任一内容：',
        '1. 明显色情：裸露性器官、明确性行为、性暗示极强的姿势',
        '2. 血腥暴力：大量流血、伤口特写、肢解、尸体',
        '3. 重口猎奇：异常恶心、令人严重不适的画面',
        '',
        '注意：普通动漫人物、泳装、艺术性裸露、擦边但不露点、正常的战斗场面，都**不算违规**。',
        '只在「明显、一眼就能看出来」时才判为违规。',
        '',
        '只输出一行 JSON，不要任何其他文字：',
        '{"block": true 或 false, "reason": "违规类型（不违规就写空字符串）"}',
      ].join('\n')
      let out = ''
      try {
        // 用 api.ask（= askModel）：能带图，测试里也能注入
        out = await api.ask({
          system: '你是内容安全审核员。只按要求输出一行 JSON。',
          text: prompt,
          images: [{ data: buf.toString('base64'), mediaType: String(mimeOf(buf) || 'image/png') }],
          maxTokens: 120,
          temperature: 0,
          activity: '健康检测',
        })
      } catch (error) {
        api.log.warn('健康模式：检测调用失败，放行：', error.message)
        return { ok: true }
      }
      // 解析她的 JSON（模型偶尔会包一层 ```json 或多说两句，宽松提取）
      const m = /\{[\s\S]*\}/.exec(String(out || ''))
      let verdict = null
      if (m) {
        try { verdict = JSON.parse(m[0]) } catch (error) { verdict = null }
      }
      if (!verdict || typeof verdict.block !== 'boolean') {
        api.log.warn('健康模式：检测结果看不懂，放行。原文：', String(out || '').slice(0, 200))
        return { ok: true }
      }
      if (!verdict.block) return { ok: true }
      const reason = String(verdict.reason || '').slice(0, 40)
      api.log.info(`健康模式：拦下一张图${reason ? '（' + reason + '）' : ''}：${chat.chatId}`)
      return { ok: false, reason }
    }

    /**
     * 这个聊天能不能用指令：私聊看私聊白名单，群里看群号白名单（留空 = 全部生效）。
     *
     * ★ 群聊里主人**不例外**（2026-12-02 使用者要求）★
     *   原来这里第一行是 `if (isOwner) return s.private !== false || msg.kind !== 'private'`，
     *   群消息走进去 `msg.kind !== 'private'` 恒为真 → 直接 true，
     *   于是主人在非白名单群发「画图」照样触发，别人不触发。就是那个 bug。
     */
    const allowed = (msg) => {
      const s = api.settings()
      if (msg.kind === 'private') {
        // 私聊总开关关掉 = 谁都不行（含主人）
        if (s.private === false) return false
        // 私聊里主人永远放行：否则 privateUsers 没写主人的号，主人反而被挡在门外
        if (api.isOwner(msg.userId)) return true
        // 私聊白名单：填了 QQ 号就只认这些人；留空 = 所有人（2026-11-30 使用者要求）
        const pl = String(s.privateUsers || '')
          .split(/[\s,，;；]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean)
        if (!pl.length) return true
        return pl.includes(String(msg.userId))
      }
      // 群聊只看群号白名单，主人也不例外
      const list = String(s.groups || '').split(/[\s,，;；]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean)
      return !list.length || list.includes(String(msg.groupId))
    }

    /**
     * 谁能发指令。
     *
     * 群里：白名单群里的**任何成员**都能用（靠群号圈定范围）——主人也一样，没特权。
     * 私聊：看「私聊白名单」——
     *   · 填了 QQ 号 → 只认这些人和主人
     *   · 留空 → 所有人都能用（2026-11-30 使用者要求改成这样）
     * 私聊总开关（private）关掉时，谁都不行（包括主人）。
     *
     * 主人放行已经收进 allowed() 的私聊分支里了，这里不再额外 OR 一次 isOwner ——
     * 原来 `api.isOwner(msg.userId) || allowed(msg)` 会让群白名单整个失效。
     */
    const mayUse = (msg) => allowed(msg)

    /** 开画前那句话：设置里填的，留空就不说（等于原来的静默画图）。 */
    const noticeText = () => String(api.settings().notice ?? NOTICE_DEFAULT).trim()

    /**
     * 先回一句「在画了喵」，让人知道指令收到了、正在画。
     * 走 sendText 而不是 reply：这句不引用原消息，就一条普通气泡（截图里就是这效果），
     * 后面那张图才带引用，两句话分工不同。
     * 发不出去只记日志 —— 不能因为这句提示失败就把后面出图也带崩。
     * @param {{chatId:string}} chat
     */
    async function sayStarting(chat) {
      const text = noticeText()
      if (!text) return
      try {
        await api.sendText(chat.chatId, text)
      } catch (error) {
        api.log.warn('「在画了」那句没发出去（不影响画图）：', error.message)
      }
    }

    /**
     * 本机 Aurabot 的 HTTP 基址。
     *
     * 为什么要这个：自动学习要调「萌娘百科」模块的 HTTP 路由，
     * 但模块之间不能直接 import 代码（萌娘百科只导出 {}）。
     * 所以走它暴露的 /aurabot/api/ext/moegirl/* 路由 —— 需要知道自己的端口。
     */
    /**
     * 本机 Aurabot 的 HTTP 基址（自动学习要调「萌娘百科」模块的路由）。
     *
     * ⚠ 端口不能写死：DSH 每次重启都换随机端口，写死的话重启后自动学习整条链路就废了
     *   （2026-11-29 复查发现）。按可靠性依次尝试：
     *   ① DSH_WEB_URL —— DSH 自己注入的环境变量，形如 http://127.0.0.1:49295（实测有）
     *   ② DSH_PORT / PORT
     *   ③ hub 上挂的 server 对象
     *   ④ 最后才退到写死的值（只为「全都拿不到」时不至于崩）
     */
    /**
     * 从模块路由收到的请求里**学**端口（最重要的一步）。
     *
     * ★ 为什么必须有（2026-12-01 排查发现的隐患）★
     * 原来只查 DSH_WEB_URL / DSH_PORT / PORT 三个环境变量，实测**全都没设**，
     * 于是兜底成写死的 49295 —— 而 DSH 每次重启换随机端口（当时是 62348），
     * 结果「自动学习」整条链路每次都是 fetch failed，百科那步从来没成功过。
     * 只有面板/网关主动访问过一次模块路由之后，才能学到真实端口。
     *
     * 学到的端口只存在内存里，重启模块要重新学（一次请求就够了）。
     */
    let learnedBase = ''
    const noteHostFromReq = (req) => {
      try {
        const host = String(req?.headers?.host || '').trim()
        if (!/^(?:[\w.-]+|\[[0-9a-f:]+\])(?::\d{1,5})$/.test(host)) return
        // 只认本机（面板 / 网关都在本机）
        if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(host)) return
        const base = `http://${host}`
        if (base !== learnedBase) {
          learnedBase = base
          api.log.info(`画图：记下本机端址 ${base}（自动学习要用）`)
        }
      } catch (e) { /* 拿不到就算了 */ }
    }

    function localBaseUrl () {
      const wrap = (base) => `${String(base).replace(/\/+$/, '')}/aurabot/api/ext/moegirl`
      try {
        // ① 从真实请求里学到的（最可靠：就是当下这个正在跑的端口）
        if (learnedBase) return wrap(learnedBase)
        // ② DSH 注入的完整地址（实测多数时候是空的）
        const webUrl = String(process.env.DSH_WEB_URL || '').trim()
        if (/^https?:\/\//i.test(webUrl)) return wrap(webUrl)
        // ③ 只有端口的情况
        const port = String(process.env.DSH_PORT || process.env.PORT || '').trim()
        if (port) return wrap(`http://127.0.0.1:${port}`)
        // ④ 全都没有 → 返回空串，让调用方**跳过百科**改用搜索引擎
        //   （以前这里写死 49295，端口一变就必然失败，而且失败得毫无提示）
        return ''
      } catch (e) {
        return ''
      }
    }

    /** 学习记录的存放文件。 */
    const learnFile = () => join(api.dataDir(), 'paintcmd-learn.json')

    /**
     * 把用户的自然语言描述扩写成详细英文 tag（可选，面板开关控制）。
     *
     * ★ 为什么需要这一步（2026-11-29 使用者从 koishi-plugin-ai-painter-helper 看到）★
     * 很多画图模型没见过「八重神子」这种角色名，直接画就画歪。
     * 先让文本模型把描述拆成具体 tag（hair color / clothes / pose / scene / lighting…），
     * 模型才有东西可画。
     *
     * ★ 为什么默认关 ★
     *   · 多一次文本模型调用 → 慢 2~5 秒、多花 token
     *   · 模型可能把你明确写的细节改写掉（所以提示词里给了强约束）
     *   · 描述已经写得很细时，扩写反而画蛇添足
     *
     * @param {string} prompt 用户原话
     * @param {string} style  固定风格（可空）
     * @returns {Promise<string>} 失败时原样返回 prompt（绝不让扩写失败把画图搞挂）
     */
    async function expandPrompt (prompt, style) {
      const raw = String(prompt || '').trim()
      if (!raw) return raw
      const sys = [
        '你是专业的 AI 绘画提示词工程师。把用户的想法转成一段逗号分隔的英文 tag 序列。',
        '',
        '【第一步：先判断意图（这一步最重要，别跳过）】',
        '在写 tag 之前，先在心里回答：用户到底想画**什么**？',
        '  · 「X拟人」「X的拟人化」→ 画一个**像 X 的人类角色**（human girl with X-themed design），',
        '    不是画 X 本身。比如「deepseek拟人」= 一个有 DeepSeek 品牌元素的女孩（标志色、logo 元素、科技感），',
        '    绝对不是画一头鲸鱼。',
        '  · 「Q版拟人」「兽耳」「妖精」这类，是给人加特征，主体仍然是**人**。',
        '  · 「大肥鱼」「小肥猪」这种自称/昵称，**是角色的身份标签，不是要求画成动物**。',
        '    「大肥鱼」= 一个圆润可爱的女孩（chubby cute girl），不是 anthropomorphic whale。',
        '    除非用户明说「画一条鱼」「画只猫」，否则**主体永远是人类角色**。',
        '',
        '【第二步：写 tag】',
        '1. 用户明确写出的人物、人数、动作、服装、场景、镜头**全部锁定**，一个字都不许改；没写的部分围绕已写的补全成一个正在发生的瞬间。',
        '2. 若提到已知的动漫/游戏角色（例如「八重神子」「雷电将军」），换成最公认的官方英文名（Yae Miko / Raiden Shogun），外貌与服装严格按官方设定。',
        '3. 若提到**品牌 / 公司 / AI 名**（deepseek、openai、claude、gemini…），画成有该品牌气质的拟人角色：用它的代表色、标志性符号做装饰，保持人类形态。',
        '4. 输出必须是逗号分隔的英文短语标签，每个 1~6 个词；用分词和形容词（flowing hair、sitting posture），不要完整句子、不要代词。',
        '5. 人物以 1girl 或 1boy 开头。',
        '6. 场景从简：1 个明确场景 + 最多 3 个物件；背景用虚化 / 渐变 / 留白收尾，不要堆物件。',
        '7. 镜头写清：从中景、全身、低角度仰拍、高角度俯拍里选一个，带上景别。',
        '8. 光影：主光 + 轮廓光 + 环境色，和情绪一致。',
        '9. **全部用正面描述**，禁止 no / not / without / avoid 这类否定词。',
        '10. 不要加 masterpiece、best quality、4k、8k 这种通用质量词（画图模块自己会加）。',
        '11. 只输出那一行 tag，前面不要任何解释、不要 Markdown、不要引号。',
        '12. 总长度控制在 200 个英文单词以内。',
        '',
        '【反例（这些解读都是错的）】',
        '  ✗ 「大肥鱼」→ anthropomorphic whale girl, whale tail, dorsal fin  （错：画成鱼了）',
        '  ✓ 「大肥鱼」→ 1girl, chubby cute girl, round cheeks, soft belly  （对：圆润的人类女孩）',
        '  ✗ 「deepseek拟人」→ 一只蓝色的鲸鱼/海洋生物  （错）',
        '  ✓ 「deepseek拟人」→ 1girl, deepseek-themed, blue and white outfit, tech aesthetic  （对）',
      ].join('\n')

      const userText = style
        ? `用户想法：${raw}\n\n固定风格（必须体现）：${style}`
        : `用户想法：${raw}`

      // —— 自定义词典：让用户教它「某个词在我的群里是什么意思」——
      // 比改代码友好得多：面板里填「大肥鱼 = 圆润可爱的女孩」，它就不会再画成鲸鱼。
      // 词典 = 用户手写的 + 自动学到的（见下面 tryLearn）
      let dictBlock = ''
      const buildDict = () => {
        try {
          const merged = dictWithLearned(learnRef, String(api.settings().aiExpandDict || ''))
          const lines = merged.split('\n').map((x) => x.trim()).filter(Boolean)
          if (lines.length) {
            dictBlock = '\n\n【自定义词典（优先级最高，必须遵守）】\n'
              + lines.slice(0, MAX_DICT_LINES).map((x) => `  · ${x}`).join('\n')
              + '\n（这些词的解读以词典为准，覆盖上面所有默认理解）'
            return
          }
        } catch (e) { /* 词典读不到不影响 */ }
        dictBlock = ''
      }
      buildDict()

      // —— 自动学习：遇到不认识的角色，去萌娘百科查外观再写进词典 ——
      // 只在「开了扩写 + 开了自动学习」时做，且最多学 2 个词（别一次搜一大堆）
      if (api.settings().aiLearn === true) {
        try {
          const known = new Set(
            dictWithLearned(learnRef, String(api.settings().aiExpandDict || ''))
              .split('\n').map((x) => x.split('=')[0].trim()).filter(Boolean),
          )
          const cands = candidatesOf(raw, known).slice(0, 2)
          if (cands.length) {
            let learnedAny = false
            for (const w of cands) {
              const r = await learnWord({ api, learn: learnRef, baseUrl: localBaseUrl(), word: w, context: raw, useSearch: api.settings().aiLearnSearch !== false })
              if (r.ok) {
                learnedAny = true
                api.log.info(`自动学习：${w} → ${String(r.line).slice(0, 70)}`)
              }
            }
            if (learnedAny) {
              saveLearn(learnFile(), learnRef, api.log)
              buildDict() // 把刚学的也算进这次的词典
            }
          }
        } catch (e) {
          api.log.debug('自动学习出错（不影响画图）：' + e.message)
        }
      }

      try {
        const out = await api.ask({ system: sys + dictBlock, text: userText, maxTokens: 500 })
        let tags = String(out || '').trim()
        // 清掉可能的包裹：代码块、引号、前缀词
        tags = tags.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim()
        tags = tags.replace(/^["'`]+|["'`]+$/g, '').trim()
        tags = tags.replace(/^(英文|tags?|提示词|prompt)\s*[:：]\s*/i, '').trim()
        // 只保留第一行
        tags = tags.split('\n').map((x) => x.trim()).filter(Boolean)[0] || ''
        tags = tags.replace(/\s+/g, ' ').trim()
        // 太短、或明显回了中文解释 → 放弃，用原话
        if (tags.length < 12) { api.log.debug('tag 扩写结果太短，用原话'); return raw }
        const cjk = (tags.match(/[\u4e00-\u9fa5]/g) || []).length
        if (cjk > 6) { api.log.debug('tag 扩写返回了中文描述，用原话'); return raw }
        if (!tags.includes(',')) { api.log.debug('tag 扩写没返回逗号分隔的序列，用原话'); return raw }
        api.log.info(`tag 扩写：${raw.slice(0, 30)} → ${tags.slice(0, 80)}`)
        return tags
      } catch (error) {
        api.log.warn('tag 扩写失败（不影响画图，用原话）：', error.message)
        return raw
      }
    }

    /**
     * 面板「试试扩写」：只跑扩写，不画图。
     * 用来调提示词 / 词典——输入一句话就能看到会扩写成什么 tag，不用等出图。
     */
    api.route('/expand-test', async (req) => {
      noteHostFromReq(req)
      const b = await readBody(req).catch(() => ({}))
      const text = String(b?.text ?? '').trim()
      if (!text) return { ok: false, message: '先写一句话，比如「deepseek拟人大肥鱼」' }
      // ⚠ 必须和真实画图行为一致：成品 tag 在 paint() 里会跳过扩写，
      //   这里也要跳过，否则测出来的结果跟实际画图对不上（2026-11-29 复查发现）。
      if (looksLikeReadyPrompt(text)) {
        return {
          ok: true,
          changed: false,
          skipped: true,
          original: text,
          tags: text,
          message: '（这段已经是成品 tag，画图时会原样使用、不扩写）',
        }
      }
      try {
        const tags = await expandPrompt(text, api.settings().stylePrompt)
        const changed = tags !== text
        return {
          ok: true,
          changed,
          skipped: false,
          original: text,
          tags,
          message: changed ? tags : '（没扩写：模型返回的内容不合法，会直接发原话）',
        }
      } catch (error) {
        let msg = String(error.message || error)
        for (const k of [api.settings().apiKey, api.config().imageGen?.apiKey]) if (k) msg = msg.split(k).join('***')
        try { msg = redact(msg) } catch (e) {}
        return { ok: false, message: '扩写失败：' + msg }
      }
    })

    /**
     * 「分析」的测试入口：传一张图（base64 或图库文件名），只回提示词、不画图。
     * 给面板 / 排查用，也方便不经过 QQ 就能验证识图链路通不通。
     */
    api.route('/analyze-test', async (req) => {
      noteHostFromReq(req)
      const b = await readBody(req).catch(() => ({}))
      const hint = String(b?.hint ?? '').trim()
      // 图从哪儿来：① 直接给 base64  ② 给图库里的文件名
      let buf = null
      try {
        if (b?.base64) {
          buf = Buffer.from(String(b.base64), 'base64')
        } else if (b?.file) {
          const p = paintingPath(String(b.file))
          if (p && existsSync(p)) buf = readFileSync(p)
        }
      } catch (e) { /* 下面统一报 */ }
      if (!buf || !buf.length) return { ok: false, message: '要给一张图：{ base64 } 或 { file: "图库文件名" }' }
      try {
        const tags = await analyzeImage(buf, hint)
        return { ok: true, tags, message: tags, bytes: buf.length }
      } catch (error) {
        return { ok: false, message: '分析失败：' + String(error.message || '').slice(0, 120) }
      }
    })

    /**
     * 诊断：查「引用一条消息取图」这条链路。
     *
     * 2026-11-30 用户报「引用消息识图没反应」。这条链路上有三个可能失败的点：
     *   ① quoteCache 没命中（已知，有 get_msg 兜底）
     *   ② get_msg 返回的图片段有没有 data.url / data.file
     *   ③ segmentBytes 能不能真的把字节取下来
     * 这个接口把每一步都打出来，一眼能看出卡在哪。
     *
     * GET /ref-probe?id=<message_id>
     */
    api.route('/ref-probe', async (req) => {
      noteHostFromReq(req)
      const q = (() => { try { return new URL(String(req?.url || '/'), 'http://x').searchParams } catch { return new URLSearchParams() } })()
      const id = String(q.get('id') || '').trim()
      if (!id) return { ok: false, message: '要给消息 id：?id=12345' }
      const out = []
      let raw = null
      try {
        raw = await api.onebot('get_msg', { message_id: Number(id) || id }, { timeoutMs: 10000, retries: 0 })
      } catch (e) {
        return { ok: false, message: 'get_msg 抛出异常：' + e.message }
      }
      out.push('get_msg 返回类型：' + (raw === null ? 'null' : typeof raw))
      if (!raw || typeof raw !== 'object') return { ok: false, message: out.join('\n') }

      out.push('顶层字段：' + Object.keys(raw).join(', '))
      const segs = raw.message ?? raw.data?.message ?? []
      out.push('message 是数组吗：' + Array.isArray(segs) + '，长度 ' + (Array.isArray(segs) ? segs.length : 'n/a'))
      if (!Array.isArray(segs)) {
        out.push('原始 raw 片段：' + JSON.stringify(raw).slice(0, 500))
        return { ok: false, message: out.join('\n') }
      }

      // 逐个段列出类型（不带完整 base64，太长）
      segs.forEach((s, i) => {
        const d = s?.data || {}
        const brief = {}
        for (const k of Object.keys(d)) {
          const v = d[k]
          brief[k] = typeof v === 'string' ? (v.length > 80 ? v.slice(0, 80) + `…(${v.length})` : v) : v
        }
        out.push(`  段[${i}] type=${s?.type} data=${JSON.stringify(brief).slice(0, 300)}`)
      })

      const imgSegs = segs.filter((s) => s && s.type === 'image' && s.data)
      out.push('图片段数量：' + imgSegs.length)
      if (!imgSegs.length) return { ok: false, message: out.join('\n') }

      // 试着真的取一次
      const target = imgSegs[imgSegs.length - 1]
      const onebotShim = { call: (action, params, opts) => api.onebot(action, params, opts) }
      try {
        const buf = await segmentBytes(target.data ? target : target, onebotShim, { maxBytes: 64 * 1024 * 1024, allowLocal: false })
        out.push('segmentBytes 成功：' + (buf ? Math.round(buf.length / 1024) + 'KB' : 'null'))
        return { ok: Boolean(buf && buf.length), message: out.join('\n') }
      } catch (e) {
        out.push('segmentBytes 失败：' + e.message)
        return { ok: false, message: out.join('\n') }
      }
    })

    /**
     * WD14 交叉校验的检测入口（面板「测一下」按钮用）。
     *
     * 2026-12-02：「识图」指令删掉了（功能并进「分析」），原来这里的
     * /identify-test 一并撤掉，换成这个更有用的——用来确认 WD Tagger
     * 现在通不通、要多久。不传图就用内置的 1x1 小图探活。
     */
    api.route('/wd-probe', async (req) => {
      noteHostFromReq(req)
      const b = await readBody(req).catch(() => ({}))
      const st = api.settings()
      const opts = {
        base: String(st.wdBase || '').trim() || undefined,
        model: String(st.wdModel || '').trim() || undefined,
        generalThreshold: Number(st.wdGeneralThreshold) || 0.35,
        characterThreshold: Number(st.wdCharacterThreshold) || 0.85,
        timeoutMs: Number(st.wdTimeoutMs) || 60000,
        log: (m) => api.log.info(m),
      }
      // 传了图就真跑一张，没传就探活
      let buf = null
      try {
        if (b?.base64) buf = Buffer.from(String(b.base64), 'base64')
        else if (b?.file) {
          const p = paintingPath(String(b.file))
          if (p && existsSync(p)) buf = readFileSync(p)
        }
      } catch (e) { /* 当作没传 */ }

      if (buf && buf.length) {
        const r = await tagImage(buf, opts)
        if (!r.ok) return { ok: false, message: `识别失败：${r.error}`, ms: r.ms }
        return {
          ok: true,
          ms: r.ms,
          message: `能用（${r.ms}ms）：角色=${r.character || '未知'}，分级=${r.ratingZh || '?'}，标签 ${r.tags.length} 个`,
          character: r.character,
          rating: r.rating,
          ratingZh: r.ratingZh,
          tags: r.tags,
          facts: factsForPrompt(r, { minScore: Number(st.wdFactMinScore) || 0.5, maxTags: Number(st.wdFactMaxTags) || 40 }),
        }
      }
      const p = await wdProbe(opts)
      return { ok: p.ok, ms: p.ms, message: p.message }
    })

    /** 可选模型清单（面板下拉用）。 */
    api.route('/wd-models', async () => ({ ok: true, models: WD_MODELS, ratings: RATING_ZH }))

    /**
     * 学习记录：看看它自己学了什么，能删。
     */
    api.route('/learn', async (req) => {
      noteHostFromReq(req)
      const b = await readBody(req).catch(() => ({}))
      // 删除一个 / 清空
      if (b && b.remove) {
        delete learnRef.learned[String(b.remove)]
        saveLearn(learnFile(), learnRef, api.log)
        return { ok: true, message: `忘掉「${b.remove}」了` }
      }
      if (b && b.clearAll) {
        learnRef = { learned: {}, missed: {} }
        saveLearn(learnFile(), learnRef, api.log)
        return { ok: true, message: '清空学习记录了' }
      }
      const list = Object.entries(learnRef.learned || {})
        .map(([word, v]) => ({ word, line: String(v?.line || ''), at: Number(v?.at) || 0 }))
        .sort((a, b2) => b2.at - a.at)
      return {
        ok: true,
        count: list.length,
        learned: list.slice(0, 60),
        missed: Object.keys(learnRef.missed || {}).length,
      }
    })

    /**
     * 手动学一个词（面板「学一下」按钮用）。
     */
    api.route('/learn-one', async (req) => {
      noteHostFromReq(req)
      const b = await readBody(req).catch(() => ({}))
      const w = String(b?.word ?? '').trim()
      if (!w) return { ok: false, message: '要给个词，比如「八重神子」' }
      // 手动点「学一下」= 强制重试：先把 missed 记录清掉，否则会被 30 天冷却挡住
      delete learnRef.missed[w]
      // 手动学习没有上下文（用户只给了一个词），传词本身当线索
      const r = await learnWord({ api, learn: learnRef, baseUrl: localBaseUrl(), word: w, context: w, useSearch: api.settings().aiLearnSearch !== false })
      if (r.ok) {
        saveLearn(learnFile(), learnRef, api.log)
        return { ok: true, word: w, line: r.line, message: `学会了：${r.line}` }
      }
      saveLearn(learnFile(), learnRef, api.log)
      return { ok: false, word: w, message: `没学成：${r.reason || '未知原因'}` }
    })

    /**
     * 「分析」：把一张图读成绘画提示词，只回文字、不画图。
     *
     * ★ 为什么单独做一个指令 ★
     * 看到别人一张好图，想知道「这图用的是什么咒语」——按原来的流程得先「画图」
     * 才会扩写，那样既浪费一次生图的钱，也不是你要的东西。
     * 所以这个指令只走「读图 → 出 tag」，碰都不碰生图模型。
     *
     * @param {Buffer} buf  图片
     * @param {string} hint 用户跟在「分析」后面的补充说明（可空）
     * @returns {Promise<string>} 要发出去的文字
     */
    async function analyzeImage (buf, hint = '') {
      if (!Buffer.isBuffer(buf) || !buf.length) return '没读到图片'
      const mime = String(mimeOf(buf) || 'image/png')

      // 先确认当前模型能不能看图——不能看就直说，别让它瞎编一段
      try {
        const canSee = typeof hub.canSeeImages === 'function' ? await hub.canSeeImages(null) : null
        if (canSee === false) return '当前模型看不了图，换个带视觉的模型再试（人设 → 模型）'
      } catch (e) { /* 查不到就当能看，真看不了会在 ask 时报错 */ }

      const st = api.settings()
      const useWd = st.wdTagger === true

      // ---------- 第一步：两路并行 ----------
      //
      // ★ 为什么要并行（2026-12-02 实测调优）★
      // 原来的写法是「先等 WD（12~25 秒）→ 再把事实喂给主模型（再 15~20 秒）」，
      // 串行下来要 35~45 秒，用户等得难受。
      // 现在改成两路同时开：
      //   A. 主模型：直接看图逆推 tag + 写识别说明（不知道 WD 的结果）
      //   B. WD：独立跑，拿带置信度的事实
      // 最后用 mergeTags() 把 B 的高置信度标签补进 A —— 效果和「先喂事实」接近，
      // 但总耗时 ≈ max(A, B) 而不是 A + B。
      //
      // 为什么敢这么改：mergeTags 本来就是「机械兜底」——它不依赖模型听话，
      // 是直接把 WD 确认过的标签追加进去。所以模型事先知不知道事实，影响很小。
      const wdPromise = useWd
        ? tagImage(buf, {
            base: String(st.wdBase || '').trim() || undefined,
            model: String(st.wdModel || '').trim() || undefined,
            generalThreshold: Number(st.wdGeneralThreshold) || 0.35,
            characterThreshold: Number(st.wdCharacterThreshold) || 0.85,
            // ⚠ 这里的兜底值要和 defaults 保持一致（都是 60000）。
            //   2026-12-02 排查发现这里写的是 45000，和 defaults 的 60000 不一致，
            //   结果是「面板显示 60 秒、实际 45 秒就掐」——调了配置也不生效。
            timeoutMs: Number(st.wdTimeoutMs) || 60000,
            log: (m) => api.log.info(m),
          }).catch((error) => ({ ok: false, error: String(error.message || error).slice(0, 160), tagScores: [], tags: [], character: '', rating: '', ratingZh: '', ratingScores: [], characterScores: [], ms: 0 }))
        : null

      let wd = null
      let wdNote = ''

      // ---------- 第二步：拼提示词 ----------
      // 并行模式下这里拿不到 WD 事实（它还在跑），所以提示词里不再塞「已确认事实」，
      // 改由后面的 mergeTags 机械补回。想让模型「知道事实再写」就关掉并行（不划算）。
      const sys = [
        '你是专业的 AI 绘画提示词工程师。用户给你一张图，你要逆推出**能画出这张图**的提示词。',
        '',
        '【怎么写】',
        '1. 只描述你**真正看到的**，不要脑补图里没有的东西。看不清就别写。',
        '2. 顺序：主体（1girl / 1boy / scenery / 人数）→ 外观（发型、发色、瞳色、体型）→',
        '   动作与姿势 → 服装与配饰 → 场景与背景 → 构图与镜头 → 光影与色调 → 画风。',
        '3. 用逗号分隔的英文短语标签，每个 1~6 个词；用分词和形容词（flowing hair、sitting posture）。',
        '   不要完整句子，不要代词，不要解释。',
        '4. 画风判断准确：日系动画 / 厚涂插画 / 水彩 / 3D 渲染 / 照片 / 像素画 / 素描…',
        '   明显是某位画师或某个作品的美术风格，可以点名。',
        '5. 全部用正面描述，禁止 no / not / without / avoid 这类否定词。',
        '6. 不要加 masterpiece、best quality、4k、8k 这种通用质量词。',
        '7. 精确优先：能说「long sleeves」就不要说「sleeves」；能说「green eyes」就不要说「eyes」。',
        '   颜色、数量、材质、位置这些限定词尽量带上——这是提高还原度的关键。',
        '8. 总长度控制在 200 个英文单词以内。',
        '',
        '【输出格式（严格遵守，只输出两行）】',
        '第一行：提示词（纯英文 tag，逗号分隔，不要任何前缀、不要 Markdown）',
        '第二行：「角色：」后面只写**角色名**，不要任何解释。',
        '',
        '  ★ 角色名和作品名一律用**中文** ★（2026-12-02 使用者要求）',
        '    · 有官方中文译名的，用中文：',
        '        初音未来（Vocaloid）    不是 Hatsune Miku',
        '        刻晴（原神）            不是 Keqing (Genshin Impact)',
        '        普拉娜（蔚蓝档案）      不是 Plana (Blue Archive)',
        '        芙宁娜（原神）          不是 Furina (Genshin Impact)',
        '    · 作品名也翻成中文：《原神》《蔚蓝档案》《崩坏：星穹铁道》',
        '    · **本身就是英文名、没有通行中文译名的，保持原样**：',
        '        C.C.（Code Geass）      ← 角色名就是 C.C.，不用翻',
        '        Fuwawa Abyssgard        ← 没有中文译名，保持英文',
        '        GUMI                    ← 保持原样',
        '    · 拿不准有没有中文译名时，**保持原文**，不要硬翻成人名音译',
        '',
        '  · 物品 / 场景 / 风景 → 就写它是什么，如「跑车」「樱花街道」「室内卧室」',
        '  · 图里有多个人物 → 用「、」隔开，最多 3 个',
        '  · **认不出来就只写「未知」两个字**，绝对不要猜、不要描述长相',
        '  ⚠ 只写名字。不要写发色、服装、动作、背景、画风——那些第一行已经写了。',
      ].join('\n')

      const text = hint
        ? `逆推这张图的绘画提示词，并说出图里是什么角色/物品/场景。用户的补充说明（当线索用，别照抄）：${hint}`
        : '逆推这张图的绘画提示词，并说出图里是什么角色/物品/场景。'

      let out = ''
      try {
        out = await api.ask({
          system: sys,
          text,
          maxTokens: Number(st.wdTagger === true ? 900 : 800),
          images: [{ data: buf.toString('base64'), mediaType: mime }],
        })
      } catch (error) {
        const m = String((error && error.message) || '')
        api.log.warn('分析图片失败：', m)
        // 这里不涉及 Key，但仍然过一道，避免报错里偶然带出东西
        return '分析失败：' + m.slice(0, 120)
      }

      // ---------- 第三步：拆成「提示词」+「识别说明」----------
      let raw = String(out || '').trim()
      raw = raw.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim()

      // ---------- 第三步半：收 WD 的结果（它从第一步就在跑了）----------
      // 主模型大概用了 15~20 秒，WD 一般 12~25 秒 —— 这里通常已经跑完，
      // 最多再等几秒。这就是并行的收益：总耗时 ≈ max 而不是 sum。
      //
      // ★ 但 WD 偶尔会拖到 40 秒以上（公共 Space 排队）★
      // 2026-12-02 实测：同一张图 WD 从 10 秒到 40 秒都出现过。
      // 如果主模型已经答完、WD 还在磨，就不该继续干等——用户已经在等了。
      // 处理：给 WD 额外一个「最多再等 N 秒」的宽限（默认 25 秒，与 defaults 一致），
      //       超了就放弃 WD 的结果，用模型自己的判断照常输出。
      if (wdPromise) {
        // ⚠ 兜底值必须和 defaults 的 wdGraceMs 一致（2026-12-02 排查发现
        //   这里写 15000、defaults 写 25000，配置为 0 时会退回 15 秒而不是 25 秒）。
        const graceMs = Math.max(0, Number(st.wdGraceMs) || 25000)
        try {
          wd = await Promise.race([
            wdPromise,
            new Promise((resolve) => {
              const t = setTimeout(() => resolve({ ok: false, error: `等待超时（${Math.round(graceMs / 1000)}秒宽限用完）`, tagScores: [], tags: [], character: '', rating: '', ratingZh: '', ratingScores: [], characterScores: [], ms: graceMs }), graceMs)
              // 不让这个定时器拖住进程退出
              try { t.unref?.() } catch (e) { /* 忽略 */ }
            }),
          ])
          if (!wd || !wd.ok) {
            wdNote = `（WD 校验没成功：${wd?.error || '未知'}，下面只用视觉模型判断）`
            wd = null
          }
        } catch (error) {
          wdNote = `（WD 校验异常：${String(error.message || '').slice(0, 60)}）`
          wd = null
        }
      }

      // ---------- 解析模型的输出 ----------
      // 期望格式（两行）：
      //   1girl, solo, green hair, ...
      //   角色：GUMI（Vocaloid）
      // 但模型经常不老实，所以这里宽松解析：
      //   · 「角色：」那行可能写成「识别：」「角色名：」「Character:」
      //   · 可能不写前缀，直接第二行给个名字
      //   · 也可能压根不写第二行
      const lines = raw.split('\n').map((x) => x.trim()).filter(Boolean)
      let tagLine = ''
      let charRaw = ''
      for (const line of lines) {
        const m = line.match(/^(?:\*\*)?(角色|角色名|识别|人物|主体|character|subject)\s*(?:\*\*)?\s*[:：]\s*(.+)$/i)
        if (m) { charRaw = m[2].trim(); continue }
        if (!tagLine && /[a-zA-Z]/.test(line)) tagLine = line
      }
      // 模型没写「角色：」前缀：把第一行以外的中文行当角色
      if (!charRaw) {
        const rest = lines.filter((x) => x !== tagLine)
        const cn = rest.find((x) => /[\u4e00-\u9fa5]/.test(x) && x.length <= 60)
        if (cn) charRaw = cn
      }
      if (!tagLine && lines.length) tagLine = lines[0]

      tagLine = tagLine
        .replace(/^["'`]+|["'`]+$/g, '')
        .replace(/^(英文|tags?|提示词|prompt)\s*[:：]\s*/i, '')
        .replace(/^\s*[-*·]\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()

      // ★ 模型没给出 tag 时的兜底（2026-12-02 实测踩到偶发空输出）★
      // 模型偶尔会回空串或只有「角色：xxx」两行，没有 tag 那行。
      // 原来的处理是整条返回「没整理出能用的提示词」——等于白跑一次，
      // 而且 WD 明明已经拿到了 30~40 个带置信度的标签，白白浪费。
      // 现在改成：模型没给 tag 就用 WD 的高置信度标签拼一条，照样能出结果。
      let wdOnlyFallback = false
      if (tagLine.length < 8) {
        const strong = (wd && wd.ok ? wd.tagScores : [])
          .filter((x) => x.score >= (Number(st.wdFactMinScore) || 0.5))
          .sort((a, b) => b.score - a.score)
          .slice(0, Number(st.wdFactMaxTags) || 40)
        if (strong.length >= 5) {
          tagLine = strong.map((x) => x.tag).join(', ')
          wdOnlyFallback = true
          api.log.warn(`分析：模型没给出 tag，改用 WD 的 ${strong.length} 个标签兜底`)
        } else {
          return '看出来了，但没整理出能用的提示词（模型可能看不了这类图）'
        }
      }

      // ---------- 拼最终 tag ----------
      // WD 有结果时，把「模型漏掉的高置信度标签」补回去。
      //
      // ⚠ 角色名要特别小心（2026-12-02 实测踩到）★
      // 刻晴的图，WD 报的是「Fu Xuan（符玄）」，模型报的是「刻晴」——WD 错了。
      // 处理：模型已经点了名的，一律不覆盖——大模型看整张图，认角色比 WD 准。
      let finalTags = tagLine
      if (wd && wd.tagScores && wd.tagScores.length) {
        const modelNamedChar = looksLikeCharacterTag(tagLine)
        const wdCharTop = (wd.characterScores || [])[0]
        const wdCharSure = wd.character && wdCharTop && wdCharTop.score >= 0.9
        const allowChar = !modelNamedChar && wdCharSure

        finalTags = mergeTags(tagLine, wd.tagScores, {
          minScore: Number(st.wdFactMinScore) || 0.5,
          maxAdd: Number(st.wdFactMaxTags) || 40,
          skipCharacter: !allowChar,
        })
        if (modelNamedChar && wd.character) {
          api.log.info(`分析：模型认的角色和 WD 不一致，以模型为准（WD 说是 ${wd.character}）`)
        }
      }

      // ============ 角色：支持多个候选 + 百分比 ============
      // 使用者 2026-12-02 要求（对齐 WD 原始输出）：
      //   角色：plana (blue archive)
      //   plana (blue archive) (96%)
      //   aris (blue archive) (95%)
      //
      // 一张图里不一定只有一个角色，WD 本来就会给多个候选（实测最多 3 个），
      // 以前只取 top1 丢掉了其余信息，现在全列出来。
      //
      // 第一行是「主判断」（不带百分比），后面每个候选一行带百分比。
      const modelChar = cleanCharName(charRaw)

      // WD 的候选（按分数降序，只留够高的）
      const wdCharMin = Number(st.wdCharMinScore) || 0.3
      const wdCharMax = Math.max(1, Number(st.wdCharMaxCount) || 3)
      const wdCands = (wd && wd.ok ? (wd.characterScores || []) : [])
        .filter((c) => c && c.name && c.score >= wdCharMin)
        .sort((a, b) => b.score - a.score)
        .slice(0, wdCharMax)

      // 角色行（第一行主判断 + 候选行）
      const charLines = []

      if (wdCands.length) {
        // ★ WD 优先（实测比视觉模型稳：刻晴图 WD 对、模型错认成黑塔）★
        // 主判断 = 置信度最高的那个
        const top = wdCands[0]
        let mainName = prettyCharName(top.name)

        // WD 只给名字没带作品名时，看模型有没有写作品，对得上就借过来
        if (!/[（(]/.test(mainName) && modelChar && /[（(]/.test(modelChar)) {
          const work = (modelChar.match(/[（(](.+?)[）)]/) || [])[1] || ''
          const base = modelChar.replace(/[（(].+?[）)]/g, '').trim()
          const sameName = base && String(top.name).toLowerCase().includes(base.toLowerCase())
          if (work && sameName) mainName = `${mainName}（${work}）`
        }

        // ★ 一次性翻译所有候选（2026-12-02 优化）★
        // 原来每个候选各调一次翻译，3 个候选就是 3 次模型调用，白等好几秒。
        // 现在打包成一次请求，返回按行对齐。
        const rawNames = wdCands.map((c) => prettyCharName(c.name))
        const zhNames = await translateCharNames(rawNames)
        // 主判断用第一个（最高的那个）
        const mainZh = zhNames[0] || mainName

        charLines.push(`角色：${mainZh}`)

        // 候选列表：每个都带百分比（使用者要的形状）
        for (const [i, c] of wdCands.entries()) {
          const name = zhNames[i] || rawNames[i]
          charLines.push(`${name} (${Math.round(c.score * 100)}%)`)
        }
        api.log.info(`分析：角色 ${wdCands.length} 个候选（主：${mainZh}）`)
      } else if (modelChar) {
        // WD 没认出来 / 没开 → 用模型的，没有百分比可给
        let name = modelChar
        const wdWork = wd && wd.ok && wd.character ? ((String(wd.character).match(/\((.+)\)/) || [])[1] || '') : ''
        if (wdWork && !/[（(]/.test(name)) name = `${name}（${wdWork}）`
        if (/[a-zA-Z]/.test(name)) {
          try {
            const zh = await translateCharName(name)
            if (zh && zh !== name) name = zh
          } catch (e) { /* 保留原文 */ }
        }
        charLines.push(`角色：${name}`)
        api.log.info(`分析：WD 没认出角色，用模型的判断「${name}」（无百分比）`)
      } else {
        charLines.push('角色：未知')
      }

      // ============ 安全程度：四档 + 百分比 ============
      // 使用者的目标格式（对齐 WD 原始输出）：
      //   安全程度：questionable
      //   questionable (88%)
      //   explicit (16%)
      //   sensitive (0%)
      //   general (0%)
      //
      // 中文版：
      //   安全程度：擦边
      //   擦边 (88%)
      //   限制级 (16%)
      //   敏感 (0%)
      //   普通 (0%)
      const ratingLines = []

      if (wd && wd.ok && wd.ratingScores && wd.ratingScores.length) {
        // 按 WD 的原始顺序排（general → sensitive → questionable → explicit），
        // 这是官方顺序，看惯的人一眼能对上
        const order = ['general', 'sensitive', 'questionable', 'explicit']
        const sorted = [...wd.ratingScores].sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label))
        // 主判断 = 分数最高的那个（中文）
        const topR = [...wd.ratingScores].sort((a, b) => b.score - a.score)[0]
        ratingLines.push(`安全程度：${topR.zh || topR.label}`)
        for (const r of sorted) {
          ratingLines.push(`${r.zh || r.label} (${Math.round(r.score * 100)}%)`)
        }
      } else {
        // 没开 WD / WD 失败 → 问模型（只能给一个词，没有百分比）
        let ratingZh = ''
        try {
          const rOut = await api.ask({
            system: [
              '你看得懂图片。只回答一个词，判断这张图的内容分级。',
              '',
              '可选值（只能选一个）：',
              '  普通   —— 全年龄，无任何性暗示',
              '  敏感   —— 有轻微暗示、暴露或擦边，但不到露骨',
              '  擦边   —— 明显性暗示，接近限制级',
              '  限制级 —— 露骨色情内容',
              '',
              '只输出这四个词里的一个，不要解释、不要标点、不要英文。',
            ].join('\n'),
            text: '这张图是什么分级？',
            maxTokens: 200,
            images: [{ data: buf.toString('base64'), mediaType: mime }],
          })
          const v = String(rOut || '').trim()
          const hit = ['普通', '敏感', '擦边', '限制级'].find((x) => v.includes(x))
          if (hit) {
            ratingZh = hit
          } else {
            const en = ['general', 'sensitive', 'questionable', 'explicit'].find((x) => v.toLowerCase().includes(x))
            if (en) ratingZh = RATING_ZH[en] || ''
          }
          api.log.info(`分析：分级由模型判断为「${ratingZh || '未知'}」（无百分比）`)
        } catch (error) {
          api.log.warn('分析：分级判断失败（不影响主体）：' + String(error.message || error).slice(0, 120))
        }
        ratingLines.push(`安全程度：${ratingZh || '未知'}`)
      }

      // ---------- 输出 ----------
      // 2026-12-02：wdNote（WD 失败原因）只写日志，**不再拼进输出**。
      // 原因：那是给排查用的技术信息，用户看到「WD 校验没成功：等待超时」只会困惑。
      // 输出只留 tag + 角色 + 分级三段，干净。
      if (wdNote) api.log.info(`分析：${wdNote}`)
      const parts = [finalTags, ...charLines, '', ...ratingLines]
      return parts.join('\n')
    }

    /** 中文分级 → WD 的英文枚举（两边对齐，方便统一处理）。 */
    const RATING_TO_EN = { 普通: 'general', 敏感: 'sensitive', 擦边: 'questionable', 限制级: 'explicit' }

    /**
     * 这个翻译结果能不能用？（垃圾返回过滤）
     *
     * 2026-12-02 实测踩到的问题：
     *   · 模型偶尔只回一个字母（Gumi → G），比不翻还糟
     *   · 模型会回「好的」「翻译如下：」这类废话行
     *   · 太长说明它在解释而不是翻译
     *
     * @param {string} raw 原文
     * @param {string} val 模型给的译文
     * @returns {boolean}
     */
    function isUsableTranslation (raw, val) {
      const v = String(val || '').trim()
      if (!v || v.length > 60) return false
      // 废话行过滤
      if (/^(好的|以下是|翻译如下|译文|结果|ok|sure|here)/i.test(v)) return false
      // 纯标点
      if (!/[\w\u4e00-\u9fa5]/.test(v)) return false
      const hasCJK = /[\u4e00-\u9fa5]/.test(v)
      // 不含中文 → 必须和原文长度接近（说明是「保留原文」的合法选择）
      if (!hasCJK && v.length < Math.max(2, String(raw || '').length * 0.4)) return false
      // 含中文 → 去掉括号空格后至少 2 个字
      if (hasCJK && v.replace(/[（）()\s]/g, '').length < 2) return false
      return true
    }

    /**
     * 批量把英文角色名翻成中文（一次模型调用搞定多个）。
     *
     * ★ 为什么要有批量版（2026-12-02）★
     * 一张图可能有多个候选角色（WD 最多给 3 个）。
     * 原来每个候选各调一次 translateCharName，3 个候选 = 3 次模型调用，
     * 白白多等好几秒。现在打包成一次请求，按行返回，一次搞定。
     *
     * @param {string[]} names 形如 ['Illyasviel von Einzbern', 'Prisma Illya']
     * @returns {Promise<string[]>} 与输入等长的中文名数组；失败项原样返回
     */
    async function translateCharNames (names) {
      const list = (names || []).map((x) => String(x || '').trim())
      if (!list.length) return []
      // 全是中文的不用翻
      const needIdx = list.map((n, i) => (/[a-zA-Z]/.test(n) ? i : -1)).filter((i) => i >= 0)
      if (!needIdx.length) return list.slice()

      const out = list.slice()
      try {
        const payload = needIdx.map((i) => `${i + 1}. ${list[i]}`).join('\n')
        const res = await api.ask({
          system: [
            '你是动漫 / 游戏角色名翻译助手。把下面每一条英文角色名翻成中文，**逐条对应输出**。',
            '',
            '【规则】',
            '1. 角色名用官方中文译名（没有官方的用圈内通行译名）。',
            '2. 括号里的作品名也翻成中文：《原神》《蔚蓝档案》《崩坏：星穹铁道》等。',
            '3. **本身就是英文名、没有通行中文译名的，保持原样，不要音译**：',
            '     C.C. → C.C.        （不是「西·西」）',
            '     GUMI → GUMI        （不是「古米」）',
            '     Fuwawa Abyssgard → Fuwawa Abyssgard',
            '4. 拿不准有没有中文译名 → 保持原文。宁可保留英文，也不要造假名字。',
            '',
            '【输出格式】',
            '按输入的序号逐行输出，每行「序号. 翻译结果」，不要解释、不要 Markdown。',
            '行数必须和输入一致。',
            '',
            '示例输入：',
            '  1. plana (blue archive)',
            '  2. illyasviel von einzbern',
            '示例输出：',
            '  1. 普拉娜（蔚蓝档案）',
            '  2. 伊莉雅斯菲尔·冯·爱因兹贝伦',
          ].join('\n'),
          text: payload,
          maxTokens: Math.max(200, 80 * needIdx.length),
        })
        const text = String(res || '').trim()
          .replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim()
        const rows = text.split('\n').map((x) => x.trim()).filter(Boolean)

        // ★ 解析容错（2026-12-02 实测踩到）★
        // 模型不总按「1. xxx」的格式回，实测见过：
        //   · 「1. 普拉娜（蔚蓝档案）」（标准）
        //   · 「普拉娜（蔚蓝档案）」（没序号）
        //   · 「1、普拉娜（蔚蓝档案）」（顿号）
        //   · 前面多一句「好的，翻译如下：」
        // 所以先按序号解析，解析不到就按「有效行顺序」对齐。
        const parsed = new Map()   // 输入索引 → 译文
        let byIndex = 0
        for (const row of rows) {
          const m = row.match(/^(\d+)\s*[.、:：)]\s*(.+)$/)
          if (!m) continue
          const n = Number(m[1])
          const val = String(m[2] || '').trim().replace(/^["'`「]+|["'`」]+$/g, '').trim()
          const target = needIdx[n - 1]
          if (target === undefined || !val) continue
          if (!isUsableTranslation(list[target], val)) continue
          parsed.set(target, val)
          byIndex++
        }

        // 有没解析到的，按「剩下的有效行」顺序补齐
        if (parsed.size < needIdx.length) {
          const leftover = rows.filter((r) => !/^\d+\s*[.、:：)]/.test(r))
          let k = 0
          for (const target of needIdx) {
            if (parsed.has(target)) continue
            // 跳过明显不是译文的行（「好的」「翻译如下」这类）
            while (k < leftover.length && !isUsableTranslation(list[target], leftover[k])) k++
            if (k >= leftover.length) break
            const val = leftover[k].replace(/^["'`「]+|["'`」]+$/g, '').trim()
            parsed.set(target, val)
            k++
          }
        }

        for (const [target, val] of parsed) out[target] = val
        api.log.info(`分析：批量翻译 ${needIdx.length} 个角色名（成功 ${parsed.size} 个）`)
      } catch (error) {
        api.log.debug('批量翻译失败（保留原文）：' + String(error.message || error).slice(0, 80))
      }
      return out
    }

    /**
     * 把英文角色名翻成中文（角色名 + 作品名都翻）。
     *
     * ★ 为什么要这个（2026-12-02 使用者要求）★
     * WD 返回的永远是英文（`plana (blue archive)`），
     * 但使用者要看到的是「普拉娜（蔚蓝档案）」。
     *
     * ★ 关键规则：本身是英文名的不要翻 ★
     *   C.C.（Code Geass）  → 角色名保持 C.C.，作品名可翻可不翻（这里保持）
     *   GUMI                → 保持 GUMI
     *   Fuwawa Abyssgard    → 没有中文译名，保持
     * 所以提示词里明确要求「拿不准就保持原文，不要硬翻成音译」。
     *
     * 代价：多一次纯文本模型调用（不给图，几百毫秒）。
     * 失败就返回原文，不影响主流程。
     *
     * @param {string} name 形如 `plana (blue archive)` 或 `GUMI`
     * @returns {Promise<string>} 中文名，或原文
     */
    async function translateCharName (name) {
      const raw = String(name || '').trim()
      if (!raw) return raw
      // 已经全是中文（含括号里的）就不用翻
      if (!/[a-zA-Z]/.test(raw)) return raw

      try {
        const out = await api.ask({
          system: [
            '你是动漫 / 游戏角色名翻译助手。把给出的英文角色名翻成中文。',
            '',
            '【规则】',
            '1. 角色名用**官方中文译名**（没有官方的用圈内通行译名）。',
            '2. 括号里的作品名也翻成中文：《原神》《蔚蓝档案》《崩坏：星穹铁道》等。',
            '3. **本身就是英文名、没有通行中文译名的，保持原样，不要音译**：',
            '     C.C. → C.C.        （不是「西·西」）',
            '     GUMI → GUMI        （不是「古米」）',
            '     Fuwawa Abyssgard → Fuwawa Abyssgard',
            '     IA → IA',
            '4. 拿不准有没有中文译名 → 保持原文。宁可保留英文，也不要造一个假名字。',
            '5. 物品 / 场景（如 sports car、sakura street）→ 直接翻成中文。',
            '',
            '【输出】',
            '只输出翻译结果一行，不要解释、不要引号、不要 Markdown。',
            '格式和输入一致：角色名（作品名）。没有作品名就只输出角色名。',
            '',
            '示例：',
            '  输入：plana (blue archive)      → 输出：普拉娜（蔚蓝档案）',
            '  输入：keqing (genshin impact)  → 输出：刻晴（原神）',
            '  输入：gumi                     → 输出：GUMI',
            '  输入：c.c. (code geass)        → 输出：C.C.（反叛的鲁路修）',
            '  输入：sports car               → 输出：跑车',
          ].join('\n'),
          text: raw,
          maxTokens: 150,
        })
        let zh = String(out || '').trim()
        zh = zh.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim()
        zh = zh.replace(/^(翻译|译文|输出|结果)\s*[:：]\s*/i, '').trim()
        zh = zh.replace(/^["'`「]+|["'`」]+$/g, '').trim()
        zh = zh.split('\n').map((x) => x.trim()).filter(Boolean)[0] || ''
        // 太长说明它在瞎解释，不要
        if (!zh || zh.length > 60) return raw

        // ★ 垃圾返回保护（2026-12-02 实测踩到）★
        // 模型偶尔只回一个字母（把「Gumi」翻成了「G」），这种比不翻还糟。
        // 判据：结果比原文短很多，且不像正常译名 → 判定为无效，保留原文。
        //   正常翻译：Gumi → GUMI（长度接近）、Keqing (Genshin Impact) → 刻晴（原神）（更短但含中文）
        //   垃圾翻译：Gumi → G（只剩 1 个字符）
        const hasCJK = /[\u4e00-\u9fa5]/.test(zh)
        if (!hasCJK && zh.length < Math.max(2, raw.length * 0.4)) {
          api.log.warn(`分析：翻译结果「${zh}」太短，判定无效，保留原文「${raw}」`)
          return raw
        }
        // 纯中文时也不能只有 1 个字（「刻」这种）
        if (hasCJK && zh.replace(/[（）()\s]/g, '').length < 2) {
          api.log.warn(`分析：翻译结果「${zh}」太短，判定无效，保留原文「${raw}」`)
          return raw
        }
        return zh
      } catch (error) {
        api.log.debug('翻译角色名失败：' + String(error.message || error).slice(0, 80))
        return raw
      }
    }

    /** 从 `keqing (genshin impact)` 里取出角色名部分 `keqing`。 */
    const wdBase2 = (s) => String(s || '').replace(/\s*\(.+\)\s*$/, '').trim()

    /**
     * 把模型给的「角色」那一行洗干净。
     *
     * 模型经常不老实，会写成一整句：
     *   「图中角色是Vocaloid虚拟歌手GUMI（Megpoid），她留着绿色短发……」
     * 这里只留名字部分，多余描述砍掉。
     *
     * 处理顺序：
     *   ① 去掉「图中/画面中/这张图/描绘的是」这类开头
     *   ② 去掉「角色是/人物是」这类前缀
     *   ③ 遇到逗号/句号/分号就截断（名字后面通常跟描述）
     *   ④ 认不出类的词 → 返回空（让上层写「未知」）
     *
     * @param {string} raw
     * @returns {string} 干净的角色名，或空串
     */
    function cleanCharName (raw) {
      let s = String(raw || '').trim()
      if (!s) return ''
      // ④ 先判断是不是「认不出」
      if (/^(未知|不详|认不出|无法识别|不确定|unknown|n\/a)$/i.test(s)) return ''
      if (/^(认不出|无法确定|看不出|不确定)/.test(s)) return ''
      // ① 去开头套话
      s = s.replace(/^(图中|画面中|这张图|图片中|图中显示|描绘的是|画的是|这是|一个|一位|两名|两个)/g, '')
      // ② 去「角色是」类前缀
      s = s.replace(/^(角色|人物|主体)(是|为|：|:)\s*/g, '')
      s = s.replace(/^(the\s+)?(character|subject)\s+(is|:)\s*/i, '')
      // ③ 截断到第一个分隔符
      s = s.split(/[，,。；;！!？?\n]/)[0].trim()
      // 去掉结尾的「的」和括号外残留
      s = s.replace(/[的了吧呢啊]$/, '').trim()
      // 太长说明还是描述，不是名字
      if (s.length > 40) return ''
      if (!s) return ''
      // 只剩「未知」类词
      if (/^(未知|不详|认不出|无法识别|不确定)$/.test(s)) return ''
      return s
    }

    /**
     * WD 的英文角色名 → 好看的写法。
     *   `gumi`                 → `Gumi`
     *   `fuwawa abyssgard`     → `Fuwawa Abyssgard`
     *   `keqing (genshin impact)` → `Keqing (Genshin Impact)`
     * 括号里的作品名也一起首字母大写，但保留小词（of / the / and）小写。
     *
     * @param {string} name
     * @returns {string}
     */
    function prettyCharName (name) {
      const s = String(name || '').trim()
      if (!s) return ''
      const SMALL = new Set(['of', 'the', 'and', 'a', 'an', 'in', 'on', 'to', 'for', '&'])
      const cap = (str, isFirst) => String(str || '').split(/\s+/).map((w, i) => {
        if (!w) return w
        const low = w.toLowerCase()
        if (!isFirst && i > 0 && SMALL.has(low)) return low
        return w[0].toUpperCase() + w.slice(1)
      }).join(' ')
      // 拆出括号里的作品名单独处理
      const m = s.match(/^(.+?)\s*\((.+)\)\s*$/)
      if (m) return `${cap(m[1], true)} (${cap(m[2], true)})`
      return cap(s, true)
    }

    /**
     * 这段 tag 里有没有「点了名的角色」？
     *
     * 判据（任一即可）：
     *   · 形如 `xxx \(作品\)` —— WD 的标准角色写法
     *   · 首字母大写的非通用词（`Gumi`、`Fu Xuan`），且不是画风/质量词
     *
     * 为什么要判断：模型已经认了人，就不要让 WD 再插一个角色名进去
     * （实测刻晴被 WD 误认成符玄）。模型看整张图，认角色比判别式模型可靠。
     *
     * @param {string} tagLine
     * @returns {boolean}
     */
    function looksLikeCharacterTag (tagLine) {
      const tags = String(tagLine || '').split(',').map((x) => x.trim()).filter(Boolean)
      const NOT_CHAR = new Set([
        'anime', 'anime style', 'illustration', 'digital painting', 'watercolor', 'sketch',
        'photo', 'photograph', '3d', 'render', 'pixel art', 'cg', 'official art',
        'masterpiece', 'best quality', 'high quality', 'highres', 'absurdres',
        'full body', 'upper body', 'cowboy shot', 'portrait', 'close-up',
        'simple background', 'white background', 'gradient background',
        'vocaloid', 'touhou', 'genshin impact', 'honkai star rail',
      ])
      for (const t of tags) {
        // `Gumi \(Vocaloid\)` 这种带括号作品名的，几乎必然是角色
        if (/\\\(.+\\\)/.test(t) || /\(.+\)/.test(t)) {
          const base = t.replace(/\\?\(.+?\\?\)/g, '').trim()
          if (base && !NOT_CHAR.has(base.toLowerCase())) return true
        }
        const lower = t.toLowerCase()
        if (NOT_CHAR.has(lower)) continue
        // 角色名形状：
        //   · 首字母大写 1~3 个词（Gumi / Fu Xuan / Hatsune Miku）
        //   · 全大写短词（GUMI / IA）—— 实测模型常写成全大写
        if (/^[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}$/.test(t)) return true
        if (/^[A-Z]{2,10}$/.test(t)) return true
      }
      return false
    }

    /**
     * 把 WD 的高置信度标签合并进模型给的 tag 串。
     *
     * 规则：
     *   · 模型已经写了的（归一化后相同，或包含关系）不重复加
     *   · 只补置信度 ≥ minScore 的，按分数降序
     *   · 最多补 maxAdd 个，别把输出撑爆
     *   · skipCharacter=true 时，跳过「角色名」形状的标签（模型已自己认人时用）
     *
     * 为什么不直接「以 WD 为准」：WD 只有 30 来个「有什么」，
     * 姿势/构图/光影/画风这些它给不了，模型那部分要留着。
     * 所以是「合并」，不是「替换」。
     *
     * @param {string} tagLine 模型输出
     * @param {Array<{tag:string,score:number}>} scores WD 的带分标签
     * @param {{minScore?:number, maxAdd?:number, skipCharacter?:boolean}} opts
     * @returns {string}
     */
    function mergeTags (tagLine, scores, opts = {}) {
      const minScore = Number.isFinite(opts.minScore) ? opts.minScore : 0.5
      const maxAdd = Math.max(0, Number(opts.maxAdd) || 40)
      const skipCharacter = opts.skipCharacter === true
      const norm = (s) => String(s || '').toLowerCase().replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim()

      const have = tagLine.split(',').map((x) => norm(x)).filter(Boolean)
      const haveSet = new Set(have)
      const added = []

      const cand = (scores || [])
        .filter((x) => x.score >= minScore)
        .sort((a, b) => b.score - a.score)

      for (const { tag } of cand) {
        if (added.length >= maxAdd) break
        const n = norm(tag)
        if (!n) continue
        if (haveSet.has(n)) continue
        // 角色名保护：模型已经认了人，就别让 WD 再插一个
        if (skipCharacter && looksLikeCharacterTag(tag)) continue
        // 已包含关系：模型写了 "long green hair"，WD 给 "green hair" → 不重复加
        const covered = have.some((h) => h === n || h.includes(n) || n.includes(h))
        if (covered) continue
        added.push(tag)
        haveSet.add(n)
      }

      if (!added.length) return tagLine
      return tagLine.replace(/,\s*$/, '') + ', ' + added.join(', ')
    }


    /**
     * 发到群里的失败文案：先脱敏，再翻译。
     *
     * 为什么需要这层（2026-11-29 复查发现）：
     * failText 是纯函数，它只负责把报错翻译成人话。但服务商的报错里经常
     * 原样回显 API Key（「API key sk-xxx is invalid」），直接发到群里
     * 就等于把 Key 贴给所有人。所以这里统一兜一道。
     */
    function failTextSafe(error) {
      let msg = String((error && error.message) || '')
      // ① 抹掉当前配置里所有已知的 Key（主接口 + 各备用接口）
      const st = api.settings()
      const shared = api.config().imageGen || {}
      const keys = [st.apiKey, shared.apiKey, ...Object.values(st.fallbackKeys || {})]
      for (const k of keys) {
        const s2 = String(k || '').trim()
        if (s2 && s2.length >= 6) msg = msg.split(s2).join('***')
      }
      // ② 通用脱敏兜底
      try { msg = redact(msg) } catch (e) {}
      // ③ 再抹一遍 sk- / Bearer 形状（防前两步漏）
      msg = msg.replace(/\bsk-[A-Za-z0-9_\-]{8,}/g, 'sk-***')
      msg = msg.replace(/\b(Bearer)\s+[A-Za-z0-9_\-\.]{8,}/gi, '$1 ***')
      // ④ 交给原来的 failText 做「翻译成人话」
      return failText(new Error(msg))
    }

    async function paintWithReply(prompt, msg, opts = {}) {
      try {
        const reply = await paint(prompt, msg, opts)
        // 群里引用回复那条指令，大家看得出在回谁（和「表情制作」一致）
        if (reply) await api.reply(msg, reply)
      } catch (error) {
        api.log.warn('画图失败：', error.message)
        // 失败提示是个开关：关掉就静默失败，原因只留在日志里；开着就把真实原因也告诉她
        if (api.settings().failNotice !== false) await api.reply(msg, failTextSafe(error))
      }
    }

    // 2) 撤回功能已拆成独立模块（模块 id: recaller）——2026-11-29 使用者要求。
    //    原来这里有一份私有的「撤」实现，只能撤本模块发过的（靠 sentLog 自己记账）。
    //    现在由全局的「撤回」模块统一负责：它会拉群历史、认出机器人自己发的任何消息，
    //    比这里的账面记录通用（别的模块发错东西也能撤）。
    //    ⚠ 别再往这里加撤回：两个模块同时接管「撤」会互相抢消息。

    // 1) 在白名单群里（或主人私聊）发「画图 …」：接管这条消息，不让她（模型）参与
    api.on('message', async (msg) => {
      if (!api.settings().enabled) return false
      if (!allowed(msg)) return false
      if (!mayUse(msg)) return false
      const hit = parsePaintCommand(msg.text)
      if (!hit) return false
      api.log.info(`画图：${msg.nickname || msg.userId} → ${hit.prompt.slice(0, 50)}`)
      await paintWithReply(hit.prompt, msg, { verb: hit.verb, shape: hit.shape })
      return true
    })

    /**
     * 定时撤回一条自己刚发的消息。
     *
     * 2026-11-30 使用者要求：「分析」发出来的提示词过一会儿自动撤掉。
     * 为什么要撤：分析结果是一大段英文 tag，刷屏、占聊天记录，而且过一会儿就没用了。
     *
     * ★ 注意 ★
     *   · 只在 `reply` 拿到 message_id 后才能撤；拿不到就静默跳过（不影响回复本身）
     *   · QQ 只允许撤 2 分钟内的消息，所以秒数上限锁在 115 秒，超过就没意义了
     *   · 定时器要能跟着模块卸载一起清掉，否则重载几次会堆一堆僵尸定时器
     */
    const pendingRecalls = new Set()

    /** 模块卸载时把还没到点的撤回定时器都清掉。 */
    const clearPendingRecalls = () => {
      for (const t of pendingRecalls) { try { clearTimeout(t) } catch (e) {} }
      pendingRecalls.clear()
    }
    try { api.onDispose?.(clearPendingRecalls) } catch (e) { /* 老版本没有 onDispose 就算了 */ }

    /**
     * @param {object|null} sent api.reply 的返回值（要带 message_id）
     * @param {number} sec 多少秒后撤回
     * @param {string} label 日志用
     */
    function scheduleRecall (sent, sec, label = '消息') {
      const id = sent && (sent.message_id ?? sent.messageId ?? sent.id)
      const wait = Number(sec)
      if (!id) return false
      // 上限 115 秒：QQ 只给 2 分钟，再多请求也是失败，不如老实说撤不了
      if (!Number.isFinite(wait) || wait <= 0 || wait > 115) return false
      const t = setTimeout(async () => {
        pendingRecalls.delete(t)
        try {
          await api.onebot('delete_msg', { message_id: Number(id) || id }, { timeoutMs: 8000, retries: 0 })
          api.log.info(`${wait} 秒到，已自动撤回${label}`)
        } catch (error) {
          api.log.debug(`自动撤回${label}失败（可能已超时）：` + error.message)
        }
      }, wait * 1000)
      t.unref?.()
      pendingRecalls.add(t)
      return true
    }

    /**
     * 「分析」「识图」共用的取图步骤。
     *
     * 两个指令都要「这条消息带图 或 引用了带图的消息」才触发，
     * 取图方式也一样（引用优先 → 本条自带），只有后面交给模型的任务不同。
     * 抽出来免得两边各写一遍、以后改一处忘另一处。
     *
     * @param {object} msg
     * @returns {Promise<Buffer|null>} 拿不到就 null（不接管，不报错）
     */
    async function imageOfForRead (msg) {
      const hasPic = hasReferenceImage(msg) || Boolean(msg.replyId)
      if (!hasPic) return null
      // soft：拿不到返回 null 不抛错；ignoreGate：不查「参考图改画」开关
      // （那个开关管的是画图，读图跟它无关）
      return await referenceOf(msg, { soft: true, ignoreGate: true })
    }

    // 2) 「分析 [补充说明]」：把图片读成提示词，**只回文字不画图**。
    //    ⚠ 必须有图才触发：单独发「分析」两个字不接管（用户明确要求，避免误伤正常聊天）。
    api.on('message', async (msg) => {
      if (!api.settings().enabled) return false
      if (!allowed(msg)) return false
      if (!mayUse(msg)) return false
      const hit = parseAnalyzeCommand(msg.text)
      if (!hit) return false

      const buf = await imageOfForRead(msg)
      if (!buf) return false

      api.log.info(`分析图片：${msg.nickname || msg.userId}${hit.hint ? '（' + hit.hint.slice(0, 20) + '）' : ''}（${Math.round(buf.length / 1024)}KB）`)

      // ★ 先回一句「正在识别，请稍等…」（2026-12-02 使用者要求）★
      // 为什么要：分析要 20~40 秒（WD 校验 + 视觉模型），中途没任何反馈，
      // 用户会以为没触发、又发一遍。给个提示就安心了。
      // 走 api.reply（群里是引用回复，和截图里一样）；发不出去只记日志，
      // 不能因为这句提示失败就把分析也带崩。
      let noticeSent = null
      if (api.settings().analyzeNotice !== false) {
        const notice = String(api.settings().analyzeNoticeText ?? ANALYZE_NOTICE_DEFAULT).trim()
        if (notice) {
          try {
            noticeSent = await api.reply(msg, notice)
          } catch (error) {
            api.log.warn('「正在识别」那句没发出去（不影响分析）：', error.message)
          }
        }
      }

      try {
        const tags = await analyzeImage(buf, hit.hint)
        const sent = await api.reply(msg, tags)
        // 可选：过一会儿自动撤掉这条提示词（面板「分析结果自动撤回」）
        if (api.settings().analyzeRecall === true) {
          const sec = Number(api.settings().recallSec) || 0
          scheduleRecall(sent, sec, '分析结果')
          // ★ 「正在识别」那句也一起撤（2026-12-02 排查发现）★
          // 只撤结果不撤提示的话，聊天里会剩一条「正在识别，请稍等...」永远留着，
          // 看着像卡住了。结果撤了，提示也该跟着撤。
          if (noticeSent) scheduleRecall(noticeSent, sec, '分析提示')
        }
      } catch (error) {
        await api.reply(msg, '分析失败：' + String(error.message || '').slice(0, 100)).catch(() => {})
        // ★ 失败路径也要撤「正在识别」（2026-12-02 排查发现）★
        // 之前漏了这条：分析失败时提示留在聊天里，用户看到「正在识别」永远不结束，
        // 比没有提示还糟。失败时立刻撤掉它，让失败信息成为唯一结果。
        if (noticeSent && api.settings().analyzeRecall === true) {
          scheduleRecall(noticeSent, Number(api.settings().recallSec) || 0, '分析提示（失败）')
        }
      }
      return true
    })

    // 2-b) 「识图」已于 2026-12-02 删除 —— 功能并进上面的「分析」。
    //      原来这里是独立的 handler，取图逻辑和「分析」一模一样，只是提示词不同。
    //      现在「分析」一次回两段：tag + 「识别：」中文说明，不用再多记一个指令。

    // 3) 画图页自己的图库：只看自己的存图目录（默认 data/imagegen/paintcmd/），和生图那边分开。
    //    注意：这是**用户模块**，路由会被挂在 /aurabot/api/ext/paintcmd/ 下（见 core/modules.js 的 prefix 规则），
    //    所以这里只写段名，面板那边用 call('/paint/...') 而不是手拼绝对地址。
    api.route('/gallery', async (req) => {
      noteHostFromReq(req)
      const q = readQuery(req)
      const limit = q && q.limit ? Number(q.limit) : (api.settings().galleryShown || api.config().imageGen.galleryShown)
      return { ok: true, ...listPaintings(limit), dir: galleryDir() }
    })
    api.route('/gallery/image', async (req, res) => {
      noteHostFromReq(req)
      const p = paintingPath(readQuery(req).file)
      if (!p) return sendRaw(res, 404, '')
      const buf = readFileSync(p)
      sendRaw(res, 200, buf, String(mimeOf(buf) || 'image/png'))
    })
    api.route('/gallery/delete', async (req) => {
      noteHostFromReq(req)
      const b = await readBody(req).catch(() => ({}))
      return removePainting(String((b && b.file) || ''))
    })
    api.route('/open-folder', async () => openPaintFolder())
    // 面板里 <img> 不能走 call()，需要一个能直接拼的相对地址：由模块自己告诉面板
    api.route('/info', async () => ({ ok: true, imageBase: '/aurabot/api/ext/paintcmd/gallery/image', dir: galleryDir() }))

    // 4) 「获取模型」：按面板上**当前正在编辑**的地址 / Key 去拉 /models。
    //    参数从请求体来（不是从已保存的配置来），这样刚改完地址还没保存也能先试一下。
    api.route('/models', async (req) => {
      noteHostFromReq(req)
      const b = await readBody(req).catch(() => ({}))
      const s = api.settings()
      const shared = api.config().imageGen
      const baseUrl = String(b.baseUrl ?? s.baseUrl ?? '').trim() || String(shared.baseUrl || '').trim()
      const apiKey = String(b.apiKey ?? '').trim() || String(s.apiKey || '').trim() || shared.apiKey || ''
      if (!baseUrl) return { ok: false, message: '先填服务地址（一般以 /v1 结尾）' }
      try {
        const models = await fetchOpenAIModels({ baseUrl, apiKey })
        return { ok: true, models }
      } catch (error) {
        // 报错里可能带出 Key 原文，回面板前先抹掉
        let message = String((error && error.message) || error)
        if (apiKey) message = message.split(apiKey).join('***')
        try { message = redact(message) } catch (e) {}
        return { ok: false, message }
      }
    })

    // 5) 「测试生图」：**只给备用接口用**。
    //    主接口不需要：想验它直接在群里发一句「画图 一只猫」就是真实链路，
    //    （还能顺便看「在画了喵」和出图效果）。备用接口平时用不到，不测就不知道配没配对。
    //    必须传 slot（1~9）；强制关掉 fallback，免得测备用时又绕回别的站。
    api.route('/test', async (req) => {
      noteHostFromReq(req)
      const b = await readBody(req).catch(() => ({}))
      const s = api.settings()
      const shared = api.config().imageGen
      const slot = Number(b.slot) || 0
      if (!slot) return { ok: false, message: '主接口不用测：直接在群里发「画图 一只猫」就是真实链路；这里只测备用接口' }
      if (slot < 1 || slot > MAX_FALLBACKS) return { ok: false, message: '备用接口编号不对' }

      // 组装一份只用于本次测试的配置（主接口字段只当壳子，马上被下面覆盖）
      const baseUrl = String(b.baseUrl ?? s.baseUrl ?? '').trim() || String(shared.baseUrl || '').trim()
      const model = String(b.model ?? s.model ?? '').trim() || String(shared.model || '').trim()
      const mainKey = String(b.apiKey ?? '').trim() || String(s.apiKey || '').trim() || shared.apiKey || ''
      let cfg = {
        ...shared,
        ...ownImageGen(),
        enabled: true,
        fallbackEnabled: false,
        fallbacks: [],
        baseUrl,
        model,
        apiKey: mainKey,
        // 测试一律画静态图：GIF 一帧 8 张图，试一下就烧掉不少额度
        allowGif: false,
      }
      {
        // 测这条备用：用它的地址 / 模型 / Key
        const raw = Array.isArray(s.fallbacks) ? s.fallbacks : []
        const keys = (s.fallbackKeys && typeof s.fallbackKeys === 'object') ? s.fallbackKeys : {}
        const idx = raw.findIndex((e, i) => slotOf(e, i) === slot)
        const fb = idx >= 0 ? raw[idx] : null
        // 面板可能刚改了还没保存，所以优先用请求里带上来的值
        const fbUrl = String(b.fbBaseUrl || (fb && fb.baseUrl) || '').trim()
        const fbModel = String(b.fbModel || (fb && fb.model) || '').trim()
        const fbKey = String(b.fbApiKey || '').trim() || String(keys[String(slot)] || '').trim()
        if (!fbUrl || !fbModel) return { ok: false, message: '这条备用接口还没填服务地址和模型' }
        cfg = { ...cfg, baseUrl: fbUrl, model: fbModel, apiKey: fbKey }
      }
      if (!cfg.baseUrl || !cfg.model) return { ok: false, message: '这条备用接口还没填服务地址和模型' }

      const label = `备用 ${slot}`
      const t0 = Date.now()
      let gen = null
      try {
        gen = createImageGen({ getConfig: () => ({ ...api.config(), imageGen: cfg }), log: api.log })
        const buf = await gen.generate('一只蓝色小鱼的简洁插画', { shape: 'square' })
        if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, message: label + '：生图接口没有返回图片' }
        if (!String(mimeOf(buf)).startsWith('image/')) return { ok: false, message: label + '：生图接口返回的不是图片' }
        const sec = ((Date.now() - t0) / 1000).toFixed(1)
        api.log.info(`测试生图（${label}）：成功，${Math.round(buf.length / 1024)}KB，${sec}s`)
        return { ok: true, message: `${label}生图成功，耗时 ${sec} 秒（${Math.round(buf.length / 1024)}KB）` }
      } catch (error) {
        let message = String((error && error.message) || error)
        // 报错里可能带出 Key / 完整地址，回面板前先抹掉
        for (const k of [cfg.apiKey, s.apiKey, shared.apiKey]) if (k) message = message.split(k).join('***')
        try { message = redact(message) } catch (e) {}
        api.log.warn(`测试生图（${label}）失败：`, message)
        return { ok: false, message: `${label}测试失败：${message}` }
      } finally {
        try { gen?.dispose?.() } catch (e) {}
      }
    })

    // 2) `/画图 描述` 命令（只认主人：命令通道在 hub 层就是主人专用的）
    //    只留「画图」一个名字，不再挂 draw / 生图 这些别名，免得和「生图」那边混。
    api.command({
      name: '画图',
      desc: '直接画一张图发出来（仅主人）：/画图 白发红瞳美少女；后面加 方图 / 竖图 / 横图 / 宽幅 可以选构图',
      run: async (arg, msg) => {
        const text = String(arg || '').trim()
        if (!text) return '画什么？比如 /画图 白发红瞳美少女'
        const { prompt, shape } = splitShape(text)
        try {
          const reply = await paint(prompt || text, msg, { shape, verb: '画图' })
          return reply || ''
        } catch (error) {
          api.log.warn('画图指令失败：', error.message)
          // 命令的回复本来就是一句文字，这里跟「失败后提示」开关一致
          return api.settings().failNotice !== false ? failTextSafe(error) : ''
        }
      },
    })

    // 3) 规则：告诉她这个指令怎么运作
    api.rule(() => (api.settings().enabled
      ? [
        '有人发「画图 <空格><描述>」时，插件会自己把图画好发出来（不经过你，你不用处理，也别抢着回）。注意只有「画图」后面隔一个空格才算指令，像「画图这个模块」这种聊天不会被当成画图。别人想要图时，你也可以用 qq_draw_image 帮ta画。',
      ]
      : ''))

    return { paint, parse: parsePaintCommand }
  },
}
