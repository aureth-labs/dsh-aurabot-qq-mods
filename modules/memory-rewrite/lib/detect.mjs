// 判断一条记忆是照搬还是自己写的。
// 不看文采，只看三件事：有没有「我」、有没有当时的感觉、是不是把别人的话原样搬过来。
const FEELING = [
  '高兴', '开心', '难受', '委屈', '怕', '害怕', '暖', '心里', '憋', '酸',
  '软', '气', '疼', '慌', '松', '闷', '甜', '冷', '困', '饿', '烦',
  '舍不得', '踏实', '悬', '堵', '解气', '心疼', '笑', '哭',
]

const QUOTE = ['他说', '她说', '爸爸说', '原话', '表示', '要求', '指示', '提到说']

const COLD = ['用户', '对方', '该用户', '本条', '记录显示', '数据显示']

const SCENE = [
  '碗', '桌', '雨', '夜', '门口', '被窝', '窗', '灯', '路上', '厨房',
  '手机', '屏幕', '楼下', '沙发', '床', '浴室', '车站', '阳台',
]

const count = (text, words) => words.filter((w) => text.includes(w)).length

/** 去掉标点空白，只留字，用来比长度 */
export function tone(text) {
  return String(text ?? '').replace(/[\s，。、！？；：""''（）()【】…—~,.!?;:"'[\]<>-]/g, '')
}

/**
 * 一条记忆的「照搬度」。
 * 0 表示全是自己的话，1 表示完全在搬别人。
 */
export function scoreEntry(entry = {}) {
  const text = String(entry.text ?? '')
  const flat = tone(text)
  const reasons = []
  let own = 0

  if (/我/.test(text)) {
    own += 1
    reasons.push('有「我」')
  } else {
    reasons.push('整条没有「我」')
  }

  const feels = count(text, FEELING)
  if (feels > 0) {
    own += Math.min(1, feels * 0.5)
    reasons.push(`有感受词 ${feels} 个`)
  } else {
    reasons.push('没有当时的感觉')
  }

  const quotes = count(text, QUOTE)
  if (quotes > 0) {
    own -= Math.min(1.5, quotes)
    reasons.push(`像在转述（${quotes} 处）`)
  }

  const cold = count(text, COLD)
  if (cold > 0) {
    own -= cold
    reasons.push('用了第三人称的说法')
  }

  const scenes = count(text, SCENE)
  if (scenes > 0) {
    own += Math.min(0.5, scenes * 0.25)
    reasons.push(`有场景（${scenes} 处）`)
  }

  // 又长又没有第一人称，八成是把原话整段搬进来
  if (flat.length > 120 && !/我/.test(text)) {
    own -= 1
    reasons.push('太长且不是从「我」的角度写的')
  }

  // 只剩时间地点人名，那是资料不是记忆
  if (flat.length > 0 && flat.length < 12) {
    own -= 0.5
    reasons.push('太短，像一条资料')
  }

  const copy = clamp01(1 - (own + 1) / 2.5)
  return {
    copy: round2(copy),
    verdict: copy >= 0.66 ? 'copy' : copy >= 0.34 ? 'mixed' : 'own',
    reasons,
  }
}

function clamp01(n) {
  if (Number.isNaN(n)) return 1
  return Math.min(1, Math.max(0, n))
}

function round2(n) {
  return Math.round(n * 100) / 100
}

/** 从一堆条目里挑出该改的 */
export function pickCopies(entries = [], { minCopy = 0.66, limit = 20 } = {}) {
  return entries
    .map((entry) => ({ entry, ...scoreEntry(entry) }))
    .filter((item) => item.copy >= minCopy && item.entry?.id)
    .sort((a, b) => b.copy - a.copy)
    .slice(0, Math.max(1, limit))
}

/** 给人看的一句判断 */
export function describeVerdict(result) {
  const label = { copy: '照搬', mixed: '半抄半写', own: '自己的话' }[result.verdict] || '说不清'
  return `${label}（${Math.round(result.copy * 100)}%）：${result.reasons.join('，')}`
}
