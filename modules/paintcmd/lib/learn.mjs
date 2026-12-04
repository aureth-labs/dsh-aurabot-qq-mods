// 自动学习：遇到不认识的 ACG 角色，去萌娘百科查外观，自己写进词典。
//
// 为什么要这个东西（2026-11-29 使用者要求）：
// 扩写提示词能解决「模型不知道八重神子长什么样」，但前提是**有人告诉它**。
// 手动维护词典太累——群里天天冒出新的角色/梗。所以让它自己学。
//
// 流程：
//   ① 判断要不要学（这句描述里有没有「可能是角色名」的词 + 词典里没有）
//   ② 搜萌娘百科（走 moegirl 模块的 HTTP 路由，不直接 import 它的代码）
//   ③ 拿正文 → 让 LLM 抽外观描述
//   ④ 写成一行词典：`八重神子 = Yae Miko, Genshin Impact, 粉发狐耳巫女...`
//
// ★ 设计上的几个克制 ★
//   · **只学一次**：同一个词学过了就不再查（词典里有就不动）
//   · **缓存 30 天**：查不到的词也记住，别反复撞墙
//   · **失败不吭声**：学不到就当没学，画图照常
//   · **只学名词性片段**：不把整句话当角色名去搜，否则搜出一堆噪音

import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'

/** 查不到 / 学失败的词，多久内不再重试（毫秒）。 */
const MISS_TTL_MS = 30 * 86400_000

/** 词典最多多少行（超了就不再加，免得提示词太长）。 */
const MAX_DICT_LINES = 30

/**
 * 空学习记录。
 * { learned: { 词: { at, line } }, missed: { 词: 时间戳 } }
 */
const EMPTY = () => ({ learned: {}, missed: {} })

/** 读写学习记录（跟模块数据目录走）。 */
export function loadLearn (file, log) {
  try {
    if (!existsSync(file)) return EMPTY()
    const d = JSON.parse(readFileSync(file, 'utf8'))
    if (!d || typeof d !== 'object') return EMPTY()
    const base = EMPTY()
    for (const k of Object.keys(base)) if (!d[k] || typeof d[k] !== 'object') d[k] = base[k]
    return d
  } catch (e) {
    log?.warn?.('学习记录读取失败：', e.message)
    return EMPTY()
  }
}

export function saveLearn (file, data, log) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
    renameSync(tmp, file)
    return true
  } catch (e) {
    log?.warn?.('学习记录保存失败：', e.message)
    return false
  }
}

/** 清掉过期的 missed 记录。 */
export function pruneMissed (data, now = Date.now()) {
  let n = 0
  for (const [k, at] of Object.entries(data.missed || {})) {
    if (now - Number(at) > MISS_TTL_MS) { delete data.missed[k]; n++ }
  }
  return n
}

/**
 * 从用户描述里挑出「可能是角色名」的候选词。
 *
 * ★ 这个函数是整个自动学习的入口，判错了要么漏学、要么瞎搜 ★
 *
 * 难点：中文没有空格，「芙宁娜在樱花树下」怎么切出「芙宁娜」？
 * 做法：
 *   ① 先按标点/空格切
 *   ② 每段里**剥掉常见功能词**（在/的/一个/帮我…），剩下的连续中文块当候选
 *   ③ 再对每块做 2~6 字的滑窗（覆盖「deepseek拟人大肥鱼」这种连写）
 *   ④ 过滤：停用词、纯动作/颜色/风格词、太泛的词
 *
 * 宁可多给几个候选（最多 3 个），因为「搜了没结果」代价很小，
 * 而「漏掉真角色名」会让画图直接画错——不对称，所以要偏保守地多试。
 *
 * @param {string} text 用户原话
 * @param {Set<string>} known 已经知道的词（词典里有的，不用再查）
 * @returns {string[]} 候选，最多 3 个
 */
