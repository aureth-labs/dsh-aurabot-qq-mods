import {
  DEFAULT_LIMIT,
  HELP_TEXT,
  MAX_TEXT_LENGTH,
  buildMemoryEntry,
  formatList,
  parseCommand,
  validateEventText,
} from './lib/important.mjs'

const RULE = '你有一个「重要事件」永久记忆工具：主人说某件事很重要、要长期记住、下次别忘，或者明确让你把某事写进重要事件时，用 important_event_add 记下；普通琐事不用记。工具返回成功之前，不要说已经记住了。想核对以前记过什么时用 important_event_list。主人也可以在私聊发「重要事件 记 …」或「重要事件 列表」。'

function maxCharsOf(settings) {
  const n = Math.trunc(Number(settings?.maxChars))
  if (!Number.isFinite(n)) return MAX_TEXT_LENGTH
  return Math.max(20, Math.min(MAX_TEXT_LENGTH, n))
}

function addImportant(api, { text, userId, userName, chatId }) {
  const validated = validateEventText(text, { maxChars: maxCharsOf(api.settings()) })
  if (!validated.ok) return { ok: false, message: validated.message }
  const memory = api.use('memory')
  if (!memory || typeof memory.add !== 'function') {
    return { ok: false, message: '记忆模块没开着，这条暂时记不进去。' }
  }
  let result
  try {
    result = memory.add(buildMemoryEntry({
      text: validated.text,
      userId,
      userName,
      chatId,
    }))
  } catch (error) {
    api.log?.warn?.('important-events: 写记忆失败', error)
    return { ok: false, message: '写记忆的时候出了点岔子，这条没记上。' }
  }
  if (!result || result.ok === false) {
    return { ok: false, message: result?.message || '这条没记上。' }
  }
  return { ok: true, message: `已记进重要事件永久记忆：${validated.text}` }
}

function listImportant(api, { userId, limit = DEFAULT_LIMIT }) {
  const memory = api.use('memory')
  if (!memory || typeof memory.list !== 'function') {
    return { ok: false, message: '记忆模块没开着，现在翻不了。' }
  }
  try {
    return {
      ok: true,
      message: formatList(memory.list(''), { userId, limit }),
    }
  } catch (error) {
    api.log?.warn?.('important-events: 读记忆失败', error)
    return { ok: false, message: '翻记忆的时候出了点岔子。' }
  }
}

export default {
  id: 'important-events',
  name: '重要事件',
  version: '1.0.0',
  api: 1,
  description: '把重要的事写进永久记忆，随时能翻出来；提供工具和主人命令。',
  defaults: { enabled: true, maxChars: MAX_TEXT_LENGTH },
  settings: [
    {
      key: 'enabled',
      label: '启用重要事件',
      type: 'switch',
      hint: '关掉后不提供工具和命令，也不往提示里加规则；已经记下的内容还在记忆里。',
    },
    {
      key: 'maxChars',
      label: '每条最多字数',
      type: 'number',
      min: 20,
      max: MAX_TEXT_LENGTH,
      step: 10,
      hint: '记忆模块单条上限是 200 字；超过这里设置的字数会被拒绝，不会偷偷截断。默认 200。',
    },
  ],
  setup(api) {
    api.rule((kind) => {
      if (!api.settings().enabled) return undefined
      return kind === 'private' ? RULE : undefined
    })

    api.tool(({ chat, level }) => {
      if (!api.settings().enabled) return []
      if (level !== 'full' || chat?.kind !== 'private') return []
      const userId = String(chat.userId || '')
      const chatId = String(chat.chatId || '')
      return [
        api.defineTool({
          name: 'important_event_add',
          description: '把一件事写进永久记忆「重要事件」。只在主人明确说这事很重要、要长期记住、下次别忘，或要求记进重要事件时用；普通闲聊和琐事不要用。',
          properties: {
            text: {
              type: 'string',
              description: `要永久记住的那件事，一句话说清楚，最多 ${maxCharsOf(api.settings())} 字。`,
            },
          },
          required: ['text'],
          execute: async ({ text }) => addImportant(api, { text, userId, userName: '主人', chatId }),
        }),
        api.defineTool({
          name: 'important_event_list',
          description: '列出主人以前记进永久记忆「重要事件」的条目。主人问起以前记过什么、要核对有没有记上时用。',
          properties: {
            limit: {
              type: 'number',
              description: '最多列几条，默认 20，最多 100。',
            },
          },
          execute: async ({ limit }) => listImportant(api, {
            userId,
            limit: Number.isFinite(Number(limit)) ? Number(limit) : DEFAULT_LIMIT,
          }),
        }),
      ]
    })

    api.command({
      name: '重要事件',
      aliases: ['重要事件记录'],
      desc: '记下或翻出永久的重要事件：重要事件 记 <内容> / 重要事件 列表 [条数]',
      sensitive: true,
      run: async (arg, msg) => {
        if (!api.settings().enabled) return '重要事件模块关着，去面板打开再用。'
        const chatId = String(msg?.chatId || '')
        if (!chatId.startsWith('private:')) return '重要事件只在主人私聊里记，群里不展开。'
        const userId = String(msg?.userId || '')
        const parsed = parseCommand(arg)
        if (parsed.action === 'help') return HELP_TEXT
        if (parsed.action === 'list') {
          return listImportant(api, { userId, limit: parsed.limit }).message
        }
        return addImportant(api, {
          text: parsed.text,
          userId,
          userName: String(msg?.nickname || '主人'),
          chatId,
        }).message
      },
    })
  },
}
