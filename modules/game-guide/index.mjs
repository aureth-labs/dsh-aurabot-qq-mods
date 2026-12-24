// 游戏攻略 —— Aurabot QQ 模块入口：只放定义与接线，实现在 lib/ 里。

import { createGuideStore } from './lib/store.mjs'
import { registerCommands, registerTools, ruleFor } from './lib/tools.mjs'
import { readJsonBody } from './lib/http.mjs'

export default {
  id: 'game-guide',
  name: '游戏攻略',
  version: '1.0.0',
  api: 1,
  description: '查游戏任务、送货、菜谱和等级：主人导入攻略文档或数据文件（或配置远程 JSON 地址），她用工具按原文回答，不瞎猜。',
  defaults: {
    enabled: true,
    remoteUrl: '',
    maxResults: 5,
    maxResultChars: 4000,
    allowInGroup: true,
  },
  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉后不提供查询工具，命令也会提示已关闭' },
    {
      key: 'remoteUrl',
      label: '远程数据地址（可选）',
      type: 'text',
      placeholder: 'https://example.com/game-data.json',
      hint: '只 GET 这个地址的 JSON，不上传任何聊天内容或 Cookie。留空就是完全离线，用本地文件/面板导入',
    },
    { key: 'maxResults', label: '默认返回条数', type: 'number', min: 1, max: 10, step: 1, hint: 'game_guide_search 默认最多返回几条（默认 5）' },
    { key: 'maxResultChars', label: '工具返回上限（字）', type: 'number', min: 1000, max: 8000, step: 500, hint: '单次工具结果最多多少字，超了会截断（默认 4000）' },
    { key: 'allowInGroup', label: '群聊可用', type: 'switch', hint: '开启后群友也能查（默认开启）；关掉只在主人私聊可用' },
  ],
  panel: 'panel.js',
  navGroup: 'system',

  setup(api) {
    const store = createGuideStore(api.dataDir(), {
      settings: () => api.settings(),
      log: api.log,
    })

    registerTools(api, store)
    registerCommands(api, store)
    api.rule((kind) => ruleFor(api.settings(), kind))

    const route = (path, handler) => api.route(path, async (req) => {
      try {
        return await handler(req)
      } catch (error) {
        return { ok: false, message: String((error && error.message) || error) }
      }
    }, { access: 'panel' })

    route('/state', async () => ({ ok: true, ...store.stats() }))
    route('/addGuide', async (req) => {
      const body = await readJsonBody(req)
      return store.addGuide(body && body.title, body && (body.text ?? body.content))
    })
    route('/addJson', async (req) => {
      const body = await readJsonBody(req)
      return store.addJson(body && body.name, body && body.content)
    })
    route('/deleteFile', async (req) => {
      const body = await readJsonBody(req)
      return store.deleteFile(body && body.path)
    })
    route('/sync', async () => store.syncRemote())

    return {
      search: (query, options) => store.search(query, options),
      get: (key) => store.get(key),
      sync: () => store.syncRemote(),
      stats: () => store.stats(),
    }
  },
}
