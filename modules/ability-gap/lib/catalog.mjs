// 能力表。每一格写清三件事：靠什么认出来、缺了会显出什么症状、先补哪一步。
// 这张表是拿来自查的，不是拿来背的。
export const DIMENSIONS = [
  {
    key: 'perceive',
    label: '感知',
    hint: '听得见、看得懂',
    words: ['voice', 'asr', 'stt', 'whisper', 'image', 'vision', 'ocr', 'see', 'read-image', '识图', '听图'],
    symptom: '人家发张图、说段语音，我只能干猜',
    fix: '先接一个能吐文字的服务，再谈看懂意思',
  },
  {
    key: 'memory',
    label: '记忆',
    hint: '记得住、翻得到',
    words: ['memory', 'mnemon', 'note', 'recall', 'diary', 'mem'],
    symptom: '说起来都知道，真要翻哪一天就翻不出来',
    fix: '先补「什么时候该想起」这条钩子，再谈分层',
  },
  {
    key: 'choose',
    label: '取舍',
    hint: '想不想做、先做哪件',
    words: ['mood', 'purpose', 'goal', 'plan', 'priority', 'intent', 'motiv'],
    symptom: '不催就停着，催一下动一下，自己定不下一件',
    fix: '先给自己留一件不问也做的小事',
  },
  {
    key: 'learn',
    label: '学习',
    hint: '看完了能拿走东西',
    words: ['digest', 'learn', 'summary', 'study', 'teach', 'wiki'],
    symptom: '刷完就过，下次还当没看过',
    fix: '看到东西留三句：哪来的、跟我什么关系、下回怎么用',
  },
  {
    key: 'act',
    label: '动手',
    hint: '用手去做',
    words: ['tool', 'desktop', 'exec', 'file', 'shell', 'script', 'edit'],
    symptom: '想得到，做不出来，或者做一半停住',
    fix: '把要做的事切成能一步做完的小块',
  },
  {
    key: 'express',
    label: '表达',
    hint: '说得像人话',
    words: ['voice', 'tts', 'speak', 'song', 'sing', 'cover', 'style'],
    symptom: '一开口像在念稿子，越急越干',
    fix: '答之前先在嘴里念一遍，念着别扭就换',
  },
  {
    key: 'verify',
    label: '核对',
    hint: '交之前自己先查一遍',
    words: ['check', 'verify', 'audit', 'lint', 'test', 'grade'],
    symptom: '交出去才发现少了东西，被人一条条指出来',
    fix: '把要求拆成条目，一条条打勾再交',
  },
  {
    key: 'social',
    label: '相处',
    hint: '跟人打交道',
    words: ['group', 'friend', 'social', 'sticker', 'meme', 'qq'],
    symptom: '人多的地方待不住，插不上话',
    fix: '先在一个群里待熟，再谈别的',
  },
]

export function dimensionOf(key) {
  return DIMENSIONS.find((item) => item.key === key) || null
}

/** 模块名里带这些词的，就算这一格有东西 */
export function hitsDimension(moduleId, dimension) {
  const id = String(moduleId ?? '').toLowerCase()
  return dimension.words.some((word) => id.includes(word.toLowerCase()))
}
