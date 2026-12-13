// 测试脚手架：用假 api 驱动 setup，捕获 message / prompt / command / tool。
// 不加载插件源码，也不联网，本地和 CI 都能跑。
import def from '../index.mjs'
import { DEFAULTS } from '../lib/options.mjs'

export function makeHarness(options = {}) {
  const handlers = { message: [], prompt: [] }
  const calls = { onebot: [], replies: [], commands: [] }
  const commands = new Map()
  const rules = []
  const tools = []
  let settings = { ...DEFAULTS, ...(options.settings || {}) }

  const onCall = options.onCall || (() => ({}))

  const api = {
    id: 'forward-reader',
    version: '1.3.0',
    apiVersion: 1,
    on: (event, fn) => { (handlers[event] ||= []).push(fn) },
    settings: () => settings,
    saveSettings: (patch) => { settings = { ...settings, ...patch } },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    core: options.noCore ? undefined : {
      onebot: {
        call: async (action, params, extra) => {
          calls.onebot.push({ action, params, timeoutMs: extra?.timeoutMs })
          return onCall(action, params)
        },
      },
    },
    onebot: async (action, params) => {
      calls.onebot.push({ action, params, fallback: true })
      return onCall(action, params)
    },
    reply: async (msg, text) => { calls.replies.push({ to: msg.chatId, text, replyTo: msg.messageId }) },
    send: async (chatId, text) => { calls.replies.push({ to: chatId, text }) },
    command: (cmd) => {
      commands.set(cmd.name, cmd)
      for (const alias of cmd.aliases || []) commands.set(alias, cmd)
    },
    rule: (fn) => { rules.push(fn) },
    tool: (fn) => { tools.push(fn) },
    defineTool: (tool) => tool,
    isOwner: () => true,
    dir: '/tmp/forward-reader',
    dataDir: () => '/tmp/forward-reader-data',
    setConfig: () => {},
    config: () => ({}),
  }

  def.setup(api)

  return {
    api,
    settings,
    calls,
    def,
    setSettings: (patch) => { settings = { ...settings, ...patch } },
    async message(msg) {
      let value
      for (const fn of handlers.message) value = await fn(msg)
      return value
    },
    async prompt(content, info = {}) {
      let value = content
      for (const fn of handlers.prompt) {
        const next = await fn(value, info)
        if (next !== undefined) value = next
      }
      return value
    },
    async command(name, arg, msg) {
      const cmd = commands.get(name)
      if (!cmd) throw new Error(`没有命令 ${name}`)
      calls.commands.push({ name, arg })
      return cmd.run(arg || '', msg || { chatId: 'private:1', messageId: 'm1' })
    },
    has: (name) => commands.has(name),
    tools: () => tools,
    runTool: async (index, args, chat = { chatId: 'group:9', kind: 'group' }) => tools[index]({ chat, level: 'full', sessionId: 's1' }).execute(args, {}),
    rule: (kind = 'private') => rules.map((fn) => fn(kind, {})).filter(Boolean),
  }
}

export const forwardSeg = (id) => ({ type: 'forward', data: { id } })

export const forwardNode = (name, uid, text, extra = {}) => ({
  sender: { nickname: name, user_id: String(uid), card: extra.card },
  message: typeof text === 'string' ? [{ type: 'text', data: { text } }] : text,
  time: extra.time,
})

export const msgWith = (segments, extra = {}) => ({
  kind: extra.kind || 'group',
  chatId: extra.chatId || 'group:9',
  userId: '10001',
  groupId: '9',
  nickname: '发包人',
  text: '[合并转发]',
  messageId: extra.messageId || 'm1',
  raw: { message: segments },
  forwards: extra.forwards || [],
})
