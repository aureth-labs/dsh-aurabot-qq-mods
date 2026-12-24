// 工具、命令与规则接线：index.mjs 只调用这里的 register* 函数。

import { typeLabel } from './format.mjs'

/** 注册查询工具（群聊/私聊按设置开放；系统会话不开放）。 */
export function registerTools(api, store) {
  api.tool((where) => {
    const s = api.settings() || {}
    if (s.enabled === false) return []
    const chat = where && where.chat
    const level = where && where.level
    if (!chat || chat.kind === 'system' || level === 'chat') return []
    if (chat.kind === 'group' && s.allowInGroup === false) return []

    const tools = [
      api.defineTool({
        name: 'game_guide_search',
        description: '查游戏攻略库：任务在哪接、要送什么货、菜谱怎么做、厨艺/钓鱼等级在哪看、攻略文档。有人问游戏里的任务/送货/菜谱/等级时先用它查；照着返回的条目原文回答，查不到就直说攻略库里没有，别编。',
        properties: {
          query: { type: 'string', description: '要查的内容，例如「云穹港 送货任务 在哪接」「菜谱 春日宴」' },
          kind: { type: 'string', description: '可选：只看某一类——task 任务 / recipe 菜谱 / level 等级 / guide 攻略；不填就是全部' },
        },
        required: ['query'],
        execute: async ({ query, kind }) => {
          const r = store.search(String(query ?? ''), { kind: String(kind ?? '').trim() })
          return r.ok ? { ok: true, message: r.message } : { ok: false, message: r.message || '查询失败' }
        },
      }),
      api.defineTool({
        name: 'game_guide_get',
        description: '按 id 或名称取游戏攻略库某一条的完整内容。id 从 game_guide_search 的结果里拿。',
        properties: {
          id: { type: 'string', description: '搜索结果里的条目 id' },
          name: { type: 'string', description: '或者条目的名称/别名（精确匹配）' },
        },
        execute: async ({ id, name }) => {
          const key = String(id ?? name ?? '').trim()
          if (!key) return { ok: false, message: '要传 id 或 name' }
          const r = store.get(key)
          return r.ok ? { ok: true, message: r.message } : { ok: false, message: r.message || '找不到这一条' }
        },
      }),
    ]

    if (level === 'full') {
      tools.push(api.defineTool({
        name: 'game_guide_sync',
        description: '从模块设置里填的远程 JSON 地址同步游戏攻略数据（仅主人私聊可用；只下载 JSON，不上传任何内容）。',
        properties: {},
        execute: async () => {
          const r = await store.syncRemote()
          return r.ok ? { ok: true, message: r.message } : { ok: false, message: r.message || '同步失败' }
        },
      }))
    }
    return tools
  })
}

/** 注册主人命令（默认仅主人可用）。 */
export function registerCommands(api, store) {
  api.command({
    name: '攻略同步',
    desc: '从设置里的远程地址同步主人配置的游戏攻略数据（仅主人）',
    run: async () => {
      const s = api.settings() || {}
      if (s.enabled === false) return '游戏攻略模块已关闭。'
      const r = await store.syncRemote()
      return r.ok ? r.message : `同步失败：${r.message}`
    },
  })
  api.command({
    name: '攻略状态',
    desc: '查看游戏攻略库收录了多少条数据、数据目录和远程地址（仅主人）',
    run: async () => {
      const st = store.stats()
      const parts = Object.entries(st.byType).map(([key, count]) => `${typeLabel(key)} ${count}`).join('、') || '还没有导入任何数据'
      const lines = [
        `游戏攻略库：共 ${st.entries} 条（${parts}）`,
        `文件 ${st.files.length} 个；数据目录：${st.dataDir}`,
      ]
      if (st.remoteUrl) {
        lines.push(`远程地址：${st.remoteUrl}${st.lastSync ? `（上次同步 ${st.lastSync}）` : '（还没同步过）'}`)
      } else {
        lines.push('远程地址：未配置（可直接在面板粘贴攻略或导入 JSON）')
      }
      return lines.join('\n')
    },
  })
}

/** 给她的规则（每轮按当前设置拼接）。 */
export function ruleFor(settings, kind) {
  const s = settings || {}
  if (s.enabled === false) return ''
  if (kind === 'social' && s.allowInGroup === false) return ''
  return '你会查游戏攻略库（主人导入的任务/送货/菜谱/等级/攻略文档，以原文为准）。群里或私聊有人问游戏里的任务在哪接、送什么货、菜谱怎么做、厨艺/钓鱼等级在哪看时，先调用 game_guide_search 查；有结果就照着返回条目的原文回答（说清是哪一条），不要把没写的编出来；没查到就直说攻略库里没有、请主人补齐。要某条的完整内容或原话时用 game_guide_get（传搜索结果里的 id，返回里会带来源文件）。'
}
