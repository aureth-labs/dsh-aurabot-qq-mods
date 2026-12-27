// 已装插件清单（installed-plugins）—— 让大肥鱼自己查本机装了哪些插件（Aurabot 模块）。
//
// 需求来自模块心愿单：用户问「给你装的表情包插件还有没有」时，她无法自查。
// 读取的是 Aurabot 运行记录 api.core.modules.status()，不靠猜文件名、不读配置文件、不联网。
// 纯逻辑在 lib/inventory.mjs，接线在这里。

import {
  SCOPES,
  normalizeMaxListed,
  readInstalledModules,
  renderInstalled,
} from './lib/inventory.mjs'

const TOOL_NAME = 'list_installed_modules'
const VERSION = '1.0.0'

const DEFAULTS = {
  enabled: true,
  includeBuiltin: true,
  onlyOwner: true,
  maxListed: 80,
}

export default {
  id: 'installed-plugins',
  name: '已装插件清单',
  version: VERSION,
  api: 1,
  description: '让大肥鱼自己查本机装了哪些插件（Aurabot 模块），以及它们有没有启用、在不在运行。',

  defaults: DEFAULTS,

  settings: [
    { key: 'enabled', label: '启用已装插件清单', type: 'switch', hint: '默认开。关掉后不提供查询工具，/插件 命令也会拒绝' },
    { key: 'includeBuiltin', label: '包含内置模块', type: 'switch', hint: '默认开。关掉后只列另外安装的社区或自写模块，内置模块仍自动排除' },
    { key: 'onlyOwner', label: '只让主人查询', type: 'switch', hint: '默认开。关掉后群友也能让她查清单；/插件 命令始终只给主人用' },
    { key: 'maxListed', label: '最多列出几个', type: 'number', min: 5, max: 200, step: 5, hint: '默认 80。超出的部分会提示还有几个没列出，可以缩小范围或加关键词' },
  ],

  setup(api) {
    const log = api.log

    /** 每次现读，面板里改了设置立刻生效。 */
    function current() {
      const saved = api.settings?.() || {}
      return {
        enabled: saved.enabled !== false,
        includeBuiltin: saved.includeBuiltin !== false,
        onlyOwner: saved.onlyOwner !== false,
        maxListed: normalizeMaxListed(saved.maxListed ?? DEFAULTS.maxListed),
      }
    }

    /** 读一次运行记录并渲染。失败时返回 { ok:false, message }，不抛给聊天层。 */
    function query(options = {}) {
      const config = current()
      const read = readInstalledModules(api)
      if (!read.ok) return read
      return {
        ok: true,
        message: renderInstalled(read.modules, {
          query: options.query,
          scope: options.scope,
          includeBuiltin: config.includeBuiltin,
          maxListed: config.maxListed,
          descLimit: options.descLimit ?? 84,
        }),
      }
    }

    // ---------- 工具：她自己判断什么时候查 ----------
    api.tool(({ chat, sessionId }) => {
      if (chat?.kind === 'system' || !current().enabled) return []
      return api.defineTool({
        name: TOOL_NAME,
        description: '查看 Aurabot 本机已装插件（模块）清单：内置模块、社区安装和自己写的模块，以及是否启用、是否正在运行、有没有报错。别人问「你装了哪些插件/模块」「表情包插件还有没有」「某个功能是哪个插件」时，先调用这个查当前清单再回答，不要凭印象保证。',
        properties: {
          query: { type: 'string', description: '可选关键词，匹配插件 id、名称或说明，例如「表情」「语音」「翻唱」。' },
          scope: { type: 'string', enum: SCOPES, description: '可选范围：all 全部（默认）；installed 只看社区安装或自己写的；running 只看正在运行的；problems 只看已停用、未运行或出错的。' },
        },
        execute: async ({ query: keyword = '', scope = 'all' } = {}) => {
          const config = current()
          if (!config.enabled) return { ok: false, message: '已装插件清单功能现在是关着的。' }
          if (config.onlyOwner) {
            let allOwner = false
            try {
              allOwner = Boolean(api.core?.hub?.turnSendersAllOwner?.(sessionId))
            } catch (error) {
              log.warn?.('已装插件清单：核对主人身份失败：', error?.message || error)
            }
            if (!allOwner) return { ok: false, message: '只有主人可以查看本机已装插件清单。' }
          }
          return query({ query: keyword, scope })
        },
      })
    })

    // ---------- 规则：让她知道可以自查，别凭印象答 ----------
    api.rule(() => {
      if (!current().enabled) return ''
      return [
        `别人问「你装了哪些插件/模块」「某个插件还有没有」「某个功能是哪个插件」时，用 ${TOOL_NAME} 查本机当前清单再回答，别凭印象保证。`,
        '回答时区分内置模块、社区安装和自己写的模块，说清它有没有启用、在不在运行；清单里没有就如实说没看到。这里的插件指 Aurabot 的模块，不是 DSH 插件或别的软件。',
      ].join('\n')
    })

    // ---------- 命令：主人手动查 ----------
    api.command({
      name: '插件',
      aliases: ['插件列表', '已装插件', '已装模块', 'modules'],
      desc: '查看本机已装插件（Aurabot 模块）清单：/插件；/插件 表情 只看关键词匹配的',
      run: async (arg) => {
        const config = current()
        if (!config.enabled) return '已装插件清单是关的'
        const result = query({ query: String(arg || '').trim(), descLimit: 32 })
        return result.message
      },
    })

    log.info?.('已装插件清单已启动：工具 list_installed_modules，命令 /插件')

    return {
      /** 给别的模块或测试用：返回当前清单的渲染文本。 */
      read: (options = {}) => query(options),
    }
  },
}
