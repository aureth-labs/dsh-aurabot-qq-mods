import { RULE, HINT, shouldHint } from './lib/intent.mjs'

export default {
  id: 'sticker-intent',
  name: '表情意图',
  version: '1.0.0',
  api: 1,
  description: '表情是表达情绪，不是收藏指令；收不收由她自己按兴趣挑，不用汇报',
  defaults: { enabled: true, extraWords: '' },
  settings: [
    { key: 'enabled', label: '开启', type: 'switch', hint: '关掉后不加规则，也不在带图消息前加提醒' },
    {
      key: 'extraWords',
      label: '额外的收藏触发词',
      type: 'text',
      hint: '空格分隔；消息里出现这些词就当作用户明确要收藏，不再加提醒',
      placeholder: '例如：给我留着 放进表情库',
    },
  ],
  setup(api) {
    // 补一条规则：表情/图片默认是情绪表达，不是收藏指令
    api.rule((kind) => {
      if (!api.settings().enabled) return undefined
      if (kind !== 'private' && kind !== 'social') return undefined
      return RULE
    })

    // 这一轮带图、又没明确说要收藏：在交给她的内容后面附一句提醒
    api.on('prompt', (content, info) => {
      const settings = api.settings()
      const queryText = info?.queryText || ''
      if (!shouldHint(content, queryText, settings)) return undefined
      return [...content, { type: 'text', text: HINT }]
    })
  },
}
