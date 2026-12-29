// 人格卡自写（persona-autowrite）—— 主人绑定一份 Markdown 人格卡，并授权她改写。
//
// 和仓库里已有的 persona-edit / persona-lab 不同：
//   · 不读取 Aurabot 的内部人格对象，不依赖内置插件的 persona 接口；
//   · 面向任意插件的 Markdown 人格卡文件，由主人填绝对路径、填写所属插件；
//   · 光填设置还不够，主人必须在 QQ 主人私聊里发 /人格卡 确认，工具才会出现；
//   · 工具只挂在主人私聊（tool 生成函数里 level === full 且 chat.kind === private）；
//   · 每次写入前自动逐字节备份，默认保护【绝对禁止】段，frontmatter 不做改动。
//
// 文本逻辑在 lib/persona-text.mjs，文件/备份/确认逻辑在 lib/card-store.mjs；
// 这里只放模块定义、设置、工具/规则/命令接线。没有网络、没有子进程、没有动态代码。

import { createCardStore } from './lib/card-store.mjs'

const VERSION = '1.0.0'
const TOOL_NAME = 'persona_card_file'

const DEFAULTS = {
  enabled: false,
  allowWrite: false,
  ownerPlugin: '',
  personaFile: '',
  protectHeadings: '绝对禁止',
  backupKeep: 20,
}

const HELP = [
  '人格卡自写用法：',
  '/人格卡 状态 —— 看绑定、确认、开关和备份情况',
  '/人格卡 确认 —— 确认当前设置里的所属插件和文件路径（之后工具才会出现）',
  '/人格卡 撤销 —— 恢复这张卡最近一份自动备份',
  '',
  '先在模块设置里填「所属插件」「人格卡文件路径」，打开启用开关；要让她改，再打开写入开关。改过所属插件或路径后要重新 /人格卡 确认。',
].join('\n')

