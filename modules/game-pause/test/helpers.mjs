export const NOW = 1700000000000

export function makeMessage(overrides = {}) {
  return {
    kind: 'private',
    chatId: 'private:10001',
    userId: '10001',
    nickname: '主人',
    role: '',
    text: '',
    messageId: 'm1',
    ...overrides,
  }
}

export function makeFakeApi(plugin, options = {}) {
  const handlers = new Map()
  const commandDefs = []
  const rules = []
  const replies = []
  const sentTexts = []
  const logs = []
  const calls = []
  let stored = { ...(options.saved || {}) }
  const ownerQQ = String(options.ownerQQ ?? '10001')
  let runCommand = options.runCommand || (async () => ({
    ok: true,
    code: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
  }))

  const api = {
    settings: () => ({ ...plugin.defaults, ...stored }),
    saveSettings: (patch) => {
      stored = { ...stored, ...patch }
      return { ...plugin.defaults, ...stored }
    },
    config: () => ({ ownerQQ, ...(options.config || {}) }),
    isOwner: options.isOwner || ((id) => String(id) === ownerQQ),
    on: (event, fn) => {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
    command: (def) => {
      commandDefs.push(def)
      return () => {
        const index = commandDefs.indexOf(def)
        if (index >= 0) commandDefs.splice(index, 1)
      }
    },
    rule: (fn) => {
      rules.push(fn)
      return () => {
        const index = rules.indexOf(fn)
        if (index >= 0) rules.splice(index, 1)
      }
    },
    reply: async (msg, text) => {
      replies.push({ msg, text })
      if (options.replyError) throw options.replyError
    },
    sendText: async (chatId, text) => {
      sentTexts.push({ chatId, text })
    },
    log: {
      info: (...args) => logs.push(['info', args.join(' ')]),
      warn: (...args) => logs.push(['warn', args.join(' ')]),
      error: (...args) => logs.push(['error', args.join(' ')]),
      debug: (...args) => logs.push(['debug', args.join(' ')]),
    },
    __gamePauseTestHooks: {
      runCommand: async (parsed, opts) => {
        calls.push({ parsed, opts })
        return runCommand(parsed, opts)
      },
      now: options.now || (() => NOW),
    },
  }

  return {
    api,
    calls,
    handlers,
    commandDefs,
    rules,
    replies,
    sentTexts,
    logs,
    get stored() {
      return stored
    },
    findCommand: (name) => commandDefs.find((def) => def.name === name || (def.aliases || []).includes(name)),
    getMessageHandler: () => handlers.get('message'),
    getRule: () => rules[0],
    setRunCommand: (fn) => {
      runCommand = fn
    },
  }
}