export function candidatesOf (text, known = new Set()) {
  const raw = String(text || '').trim()
  if (!raw) return []

  // 功能词 / 动作 / 修饰：切分时直接剥掉，不作为候选
  const STOP = new Set([
    '画', '画图', '图片', '一张', '一个', '一只', '一位', '帮我', '生成', '来', '的', '了', '和', '与',
    '在', '把', '和', '跟', '给', '让', '是', '有', '这', '那', '个', '些', '吧', '呢', '啊',
    '美少女', '少女', '女孩', '女生', '男生', '角色', '人物', '样子', '风格', '图片', '画面',
    '站着', '坐着', '躺着', '睡觉', '散步', '学习', '看书', '跳', '走', '跑', '坐', '站', '躺',
    '可爱', '漂亮', '好看', '帅气', '大', '小', '肥', '胖', '瘦', '高', '矮', '长', '短',
    '二次元', '动漫', '插画', '水彩', '油画', '像素', '写实', '厚涂', '风格',
    '白色', '黑色', '红色', '蓝色', '粉色', '绿色', '黄色', '紫色', '棕色', '灰色',
    '白发', '红瞳', '红眼', '白丝', '黑丝', '猫耳', '兔耳', '长发', '短发', '双马尾',
    '拟人', '拟人化', 'q版', 'Q版', '头像', '全身', '半身',
    '樱花', '樱花树', '树下', '背景', '天空', '城市', '房间',
  ])

  // 剥词时要按「最长优先」匹配，否则「美少女」会被「少女」先吃掉
  const stopSorted = [...STOP].sort((a, b) => b.length - a.length)

  /**
   * 把一段中文里所有停用词挖掉，剩下的是连续的「实词块」。
   *
   * ⚠ 这里必须「最长优先 + 只剥完整词」，不能把单字也当停用词乱剥：
   *   「大肥鱼」里的「肥」如果被剥掉，就只剩「大鱼」——但那不是用户想要的角色名。
   *   所以单字（大/小/肥/胖…）**只在整块就是这个字时才剥**，不做中间替换。
   */
  const stripsStops = (s) => {
    let out = String(s)
    for (const w of stopSorted) {
      if (w.length < 2) continue           // 单字不参与中间替换（见上面注释）
      out = out.split(w).join('|')
    }
    // 再修剪每块**首尾**的单字功能词（在 / 画 / 的 / 站 / 躺…）
    // 只剥首尾，不动中间：「大肥鱼」的「肥」在中间，不会被剥
    // ⚠ 「来」不能放进 EDGE：「初音未来」的「来」是角色名的一部分，剥了会变成「初音未」
    const EDGE = new Set(['画', '在', '的', '了', '是', '和', '与', '跟', '给', '让', '站', '坐', '躺', '走', '跑', '跳', '把', '这', '那', '个', '些', '吧', '呢', '啊', '有'])
    return out.split('|')
      .map((x) => {
        let t = x.trim()
        while (t.length > 2 && EDGE.has(t[0])) t = t.slice(1)
        while (t.length > 2 && EDGE.has(t[t.length - 1])) t = t.slice(0, -1)
        return t
      })
      .filter(Boolean)
  }

  const out = []
  const seen = new Set()
  const push = (w) => {
    const t = String(w || '').trim()
    if (!t) return
    if (t.length < 2 || t.length > 12) return
    if (!/^[\u4e00-\u9fa5]+$/.test(t)) return   // 只要纯中文块
    if (STOP.has(t)) return
    if (known.has(t)) return
    if (seen.has(t)) return
    seen.add(t)
    out.push(t)
  }

  // ① 按标点/空格切成段
  const chunks = raw.split(/[\s,，、。.！!？?；;：:（）()\[\]【】“”"'《》]+/).filter(Boolean)

  for (const c of chunks) {
    // 纯英文/数字的段不当候选（那是给词典用的），跳过
    if (/^[A-Za-z0-9][A-Za-z0-9 _\-]*$/.test(c)) continue
    // ② 挖掉停用词，得到实词块
    const blocks = stripsStops(c)
    for (const b of blocks) {
      // 块本身 2~6 字 → **整体就是一个候选**（不要滑窗，「初音未来」不能切成「初音未」）
      if (b.length >= 2 && b.length <= 6) {
        push(b)
      } else if (b.length > 6) {
        // 超过 6 字才滑窗，而且优先取长片段（6→5→4→3）
        let found = false
        for (let len = 6; len >= 4 && !found; len--) {
          for (let i = 0; i + len <= b.length; i++) {
            const t = b.slice(i, i + len)
            if (STOP.has(t) || known.has(t)) continue
            push(t)
            if (out.length >= 6) { found = true; break }
          }
        }
        // 长片段都没命中，再试 3 字（有些角色名就是三个字）
        if (!found) {
          for (let i = 0; i + 3 <= b.length; i++) {
            const t = b.slice(i, i + 3)
            if (STOP.has(t) || known.has(t)) continue
            push(t)
            if (out.length >= 6) break
          }
        }
      }
      if (out.length >= 6) break
    }
    if (out.length >= 6) break
  }

  // 排序：越像「专有名词」的排前面（长度 3~6、不在停用词里）
  out.sort((a, b) => {
    const score = (w) => {
      let n = 0
      if (w.length >= 3 && w.length <= 6) n += 10
      return -n + w.length
    }
    return score(a) - score(b)
  })

  return out.slice(0, 3)
}

/**
 * 搜索引擎兜底：萌娘百科查不到 / 抽不出外观时，用它再试一次。
 *
 * ★ 为什么不用百度 ★
 * 实测（2026-11-29）百度搜索页会稳定返回「百度安全验证」的验证页（2649 字节），
 * 拿不到内容；百度百科条目页更是直接 403。所以改用**必应**：
 * cn.bing.com 返回完整 HTML，能解析出 b_algo 结果块，实测稳定。
 *
 * ★ 为什么查询要短 ★
 * 实测「八重神子 原神 外观 发色 服装」会被拆成搜「八」（全是汉字词条，没用），
 * 而**只用角色名**「八重神子」反而能搜到百度百科 / BWIKI 条目。
 * 所以这里只传角色名，必要时才补一个「原神 / 动漫」这种限定词。
 *
 * @returns {Promise<string>} 拼好的搜索结果文本；失败返回 ''
 */
/**
 * 通用的「按关键词联网搜一段中文摘要」。
 *
 * 从 searchSnippets 里抽出来的：那边只搜角色名，识图要搜任意关键词
 * （角色名 / 作品名 / 场景地名），逻辑一模一样，没必要写两遍。
 *
 * 用必应（cn.bing.com）而不是百度：实测百度稳定返回验证页、百度百科 403。
 *
 * @param {string[]} queries 依次尝试的查询词（前一个没结果才试下一个）
 * @param {{timeoutMs?:number, maxChars?:number}} opts
 * @returns {Promise<string>} 拼好的摘要文本；全失败返回 ''
 */
export async function webSearch (queries, { timeoutMs = 12000, maxChars = 3000 } = {}) {
  const list = (Array.isArray(queries) ? queries : [queries])
    .map((x) => String(x || '').trim())
    .filter(Boolean)
  if (!list.length) return ''
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'

  /** 从 HTML 里抠出每条结果的纯文本。 */
  const clean = (s) => String(s)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#\w+;/g, ' ')
    .replace(/&\w+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  for (const q of list) {
    try {
      const r = await fetch(`https://cn.bing.com/search?q=${encodeURIComponent(q)}&setlang=zh-CN`, {
        headers: { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!r.ok) continue
      const html = await r.text()
      if (html.length < 5000) continue
      if (/安全验证|请输入验证码/.test(html.slice(0, 4000))) continue

      const items = []
      for (const m of html.matchAll(/<li class="b_algo"[\s\S]*?<\/li>/g)) {
        const t = clean(m[0])
        if (t.length >= 25 && t.length <= 900) items.push(t)
        if (items.length >= 6) break
      }
      if (!items.length) continue
      return items.join('\n\n').slice(0, maxChars)
    } catch (e) {
      continue
    }
  }
  return ''
}

/**
 * 搜索一个「角色 / 作品名」的资料。
 * 先试纯名字（实测最准），再补一次限定词。
 */
export async function searchSnippets (word, opts = {}) {
  const w = String(word || '').trim()
  if (!w) return ''
  return await webSearch([w, `${w} 角色`], opts)
}

/**
 * 让 LLM 整理出「画图能用的外观描述」。
 *
 * ★ 重要：萌娘百科的正文经常只有剧情、没有外观（实测「八重神子」整篇 6000 字
 *   一个「发色」「服装」都没有）。所以这里**不能只依赖正文**，
 *   要让模型用自己的知识补，正文只用来确认「这个名字确实是这个角色」。
 *
 * 分两步判断：
 *   ① 正文确认了这是个真实角色（有「登场角色」「角色经历」这类字样）
 *   ② 让模型结合正文 + 自己的知识写出外观 tag
 * 正文完全对不上、模型也不认识的，才放弃。
 *
 * @returns {Promise<{line:string, source:string}>} 抽不出来返回 {line:'',source:''}
 */
export async function appearanceFrom (api, word, pageText, context = '') {
  const text = String(pageText || '').trim()

  const sys = [
    '你在帮 AI 画图工具整理 ACG 角色的**外观**，用来生成绘画提示词。',
    '',
    '你会看到：角色名 + 一段萌娘百科的正文（可能只有剧情、没有外观描述）。',
    '',
    '【怎么做】',
    '1. 先用正文判断：这**确实是**一个具体角色吗？（有登场作品、角色经历、设定等）',
    '   是作品/梗/地名 → 返回空字符串。',
    '2. 确认是角色后，写出画这个角色必需的**视觉特征** tag：',
    '   · 官方英文名、出自哪部作品',
    '   · 发型发色、瞳色',
    '   · 标志性服装（专有名词，如 shrine maiden outfit / qipao）',
    '   · 决定性配饰（耳朵、尾巴、发饰、武器等）',
    '   · 体型特征',
    '3. 正文没写外观时，**用你自己的知识补充**——你的目标读者是画图模型，',
    '   它需要具体的颜色和形状。只要你对这个角色有把握，就说出来。',
    '4. 完全没把握（正文对不上、你也不认识这个角色）→ 返回空字符串，不要瞎编。',
    '5. 不要写剧情、性格、台词、声优、生日。',
    '6. 输出一行逗号分隔的英文 tag，35 个词以内。不要解释、不要 Markdown、不要引号。',
    '',
    '输出示例：',
    'Yae Miko, Genshin Impact, long pink hair, fox ears, purple eyes, white and pink shrine maiden outfit, gold hair ornament, slender',
  ].join('\n')

  const body = [
    `【角色名】${word}`,
    context ? `【用户原话】${String(context).slice(0, 200)}（同名角色很多时，按这个上下文判断是哪一个）` : '',
    text ? `【萌娘百科正文（可能不含外观，只用来确认身份）】\n${text.slice(0, 1600)}` : '（没有找到百科资料。如果你确定这是个真实存在的 ACG 角色，请按你的知识写外观；不确定就返回空字符串。）',
  ].filter(Boolean).join('\n\n')

  try {
    const out = await api.ask({ system: sys, text: body, maxTokens: 320 })
    let tags = String(out || '').trim()
    tags = tags.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim()
    tags = tags.replace(/^["'`]+|["'`]+$/g, '').trim()
    tags = tags.split('\n').map((x) => x.trim()).filter(Boolean)[0] || ''
    tags = tags.replace(/\s+/g, ' ').trim()
    // 太短 / 中文太多 → 当失败
    if (tags.length < 10) return { line: '', source: '' }
    const cjk = (tags.match(/[\u4e00-\u9fa5]/g) || []).length
    if (cjk > 6) return { line: '', source: '' }
    if (!tags.includes(',')) return { line: '', source: '' }
    return { line: tags, source: text ? 'wiki+knowledge' : 'knowledge' }
  } catch (e) {
    return { line: '', source: '' }
  }
}

/**
 * 主入口：尝试学一个词。
 *
 * @param {object} ctx
 * @param {object} ctx.api            模块 api
 * @param {object} ctx.learn          学习记录（会被修改）
 * @param {string} ctx.baseUrl        当前插件的 HTTP 基址（用来调 moegirl 路由）
 * @param {string} ctx.word           要学的词
 * @param {(w:string)=>string} ctx.dictLineOf  看词典里有没有这个词
 * @returns {Promise<{ok:boolean, word:string, line?:string, reason?:string}>}
 */
export async function learnWord (ctx) {
  const { api, learn, word } = ctx
  const w = String(word || '').trim()
  if (!w) return { ok: false, word: w, reason: '空词' }

  // ① 学过了？
  if (learn.learned[w]?.line) return { ok: true, word: w, line: learn.learned[w].line, reason: '已学过' }
  // ② 最近查过但没查到？
  const missedAt = Number(learn.missed[w] || 0)
  if (missedAt && Date.now() - missedAt < MISS_TTL_MS) return { ok: false, word: w, reason: '最近查过没找到' }

  // ③ 搜萌娘百科（走 HTTP 路由，不碰模块内部）
  //
  // ★ 2026-12-01：baseUrl 可能是空串 ★
  // 拿不到本机端口时（DSH 每次重启换随机端口，环境变量又没设），
  // 以前会拿写死的 49295 去请求，必然 fetch failed，而且**整条学习链路就此中断**
  // （连后面的搜索引擎兜底都走不到）。
  // 现在：没 baseUrl 就跳过百科，直接进搜索引擎 + 模型知识那条路。
  let titles = []
  if (!ctx.baseUrl) {
    api.log.debug(`学习：「${w}」跳过萌娘百科（还不知道本机端口，先走搜索引擎）`)
  } else {
    try {
      const q = encodeURIComponent(w)
      const r = await fetch(`${ctx.baseUrl}/search?q=${q}`, { signal: AbortSignal.timeout(15000) })
      const j = await r.json()
      if (j?.ok && Array.isArray(j.result?.items)) {
        titles = j.result.items.map((x) => String(x.title || '')).filter(Boolean).slice(0, 3)
      }
    } catch (e) {
      // 百科连不上不算「这个词查不到」——别记进 missed，下次还要再试
      api.log.debug(`学习：搜「${w}」时百科不可用（${e.message}），改走搜索引擎`)
    }
  }

  if (!titles.length) {
    // 萌娘百科没有 → 先用搜索引擎找资料，再让模型整理外观
    // （比「直接凭模型知识」可靠：模型对小众 / 新角色可能不认识，搜出来的正文能兜住）
    if (ctx.useSearch !== false) {
      try {
        const snippets = await searchSnippets(w)
        if (snippets) {
          const got = await appearanceFrom(api, w, snippets, ctx.context || '')
          if (got.line) {
            learn.learned[w] = { at: Date.now(), line: `${w} = ${got.line}`, title: '', source: 'search' }
            api.log.info(`学习：搜到「${w}」→ ${got.line.slice(0, 70)}`)
            return { ok: true, word: w, line: learn.learned[w].line, source: 'search' }
          }
          api.log.debug(`学习：搜到「${w}」的资料，但整理不出外观`)
        } else {
          api.log.debug(`学习：搜「${w}」没结果`)
        }
      } catch (e) {
        api.log.debug(`学习：搜索「${w}」出错：${e.message}`)
      }
    }

    // 搜索也不行 → 最后让模型凭自己的知识试试（很多热门角色模型本来就认识）
    const got = await appearanceFrom(api, w, '', ctx.context || '')
    if (got.line) {
      learn.learned[w] = { at: Date.now(), line: `${w} = ${got.line}`, title: '', source: 'knowledge' }
      api.log.info(`学习：凭知识认识「${w}」→ ${got.line.slice(0, 70)}`)
      return { ok: true, word: w, line: learn.learned[w].line, source: 'knowledge' }
    }
    learn.missed[w] = Date.now()
    return { ok: false, word: w, reason: '萌娘百科和搜索都没有资料，模型也不认识' }
  }

  // ④ 挑最可能的条目
  //
  // ⚠ 教训（2026-11-29）：一开始直接取搜索结果第一个，结果「胡桃」学成了
  //   VTuber「Kurumi Usa」，而用户要的是《原神》的 Hu Tao。
  //   萌娘百科里同名条目很多，**搜索结果顺序不可靠，光靠标题相似度也不够**。
  //
  // 所以：把候选**全部交给模型**，让它结合用户原话的上下文挑——
  //   「画原神的胡桃」和「画胡桃」应该挑到不同条目。
  const scored = titles
    .map((t) => {
      const base = t.replace(/\(.*\)$/, '')
      let score = 0
      if (base === w) score += 100            // 标题完全一样，最可信
      else if (base.includes(w)) score += 50  // 标题里含这个词
      else if (w.includes(base)) score += 30
      if (/\(.+\)/.test(t)) score += 5        // 「XX(原神)」这种消歧义条目
      return { t, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)

  // 一个都对不上 → 让模型凭知识试试
  if (!scored.length) {
    const got = await appearanceFrom(api, w, '', ctx.context || '')
    if (got.line) {
      learn.learned[w] = { at: Date.now(), line: `${w} = ${got.line}`, title: '', source: 'knowledge' }
      api.log.info(`学习：凭知识认识「${w}」→ ${got.line.slice(0, 70)}`)
      return { ok: true, word: w, line: learn.learned[w].line, source: 'knowledge' }
    }
    learn.missed[w] = Date.now()
    return { ok: false, word: w, reason: '萌娘百科没有贴切条目，模型也不认识' }
  }

  // ⑤ 把**所有**候选标题交给模型挑（不只是第一个），避免同名条目挑错
  const titleList = scored.map((x) => x.t)
  let pick = titleList[0]
  if (titleList.length > 1) {
    try {
      const sys = [
        '用户在画画时提到了一个词，可能是 ACG 角色名。萌娘百科搜出了几个同名/相关的条目。',
        '请选出用户**最可能想要画**的那一个。',
        '线索：用户的原话、以及他一贯画什么（如果有上下文）。',
        '只回复条目的**完整标题**（原样），不要解释。都不合适就回复「无」。',
      ].join('\n')
      const body = [
        `【用户说的词】${w}`,
        ctx.context ? `【用户原话】${ctx.context}` : '',
        `【候选条目】\n${titleList.map((x, i) => `${i + 1}. ${x}`).join('\n')}`,
      ].filter(Boolean).join('\n\n')
      const ans = String(await api.ask({ system: sys, text: body, maxTokens: 60 }) || '').trim()
      const hit = titleList.find((x) => ans.includes(x) || x.includes(ans.replace(/[。.\s]/g, '')))
      if (hit) { pick = hit; api.log.info(`学习「${w}」：从 ${titleList.length} 个同名条目里挑了「${hit}」`) }
    } catch (e) { /* 挑失败就用得分最高的 */ }
  }

  // ⑥ 按「挑中的优先，其余按分数」的顺序试
  const ordered = [pick, ...titleList.filter((x) => x !== pick)]
  let lastReason = '有资料但整理不出外观'
  for (const title of ordered) {
    let pageText = ''
    try {
      const r = await fetch(`${ctx.baseUrl}/page?title=${encodeURIComponent(title)}`, { signal: AbortSignal.timeout(20000) })
      const j = await r.json()
      if (j?.ok) pageText = String(j.text || '')
    } catch (e) { continue }

    const got = await appearanceFrom(api, title.replace(/\(.*\)$/, ''), pageText, ctx.context || '')
    if (!got.line) continue

    learn.learned[w] = { at: Date.now(), line: `${w} = ${got.line}`, title, source: got.source || '' }
    delete learn.missed[w]
    api.log.info(`学习：认识「${w}」了（${got.source}，条目 ${title}）→ ${got.line.slice(0, 70)}`)
    return { ok: true, word: w, line: learn.learned[w].line, title, source: got.source }
  }

  // 萌娘百科有条目、但整理不出外观 → 最后用搜索引擎再试一次
  // （百科正文经常只有剧情，搜索结果里的百度百科摘要 / BWIKI 反而会写外观）
  if (ctx.useSearch !== false) {
    try {
      const snippets = await searchSnippets(w)
      if (snippets) {
        const got = await appearanceFrom(api, w, snippets, ctx.context || '')
        if (got.line) {
          learn.learned[w] = { at: Date.now(), line: `${w} = ${got.line}`, title: '', source: 'search' }
          delete learn.missed[w]
          api.log.info(`学习：搜索补到「${w}」→ ${got.line.slice(0, 70)}`)
          return { ok: true, word: w, line: learn.learned[w].line, source: 'search' }
        }
      }
    } catch (e) {
      api.log.debug(`学习：搜索兜底「${w}」出错：${e.message}`)
    }
  }

  learn.missed[w] = Date.now()
  return { ok: false, word: w, reason: lastReason }
}

/**
 * 把学到的词合成词典文本，追加到用户词典后面。
 * @param {object} learn
 * @param {string} userDict 用户手写的词典
 * @param {number} maxLines
 */
export function dictWithLearned (learn, userDict = '', maxLines = MAX_DICT_LINES) {
  const manual = String(userDict || '').split('\n').map((x) => x.trim()).filter(Boolean)
  const learnedLines = Object.values(learn?.learned || {}).map((x) => String(x?.line || '')).filter(Boolean)
  // 手工的优先，学到的补在后面
  const all = [...manual, ...learnedLines]
  return all.slice(0, maxLines).join('\n')
}

export { MAX_DICT_LINES }