export default {
  id: 'persona-autowrite',
  name: '人格卡自写',
  version: VERSION,
  api: 1,
  description: '主人绑定一份 Markdown 人格卡并确认后，让她能在主人私聊里读、改、重写它；写入前自动备份，默认保护【绝对禁止】段。',

  defaults: DEFAULTS,

  settings: [
    { key: 'enabled', label: '启用「人格卡自写」', type: 'switch', hint: '默认关。打开后，只有在主人私聊里、路径已确认且文件可读时才会给她工具。' },
    { key: 'allowWrite', label: '允许她改人格卡', type: 'switch', hint: '默认关（只读）。打开后她可用 patch / replace / append 改正文；每次写入前自动备份。关闭时只能 read。' },
    { key: 'ownerPlugin', label: '所属插件', type: 'text', hint: '必填。这张人格卡属于哪个插件，例如 aurabot。只作归属确认和展示；改动后需要重新 /人格卡 确认。' },
    { key: 'personaFile', label: '人格卡文件路径', type: 'text', hint: '必填。指向一份 .md / .markdown 人格卡的绝对路径。只读写这一个文件；改动后需要重新 /人格卡 确认。' },
    { key: 'protectHeadings', label: '受保护的标题关键词', type: 'text', hint: '默认“绝对禁止”。正文里标题含这些词的段落不能被修改、删除、移动或新增同名段；多个关键词用逗号/换行分隔，留空表示不保护。' },
    { key: 'backupKeep', label: '备份保留份数', type: 'number', min: 1, max: 100, hint: '默认 20。每次写入前备份，最多保留最近这么多份；/人格卡 撤销 会恢复最近一份。' },
  ],

  setup(api) {
    const log = api.log
    const store = createCardStore({
      dataDir: (...parts) => api.dataDir(...parts),
      getSettings: () => api.settings() || {},
      getConfig: () => {
        try { return api.config() || {} } catch { return {} }
      },
      log,
      now: () => Date.now(),
    })

    function safeStatus() {
      try { return store.status() } catch (error) {
        log?.warn?.('人格卡自写：读状态失败：', error?.message || error)
        return {
          enabled: false, allowWrite: false, ownerPlugin: '', fileName: '', fileConfigured: false, fileExists: false,
          confirmed: false, reason: String(error?.message || error), protectedHeadings: DEFAULTS.protectHeadings,
          protectedKeywords: ['绝对禁止'], backupKeep: DEFAULTS.backupKeep, backups: 0, dryRun: false,
        }
      }
    }

    function statusText() {
      const s = safeStatus()
      const onOff = (v) => (v ? '开' : '关')
      const lines = [
        `人格卡自写：${onOff(s.enabled)}`,
        `所属插件：${s.ownerPlugin || '（还没填）'}`,
        `绑定文件：${s.fileName || '（还没填）'}`,
        `路径已确认：${s.confirmed ? '是' : '否'}`,
        `允许写入：${onOff(s.allowWrite)}`,
        `保护标题：${s.protectedHeadings ? s.protectedHeadings : '（不保护）'}`,
        `备份：${s.backups} 份（保留最近 ${s.backupKeep} 份）`,
      ]
      if (s.reason) lines.push(`提示：${s.reason}`)
      if (s.dryRun) lines.push('当前是 Aurabot 试运行：工具写入只做预演，不会落盘。')
      return lines.join('\n')
    }

    // ---------- 规则：只让主人私聊里的她知道有这个工具 ----------
    api.rule((kind) => {
      if (kind !== 'private') return ''
      let s
      try { s = store.status() } catch { return '' }
      if (!s.enabled || !s.confirmed) return ''
      const file = s.fileName || '主人绑定的人格卡'
      if (!s.allowWrite) {
        return `主人已经绑定并确认了「${s.ownerPlugin}」的人格卡文件（${file}），但写入开关现在关着。你只能用 ${TOOL_NAME} 的 action=read 看它；不要说自己已经改过。`
      }
      const protect = s.protectedHeadings
        ? `标题含「${s.protectedHeadings}」的段落不能改、删、移动或新增同名段`
        : '当前设置没有保护标题'
      return `主人已经确认，把「${s.ownerPlugin}」的人格卡文件（${file}）交给你自己保管：需要时可以先用 ${TOOL_NAME} 的 action=read 读正文，再用 patch（替换唯一一处 oldText）/ replace（重写整张正文）/ append（追加到末尾）改。每次写入前都会自动备份；${protect}；卡头的 name/tags 和 frontmatter 由程序保留。改之前先 read，别凭印象猜原文。这是你只在主人私聊里才能做的事，不要在群里或对别人提起这件事或透露卡的内容。`
    })

    // ---------- 工具：只挂在主人私聊（level=full 且 private） ----------
    api.tool(({ chat, level } = {}) => {
      try {
        if (level !== 'full' || chat?.kind !== 'private') return []
        const av = store.availability({ forWrite: false })
        if (!av.ok) return []
        const cfg = av.cfg
        const file = cfg.personaFile ? cfg.personaFile.split(/[\\/]/).pop() : '人格卡'
        const writeMode = cfg.allowWrite
          ? '写入开关开着：可以用 patch / replace / append 改正文，每次写入前自动备份。'
          : '写入开关关着：目前只能 action=read，其他动作会被拒绝。'
        return [api.defineTool({
          name: TOOL_NAME,
          description: `读或改主人绑定并确认过的人格卡文件（所属插件：${cfg.ownerPlugin}；文件：${file}）。action=read 读取当前正文；action=patch 用 oldText/newText 替换正文里唯一一处；action=replace 用 body 重写整张正文；action=append 用 text 追加到正文末尾。frontmatter 不改；标题含受保护关键词的段落不能改。${writeMode}`,
          properties: {
            action: { type: 'string', enum: ['read', 'patch', 'replace', 'append'], description: 'read / patch / replace / append' },
            oldText: { type: 'string', description: 'patch：要替换的原文，必须在正文中恰好出现一次，且不能改受保护段落' },
            newText: { type: 'string', description: 'patch：替换后的文字（可为空串，表示删除）' },
            body: { type: 'string', description: 'replace：整张人格卡的新正文（不含 frontmatter；受保护段落若省略会自动补回，若改坏会被拒绝）' },
            text: { type: 'string', description: 'append：追加到正文末尾的文字（不能新增受保护标题）' },
          },
          required: ['action'],
          async execute(args = {}) {
            const action = String(args?.action || 'read').trim().toLowerCase()
            if (action === 'read') {
              const r = store.readCard()
              if (!r.ok) return { ok: false, message: r.message }
              return {
                ok: true,
                message: `人格卡「${r.ownerPlugin}」· ${r.fileName} 当前正文（${r.chars} 字）：\n\n${r.body}`,
                chars: r.chars,
              }
            }
            if (!['patch', 'replace', 'append'].includes(action)) {
              return { ok: false, message: 'action 只能是 read / patch / replace / append' }
            }
            const r = store.edit({
              action,
              oldText: args?.oldText,
              newText: args?.newText,
              body: args?.body,
              text: args?.text,
            })
            if (!r.ok) return { ok: false, message: r.message }
            return { ok: true, message: `${r.message} 下次编辑前请先 read 确认当前正文。`, simulated: r.simulated }
          },
        })]
      } catch (error) {
        log?.warn?.('人格卡自写：生成工具失败：', error?.message || error)
        return []
      }
    })

    // ---------- 主人命令：默认仅主人可用；不暴露完整路径 ----------
    api.command({
      name: '人格卡',
      aliases: ['persona-card', 'persona-autowrite'],
      desc: '人格卡自写：/人格卡 状态｜确认｜撤销，/人格卡 帮助',
      run: async (arg, msg) => {
        const raw = String(arg || '').trim()
        const verb = (raw.split(/\s+/)[0] || '').toLowerCase()
        if (!verb || ['状态', 'status'].includes(verb)) return statusText()
        if (['确认', 'confirm', '绑定', 'bind'].includes(verb)) {
          const r = store.confirm(msg?.userId || '')
          if (r.ok) log?.info?.(`人格卡自写：主人确认了 ${safeStatus().ownerPlugin} 的绑定`)
          return r.message
        }
        if (['撤销', 'undo', '恢复', 'restore'].includes(verb)) {
          const r = store.undoLatest()
          if (r.ok) log?.info?.('人格卡自写：主人从最近备份恢复了人格卡')
          return r.message
        }
        if (['帮助', 'help'].includes(verb)) return HELP
        return HELP
      },
    })

    const initial = safeStatus()
    log?.info?.(`人格卡自写已启动：${initial.enabled ? '已启用' : '未启用'}，${initial.confirmed ? `已确认「${initial.ownerPlugin}」` : '等待主人绑定确认'}`)

    return {
      status: () => safeStatus(),
    }
  },
}
