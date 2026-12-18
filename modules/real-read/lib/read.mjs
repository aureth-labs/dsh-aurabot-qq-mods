// 「真读一条」的纯逻辑：选题、判定读没读、生成读书笔记的骨架。
//
// 全部是纯函数，不碰 api、不联网，方便单测。
//
// 起因（她自己说的）：
//   「我刷热榜只看标题就当成看过了，其实一条都没点进去。以后挑一条真点开，看完再说。」
// 所以这个模块要解决的是「假装看过」这件事：
//   · 记录哪条真的点开过（有正文），哪条只是看过标题
//   · 只允许分享「真读过」的
//   · 没读够就不许说读过

/** 正文长度下限：低于这个字数，认为「点开了但没读到东西」（登录墙、验证码、空页面）。 */
export const MIN_READ_CHARS = 200

/** 一天最多读几条（默认 1，她自己也说「挑一条」）。 */
export const DEFAULT_DAILY = 1

/**
 * 这条热榜值不值得点开。
 *
 * 排除掉：纯数字标题、纯符号、明显是广告/抽奖、太短的。
 * @returns {{ ok: boolean, reason?: string }}
 */
export function worthReading(item) {
  const title = String(item?.title || '').trim()
  if (!title) return { ok: false, reason: '没标题' }
  if (title.length < 6) return { ok: false, reason: '标题太短，点开也没内容' }
  if (/^[\d\s.%:：-]+$/.test(title)) return { ok: false, reason: '纯数字' }
  if (/(抽奖|优惠|红包|领券|下载|安装|注册送|广告)/.test(title)) {
    return { ok: false, reason: '像是推广，不是内容' }
  }
  if (!/^https?:\/\//i.test(String(item?.url || ''))) return { ok: false, reason: '没有可点开的地址' }
  return { ok: true }
}

/**
 * 从一批条目里挑一条最值得读的。
 *
 * 策略：先过滤掉不值得的，再按热度排序（有热度用热度，没有就用原顺序），
 * 跳过最近已经读过的（按 dedupe 键）。
 *
 * @param {Array} items 热榜条目 [{title,url,hot}]
 * @param {Set<string>} seen 最近读过的 key
 * @returns {{ item: object, key: string } | null}
 */
export function pickOne(items, seen = new Set()) {
  const cands = []
  for (const it of Array.isArray(items) ? items : []) {
    const w = worthReading(it)
    if (!w.ok) continue
    const key = keyOf(it)
    if (seen.has(key)) continue
    cands.push({ item: it, key, hot: Number(it.hot) || 0 })
  }
  if (!cands.length) return null
  // 有热度的按热度降序；都没有热度就保持原顺序（榜单本来就是排好的）
  const hasHot = cands.some((c) => c.hot > 0)
  if (hasHot) cands.sort((a, b) => b.hot - a.hot)
  return { item: cands[0].item, key: cands[0].key }
}

/** 条目的稳定 key（URL 去掉 query 抖动后）。 */
export function keyOf(item) {
  const u = String(item?.url || '').trim()
  if (!u) return String(item?.title || '').trim()
  try {
    const p = new URL(u)
    // 微博搜索页的 q 参数就是标题，保留；其他 query 去掉
    const q = p.hostname.includes('weibo') ? (p.searchParams.get('q') || '') : ''
    return `${p.hostname.replace(/^www\./, '')}${p.pathname}${q ? '?q=' + q : ''}`.toLowerCase()
  } catch {
    return u.toLowerCase()
  }
}

/**
 * 判断这次「读」到底算不算读过。
 *
 * 三种结果：
 *   'read'     —— 真读到了（正文够长）
 *   'empty'    —— 点开了但没内容（登录墙 / 验证码 / 空页）
 *   'failed'   —— 没打开（网络 / 浏览器没起来）
 *
 * @param {{ ok: boolean, text?: string, error?: string }} snap
 */
export function judgeRead(snap) {
  // ok 只有明确为 true 才算「打开了」；undefined / false / 缺字段都按失败处理
  if (!snap || snap.ok !== true) {
    return { verdict: 'failed', reason: String(snap?.error || '没打开') }
  }
  const text = String(snap?.text || '')
  const body = stripBoilerplate(text)
  if (body.length < MIN_READ_CHARS) {
    return {
      verdict: 'empty',
      reason: `只拿到 ${body.length} 字，多半是登录墙或验证码，不算读过`,
      chars: body.length,
    }
  }
  return { verdict: 'read', chars: body.length, body }
}

/** 去掉导航、按钮、页脚这类样板文字，只留正文。 */
export function stripBoilerplate(text) {
  const s = String(text || '')
  const lines = s.split('\n')
  const out = []
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    // 跳过明显的界面元素
    if (/^(首页|登录|注册|下载|打开|分享|评论|点赞|收藏|转发|更多|返回|上一页|下一页|搜索)$/.test(line)) continue
    if (/^(上一页|下一页|共\d+页|第\d+页)$/.test(line)) continue
    // 跳过纯符号
    if (!/[\u4e00-\u9fa5a-zA-Z0-9]/.test(line)) continue
    out.push(line)
  }
  return out.join('\n')
}

