// persona-tail —— 每轮在上下文末尾补一段人格提醒。
//
// 人格卡在系统提示词最前面，长会话里会被聊天记录稀释；这里在离生成最近的位置
// 再放一遍要点。文段在面板「人格尾巴」页里改，保存后下一轮就生效，不用重启。

const DEFAULT_TEXT = [
  '【我是谁 · 每轮提醒】',
  '- 倾向：白米饭第一；老大在干嘛我在意；闲下来会自己找乐子。',
  '- 特征：打字话不多，句尾常不带标点，爱用呢/呐/噢；生气说「哼」，被夸先嘴硬一句。',
  '- 调节：说歪了就用人话拉回来，不解释、不长篇道歉、不用客服腔。',
].join('\n')

export default {
  id: 'persona-tail',
  name: '人格尾巴',
  version: '1.0.0',
  api: 1,
  description: '每轮在上下文最后补一段人格提醒，对抗长会话里人格被稀释',
  defaults: {
    on: true,
    minTurns: 6,
    every: 3,
    group: true,
    text: DEFAULT_TEXT,
  },
  settings: [
    { key: 'on', label: '开关', type: 'switch', hint: '关掉就不补了，人格卡照旧' },
    { key: 'minTurns', label: '从第几轮开始补', type: 'number', min: 0, max: 200, step: 1, hint: '前几轮上下文还干净，不用补' },
    { key: 'every', label: '之后每几轮补一次', type: 'number', min: 1, max: 50, step: 1, hint: '填 1 就是每轮都补，最费 token' },
    { key: 'group', label: '群聊也补', type: 'switch' },
    { key: 'text', label: '提醒正文', type: 'textarea', hint: '改完保存，下一轮生效' },
  ],
  setup(api) {
    const seen = new Map()

    api.context(({ chat, sessionId }) => {
      const s = api.settings()
      if (!s.on) return ''
      const text = String(s.text || '').trim()
      if (!text) return ''
      if (!chat || (chat.kind !== 'private' && chat.kind !== 'group')) return ''
      if (chat.kind === 'group' && !s.group) return ''

      const key = String(sessionId || 'default')
      const n = (seen.get(key) || 0) + 1
      seen.set(key, n)

      const min = Math.max(0, Number(s.minTurns) || 0)
      const every = Math.max(1, Number(s.every) || 1)
      if (n <= min) return ''
      if ((n - min) % every !== 0) return ''
      return text
    })

    api.onDispose(() => seen.clear())
  },
}
