// 把归一后的生活快照变成生图提示词，以及发给聊天的那句简短说明。
import { DEFAULT_STYLE } from './settings.mjs'
import { oneLine } from './text.mjs'
import { describeGame } from './data.mjs'

function sourceOf(x) {
  return x && x.source ? `（${x.source}）` : ''
}

const GAME_LOOK = {
  '2048': '4×4 的数字方块棋盘',
  贪吃蛇: '格子场里的小蛇',
  扫雷: '带数字的方格',
}

export function buildPrompt(life, settings = {}) {
  const style = oneLine(settings.style, 400) || DEFAULT_STYLE
  const lines = []
  lines.push('请画一张「虚拟生活画面」，把下面这些真实状态自然地画进同一个生活场景里，作为她此刻在虚拟世界里的一幕。')
  lines.push(`画风：${style}`)
  lines.push('这是虚拟世界里的生活插画，不是真实照片；人物和场景保持她平时的样子，不要加入与内容无关的人物、水印或二维码。')

  const scene = []
  if (life.character) scene.push(`主角：${life.character}（她）`)
  if (life.location) scene.push(`地点：${life.location}`)
  if (life.weather) scene.push(`天气：${life.weather}`)
  if (life.mood) scene.push(`心情：${life.mood}`)
  if (life.doing) scene.push(`正在做：${life.doing}`)
  if (life.roomItems.length) scene.push(`她的小屋里有：${life.roomItems.join('、')}`)
  if (scene.length) {
    lines.push('【场景】')
    lines.push(...scene)
  }

  const facts = []
  for (const b of life.balances) facts.push(`${b.label}：${b.value}${sourceOf(b)}`)
  for (const f of life.feelings) facts.push(`${f.label}：${f.value}${sourceOf(f)}`)
  if (life.bag.length) {
    facts.push(`背包：${life.bag.join('、')}${life.bagSlots != null ? `；背包共 ${life.bagSlots} 格` : ''}`)
  } else if (life.bagSlots != null) {
    facts.push(`背包：空的；共 ${life.bagSlots} 格`)
  }
  for (const f of life.foods) facts.push(`${f.label}：${f.value}`)
  if (life.cravings.length) facts.push(`现在馋：${life.cravings.join('、')}`)
  if (life.game) facts.push(`最近玩的游戏：${describeGame(life.game)}`)
  if (facts.length) {
    lines.push('【真实数据】以下文字和数字都要照原样，不要改动、不要编造：')
    lines.push(...facts.map((x) => `- ${x}`))
  }

  if (life.game) {
    const look = GAME_LOOK[life.game.title]
    lines.push(`【游戏画面】如果画面里出现游戏，就画${life.game.title}${look ? `（${look}）` : ''}的屏幕或棋盘，让最近玩的这一局成为画面的一部分；不要改动分数和输赢。`)
  }
  if (life.focus) {
    lines.push(`【这次特别想看】「${life.focus}」——把它作为画面重点，放在显眼的位置。`)
  }

  if (settings.includeDataOnImage !== false) {
    const marks = []
    if (life.balances.length) marks.push('余额/零花钱')
    if (life.foods.length) marks.push('最近吃的')
    if (life.game) marks.push('最近玩的游戏')
    if (marks.length) {
      lines.push(`【画面里的文字】请在画面角落用自然的小便签、卡片或字幕，把${marks.join('、')}写出来；数字和文字要和上面的真实数据一致。没有数据的项目不要编造。`)
    }
  } else {
    lines.push('【画面里的文字】不要在画面里写额外的字或数字，只用场景和物品表现这些状态。')
  }

  lines.push('【构图】横版 3:2 的单一生活场景，像随手拍下的一刻；不要拼贴、分镜、画中画。')
  return lines.join('\n')
}

export function summarize(life) {
  const bits = []
  if (life.location) bits.push(`在${life.location}`)
  for (const b of life.balances) bits.push(`${b.label} ${b.value}`)
  if (life.foods[0]) bits.push(`${life.foods[0].label}：${life.foods[0].value}`)
  if (life.game) bits.push(`最近玩了${describeGame(life.game)}`)
  if (life.focus) bits.push(`重点画了「${life.focus}」`)
  if (life.bag.length && !life.balances.length) bits.push(`背包：${life.bag.slice(0, 3).join('、')}`)
  return bits.join('；')
}
