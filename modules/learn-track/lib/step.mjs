/**
 * 把「我想学会 X」拆成今天做得完的一小步。
 *
 * 拆法就四层，一层比一层难，做完一层才往下走：
 *   see  先看懂     —— 找三个例子，说清人家好在哪
 *   copy 照着做一次 —— 一模一样来一遍，允许难看
 *   solo 自己来一次 —— 不看例子，凭自己弄
 *   tell 说给人听   —— 用三句话讲明白，讲不动就是没真会
 *
 * 每一层都不许超过一天能干完的量，超过就说明拆得不够细。
 */

export const LEVELS = [
  { key: 'see', label: '先看懂', ask: '找三个现成的例子，说清人家哪一句好、好在哪' },
  { key: 'copy', label: '照着做', ask: '照着一个例子一模一样来一遍，难看也算数' },
  { key: 'solo', label: '自己来', ask: '不看例子，凭自己弄一次，卡住的地方记下来' },
  { key: 'tell', label: '说给人', ask: '用三句话讲明白，讲不动就是还没真会' },
]

/** 这一步算第几层：done 里记了几层就往下走一层。 */
export function levelOf(entry) {
  const done = Array.isArray(entry?.done) ? entry.done : []
  const passed = LEVELS.filter((l) => done.includes(l.key))
  return LEVELS[Math.min(passed.length, LEVELS.length - 1)]
}

/** 这一步是不是已经到头了。 */
export function isDone(entry) {
  const done = Array.isArray(entry?.done) ? entry.done : []
  return LEVELS.every((l) => done.includes(l.key))
}

/**
 * 今天那一小步。
 * 到了「自己来」这层，会把上次卡住的地方接上，不然永远在原地打转。
 */
export function nextStep(entry) {
  const what = String(entry?.want || '').trim()
  if (!what) return '还没说想学什么，先把这个说清楚'
  if (isDone(entry)) return `「${what}」四层都走完了，可以换个新的了`
  const level = levelOf(entry)
  const stuck = Array.isArray(entry?.stuck) ? entry.stuck.filter(Boolean) : []
  const tail = level.key === 'solo' && stuck.length ? `，先啃上次卡的：${stuck[stuck.length - 1]}` : ''
  return `今天：${level.ask}（${what}）${tail}`
}

/** 一句话说清进度，别报分数。 */
export function progressOf(entry) {
  const what = String(entry?.want || '').trim() || '这个'
  const done = Array.isArray(entry?.done) ? entry.done : []
  const n = LEVELS.filter((l) => done.includes(l.key)).length
  if (!n) return `「${what}」还没开始，停在先看懂那一步`
  if (n >= LEVELS.length) return `「${what}」四层都走完了`
  return `「${what}」走过 ${n} 层，卡在${levelOf(entry).label}`
}

/** 这一小步够不够小：太长、太空的话得打回去重拆。 */
export function smallEnough(text) {
  const s = String(text || '').trim()
  if (s.length < 6 || s.length > 40) return false
  return /找|看|写|说|做|来|记|读|听|拆|练|问/.test(s)
}
