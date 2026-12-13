import { createDiary } from './lib/diary.mjs'

export default {
  id: 'owner-diary',
  name: '主人日记',
  version: '1.0.0',
  api: 1,
  description: '每天写一篇昨日聊天日记。请主人在目标私聊或群里发送 /主人日记 设置 并确认。',
  defaults: { defaultTime: '08:30', maxRows: 60 },
  settings: [
    { key: 'defaultTime', label: '建议发送时间（北京时间）', type: 'text', placeholder: '08:30',
      hint: '24 小时制 HH:mm。仅用于新提案，不改变已确认的时间或范围。' },
    { key: 'maxRows', label: '每个会话每天最多保留的片段数', type: 'number', min: 1, max: 100, step: 1,
      hint: '优先保留最近的片段。私聊取双方对话，群聊只取主人的发言。' },
  ],
  setup(api) {
    const diary = createDiary(api)
    api.command({ name: '主人日记', desc: '查看、设置或关闭本会话的每日聊天日记', sensitive: true, run: diary.command })
    api.on('chat/log', diary.record)
    api.on('config', diary.refresh)
    api.every(30_000, diary.tick, '主人日记')
    api.onDispose(diary.dispose)
  },
}
