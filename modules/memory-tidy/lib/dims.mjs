// 一条记忆齐不齐，看五样：人物、事件、感受、想法、时间。
// 缺哪样不是猜，是逐样对。
const FEELING = [
  '高兴', '开心', '难受', '委屈', '怕', '害怕', '暖', '心里', '憋', '酸',
  '软', '气', '疼', '慌', '松', '闷', '甜', '冷', '困', '饿', '烦',
  '舍不得', '踏实', '悬', '堵', '心疼', '笑', '哭', '羞', '惭愧',
]

const THINK = [
  '我觉着', '我觉得', '我想', '我打算', '我认', '我的看法', '所以',
  '下回', '下次', '以后', '说明', '原来', '其实我', '我该', '得改',
]

const TIME_WORDS = [
  '今天', '明天', '昨天', '前天', '凌晨', '早上', '中午', '下午', '晚上',
  '夜里', '那晚', '那天', '上午', '今年', '去年',
]

const PEOPLE = ['爸爸', '妈妈', '她', '他', '老师', '同事', '朋友', '主人']

const EVENT = ['说', '做', '去', '给', '拿', '写', '发', '吃', '改', '弄', '交', '问', '答', '来', '走', '回家']

export function judge(entry = {}) {
  const text = String(entry.text ?? entry.content ?? '').trim()
  const flat = text.replace(/\s/g, '')
  const about = String(entry.aboutName ?? entry.about ?? '').trim()

  const has = {
    people: Boolean(about) || PEOPLE.some((w) => text.includes(w)),
    event: flat.length >= 10 && EVENT.some((w) => text.includes(w)),
    feeling: FEELING.some((w) => text.includes(w)),
    think: THINK.some((w) => text.includes(w)),
    time: /\d{4}[-年/]\d{1,2}/.test(text) || /\d{1,2}月\d{1,2}/.test(text) || TIME_WORDS.some((w) => text.includes(w)),
  }

  const missing = Object.entries(has).filter(([, ok]) => !ok).map(([key]) => key)
  const score = (Object.keys(has).length - missing.length) / Object.keys(has).length
  return {
    has,
    missing,
    complete: missing.length === 0,
    score: Math.round(score * 100) / 100,
  }
}

export const LABELS = {
  people: '人物',
  event: '事件',
  feeling: '感受',
  think: '想法',
  time: '时间',
}

export function describeMissing(missing = []) {
  if (missing.length === 0) return '五样齐了'
  return '缺 ' + missing.map((key) => LABELS[key] || key).join('、')
}

export function isThin(entry = {}, { minScore = 0.6 } = {}) {
  return judge(entry).score < minScore
}
