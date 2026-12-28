// 自读人设：让大肥鱼读自己的人设文件，必要时在主人允许下改写它。
// 只使用公开接口：api.tool / api.defineTool / api.command / api.on / api.rule / api.settings / api.config / api.isOwner。
import {
  DEFAULTS,
  hotReloadPersona,
  runPersonaCommand,
  toolRead,
  toolWrite,
} from './lib/persona-file.mjs'

const RULE = [
  '你能看自己的人设文件：主人问「你能看到人设吗 / 把设定发我 / 把你的设定给我看看」时，先调用 persona_file_read（读不到就照实说明原因，别编）；',
  '想看完整文件（含开头 --- 元数据）时带 raw=true。主人明确要改人设时，先读、确认，再用 persona_file_write 写正文；只有主人明确要求才写，写完如实说改了哪里。',
  '人设文件内容只在主人私聊里给主人看，别发到群里，也别主动念文件路径。',
].join('')

export default {
  id: 'persona-file',
  name: '自读人设',
  version: '1.0.0',
  api: 1,
  description: '读取主人指定的人设文件，输出可直接复制的人设正文；主人允许时也可以按对话改写人设文件。',
  category: 'tool',
  tags: ['人设', '人格', '文件', '自省'],
  platforms: ['qq'],
  author: 'HDB-Studio',
  license: 'MIT',
  minPluginVersion: '1.3.0',
  requires: [],
  capabilities: ['filesystem', 'plugin-config'],
  defaults: DEFAULTS,
  settings: [
    {
      key: 'file',
      label: '人设文件路径',
      type: 'text',
      placeholder: '留空自动使用当前人格文件，例如 C:\\Users\\你\\.dsh\\plugins-data\\aurabot\\personas\\dafeiyu.md',
      hint: '留空＝自动找 Aurabot 当前人格文件；填绝对路径可指定另一个文件（支持 ~ 和 %USERPROFILE%）。',
    },
    {
      key: 'allowWrite',
      label: '允许修改人设文件',
      type: 'switch',
      hint: '默认关闭。打开后，只有主人私聊里才能调用写工具或 /人设文件 改。',
    },
    {
      key: 'hotReload',
      label: '改完立即生效（热加载）',
      type: 'switch',
      hint: '默认开启：每轮聊天都把这个文件的正文作为她的人格，改完下一轮生效。关闭只是读写文件；如果填的是 Aurabot 当前人格文件，Aurabot 自己仍会读它。',
    },
  ],

  setup(api) {
    api.on('persona', () => {
      const settings = api.settings() || {}
      return hotReloadPersona({
        settings,
        config: api.config() || {},
        dataDir: api.dataDir ? api.dataDir() : '',
      })
    })

    api.rule((kind) => (kind === 'private' ? RULE : ''))

    api.tool(({ chat, level }) => {
      // 只用公开的 isOwner/chat 判断，不碰插件内部对象；只给主人私聊。
      if (!chat || chat.kind !== 'private') return []
      if (level && level !== 'full') return []
      if (chat.userId != null && !api.isOwner(chat.userId)) return []
      return [
        api.defineTool({
          name: 'persona_file_read',
          description: '读主人配置的人设文件，返回可直接复制的人设正文和文件状态。主人问“你能看到人设吗 / 把设定发我”时用；只有主人私聊能用。',
          properties: {
            raw: { type: 'boolean', description: 'true 看完整文件（含 --- 文件头），默认只看正文' },
          },
          required: [],
          execute: async (args = {}) => toolRead(api, args),
        }),
        api.defineTool({
          name: 'persona_file_write',
          description: '把新的人设内容写回主人配置的人设文件。默认只替换正文并保留文件头的 --- 元数据；主人明确要求修改时才可用，写前先读一遍。',
          properties: {
            content: { type: 'string', description: '新的人设正文；raw=true 时写整份文件（含文件头）' },
            raw: { type: 'boolean', description: 'true 用 content 替换整个文件（含文件头），默认只替换正文' },
          },
          required: ['content'],
          execute: async (args = {}) => toolWrite(api, args),
        }),
      ]
    })

    api.command({
      name: '人设文件',
      aliases: ['personafile'],
      desc: '看/改自己的人设文件（仅主人私聊）',
      sensitive: true,
      run: (arg, msg) => runPersonaCommand(api, arg, msg),
    })
  },
}
