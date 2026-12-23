// 表情意图判断：图片/动画表情是不是被明确要求收藏。
// 纯函数，不碰文件、网络和插件内部对象，方便单测。

export const RULE =
  '别人发来的图片、照片、动画表情通常是在表达情绪、分享日常或逗你，不是在给你下收藏指令。' +
  '收不收藏是你自己的小习惯：按你自己的兴趣挑，喜欢就悄悄收，不喜欢就不收，不用问对方，也不用告诉对方收没收藏。' +
  '只有对方明确说出「存一下」「收藏这个表情」这类话时，才按对方的要求收。' +
  '其余时候顺着表情的意思接话、回怼或撒娇，别把表情当成任务。'

export const HINT =
  '（提醒：这条消息里的图片/表情是在表达情绪或分享，不是收藏指令。' +
  '收不收藏是你自己的事，按自己的兴趣挑，不用问对方，也不用向对方汇报收没收藏。）'

// 「不是让你收藏的」「别收」「不用存」这类否定说法不算收藏指令
const NEGATION = /(不是|别|不要|不用|没让|没叫你|谁要|不必|甭|没要你).{0,8}(收藏|存|收进|收下|保存|导入)/

const COLLECT_PHRASES =
  /(存一下|存下|存起来|存着|存表情|存这个|存这张|收藏|保存|导入|收进|收下|收这个|收这张|收一下|收表情|收了吧|收进来|入库|加进表情)/

// 单独一个「存」字，前后没有别的字时才当作命令
const BARE_SAVE = /(^|[\s，。！？,.!?：:])存([吧啊呗了呀！!。~～]|$)/

export function hasCollectIntent(text, extraWords = '') {
  const t = String(text || '').trim()
  if (!t) return false
  if (NEGATION.test(t)) return false
  if (COLLECT_PHRASES.test(t)) return true
  if (BARE_SAVE.test(t)) return true
  for (const word of String(extraWords || '').split(/[\s,，、]+/)) {
    if (word && t.includes(word)) return true
  }
  return false
}

export function hasImage(content, text = '') {
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!item) continue
      if (item.type === 'image' || item.image) return true
      if (item.type === 'text' && /\[(图片|动画表情|表情|表情包|image)\]/i.test(String(item.text || ''))) return true
    }
  }
  return /\[(图片|动画表情|表情|表情包|image)\]/i.test(String(text || ''))
}

export function shouldHint(content, queryText, settings = {}) {
  if (!settings.enabled) return false
  if (!hasImage(content, queryText)) return false
  return !hasCollectIntent(queryText, settings.extraWords)
}