/**
 * 生成「读后笔记」的骨架，交给模型填。
 *
 * 刻意不给模型自由发挥的空间：只让它回答四个具体问题，
 * 避免又变成「标题复述」。
 */
export function notePrompt({ title, url, body, platformName }) {
  const excerpt = String(body || '').slice(0, 3000)
  return [
    `你刚刚真的点开并读完了一条${platformName || ''}的内容。`,
    `标题：${title}`,
    `地址：${url}`,
    '',
    '以下是页面正文（已去掉导航和按钮）：',
    '---',
    excerpt,
    '---',
    '',
    '用你自己的话回答这四件事，不要复述标题，不要说「这篇文章讲了」：',
    '1. 它到底在说什么（一句，具体到人/事/数字）',
    '2. 里面哪个细节让你停了一下（引一句原文，或说出那个数字/那句话）',
    '3. 你看完是什么感觉（不要「受益匪浅」这种）',
    '4. 如果只能跟主人说一句，你说哪句',
    '',
    '四句以内，口语。',
  ].join('\n')
}

/**
 * 判断一段「读后感想」是不是在假装读过。
 *
 * 常见的假装信号：只有标题复述、没有具体细节、通篇评价没有事实。
 * @returns {{ fake: boolean, reason?: string }}
 */
export function looksFake(note, { title = '', body = '' } = {}) {
  const s = String(note || '').trim()
  if (!s) return { fake: true, reason: '空的' }
  if (s.length < 20) return { fake: true, reason: '太短，不像读过' }

  // 复述标题：去掉标点后，标题的 80% 都出现在感想里
  const norm = (t) => String(t).replace(/[\s，。！？、：；""''（）()【】\[\]·—\-]/g, '')
  const nt = norm(title)
  const ns = norm(s)
  if (nt.length >= 6 && ns.includes(nt)) return { fake: true, reason: '把标题抄了一遍' }

  // 有没有从正文里带出具体东西：数字、引号、专有名词
  const hasNumber = /\d/.test(s)
  const hasQuote = /[「『""'']/.test(s)
  const bodyHasNumber = /\d/.test(String(body || ''))
  if (bodyHasNumber && !hasNumber) return { fake: true, reason: '正文里有数字，感想里一个都没有' }

  // 空话黑名单
  if (/(受益匪浅|深有感触|引人深思|发人深省|值得一看|很有意义)/.test(s)) {
    return { fake: true, reason: '全是套话' }
  }

  return { fake: false }
}

/** 当天日期键（本地时区）。 */
export function dayKey(at = Date.now()) {
  const d = new Date(at)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
