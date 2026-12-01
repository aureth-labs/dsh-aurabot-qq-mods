// index.mjs —— 开程序（app-launcher）入口（装配层）
// 作用：按主人写在面板里的白名单启动/关闭本机程序。AI 只能按「别名」选中某一行，
//       可执行文件路径、固定参数、工作目录全部来自那段文本；不能传命令行、不能拼参数。
// 契约：export default { id, name, version, api, defaults, settings, setup(api) }
//   导出的对象（api.use('app-launcher') 拿到）：{ list(), start(alias), stop(alias), confirm(id) }
//
// 安全模型（默认关，仅主人私聊）：
//   · 总开关默认关；关着时工具和命令都只回一句提示，不碰任何进程；
//   · 命令只认 api.isOwner；AI 工具只在「主人私聊」的轮次里挂出来（level=full && chat.kind=private），
//     执行前再核一次当前聊天是不是主人，群里/别人的会话拿不到这只手；
//   · 白名单解析阶段拒绝 .bat/.cmd、命令行解释器和系统工具（见 lib/programs.mjs）；
//   · 启动是安全的（不丢数据），关闭要一次确认：先返回一个确认码，下一轮带 confirm 才真关；
//   · 全程限速（默认 60 次/分钟），每次操作写日志到 dataDir/logs/。

import { existsSync } from 'node:fs'
import { EXAMPLE, describeList, findEntry, imagesOf, parseAllowList } from './lib/programs.mjs'
import { runningMap, startProgram, stopProgram } from './lib/runner.mjs'
import { createStore } from './lib/store.mjs'

const CONFIRM_TTL_MS = 5 * 60_000

const DEFAULTS = {
  enabled: false,
  programs: EXAMPLE,
  confirmStop: true,
  rateLimit: 60,
}

export default {
  id: 'app-launcher',
  name: '开程序',
  version: '1.0.0',
  api: 1,
  description: '按主人配置的白名单启动/关闭本机程序（微信、游戏、播放器……）：可执行文件、固定参数、工作目录全部写死在白名单里，AI 只能按别名点开点关，不能拼命令行；默认仅主人私聊可用，关程序前要一次确认。',
  defaults: DEFAULTS,
  settings: [
    { key: 'enabled', label: '总开关', type: 'switch', hint: '默认关。关着时命令和 AI 工具都不落地，只回一句提示' },
    {
      key: 'programs',
      label: '程序白名单（一行一个：别名 = "C:\\完整\\路径.exe" 可选固定参数）',
      type: 'textarea',
      hint: '路径要写完整并加双引号；只支持 .exe（.bat/.cmd 和 cmd/powershell/node/python 这类解释器会被拒绝）。别名就是你对它说话时用的名字，不能带空格',
      placeholder: EXAMPLE,
    },
    { key: 'confirmStop', label: '关程序前要确认', type: 'switch', hint: '默认开。开着时先说一遍要关哪个，确认之后才真的结束进程（防止误关未保存的东西）' },
    { key: 'rateLimit', label: '每分钟最多操作几次（0 = 不限）', type: 'number', hint: '默认 60。防止 AI 反复拉起/杀掉同一个程序' },
  ],

  setup(api) {
    const store = createStore(api.dataDir())
    // 测试钩子（照 pet/phone/windows-ops 的 api.__xxxTestHooks 模式）：注入假 runner，
    // 测试就不会真去 tasklist / taskkill——CI 跑在 ubuntu 上，真调这两个只会是 ENOENT。
    const hooks = api.__appLauncherTestHooks || {}
    const runner = {
      runningMap: hooks.runningMap || runningMap,
      startProgram: hooks.startProgram || startProgram,
      stopProgram: hooks.stopProgram || stopProgram,
    }
    const fileExists = hooks.exists || ((p) => existsSync(p))
    const pending = new Map() // 确认码 → { alias, image, at }
    const stamps = [] // 限速滑动窗口
    let cache = { text: null, parsed: { entries: [], errors: [], warnings: [] } }

    const settings = () => ({ ...DEFAULTS, ...(api.settings() || {}) })

    /** 白名单解析结果（按文本缓存，面板改完立刻重新解析）。 */
    function parse() {
      const text = String(settings().programs ?? '')
      if (cache.text !== text) cache = { text, parsed: parseAllowList(text, { exists: fileExists }) }
      return cache.parsed
    }

    function allowRate() {
      const limit = Number(settings().rateLimit)
      const max = Number.isFinite(limit) && limit > 0 ? limit : 0
      const now = Date.now()
      while (stamps.length && now - stamps[0] >= 60_000) stamps.shift()
      if (max && stamps.length >= max) return false
      stamps.push(now)
      return true
    }

    const offMsg = () => ({ ok: false, message: '「开程序」总开关没开：先到面板打开「总开关」，再让我开/关程序。' })
    const rateMsg = () => ({ ok: false, message: `操作太频繁：每分钟上限 ${settings().rateLimit} 次，等一下再来。` })

    /** 别名 → 白名单条目；找不到时给出能用的别名清单。 */
    function resolve(name) {
      const { entries } = parse()
      const entry = findEntry(entries, name)
      if (entry) return { entry }
      const names = entries.map((e) => e.alias)
      return {
        error: names.length
          ? `白名单里没有「${String(name || '').trim()}」。能开的是：${names.join('、')}`
          : '白名单还是空的：先到面板里按「别名 = "C:\\完整\\路径.exe"」一行写一个。',
      }
    }

    async function listResult() {
      const { entries, errors, warnings } = parse()
      const map = await runner.runningMap(imagesOf(entries))
      const lines = [describeList(entries, new Set(Object.keys(map)))]
      if (warnings.length) lines.push('', '要注意：', ...warnings.map((w) => `· ${w}`))
      if (errors.length) lines.push('', '这些行没生效，改一下：', ...errors.map((e) => `· ${e}`))
      return { ok: true, message: lines.join('\n'), entries: entries.map((e) => ({ alias: e.alias, exe: e.exe, args: e.args, pids: map[e.image] || [] })) }
    }

    async function start(alias) {
      const s = settings()
      if (!s.enabled) return offMsg()
      const { entry, error } = resolve(alias)
      if (error) return { ok: false, message: error }
      if (entry.missing) return { ok: false, message: `「${entry.alias}」的 exe 不在这个位置：${entry.exe}（面板里改一下路径）` }
      if (!allowRate()) return rateMsg()
      const r = runner.startProgram(entry, { onError: (e) => store.log('error', `${entry.alias} 启动失败：${e.message}`) })
      if (!r.ok) { store.log('error', `${entry.alias}：${r.message}`); return r }
      store.remember(entry.alias, r.pid, 'command')
      store.log('info', `启动「${entry.alias}」（pid ${r.pid}）`)
      return { ok: true, pid: r.pid, alias: entry.alias, message: `已启动「${entry.alias}」（pid ${r.pid}）` }
    }

    async function stopNow(entry) {
      if (!allowRate()) return rateMsg()
      const r = await runner.stopProgram(entry.image)
      if (!r.ok) { store.log('error', `${entry.alias}：${r.message}`); return r }
      store.forget(entry.alias)
      store.log('info', `关闭「${entry.alias}」（${entry.image}）`)
      return {
        ok: true,
        alias: entry.alias,
        message: r.alreadyClosed ? `「${entry.alias}」本来就没在运行` : `已关闭「${entry.alias}」`,
      }
    }

    /** 关闭请求：默认只发一个确认码，等主人点头再真关。 */
    async function stop(alias) {
      const s = settings()
      if (!s.enabled) return offMsg()
      const { entry, error } = resolve(alias)
      if (error) return { ok: false, message: error }
      if (s.confirmStop === false) return stopNow(entry)
      const now = Date.now()
      for (const [id, item] of pending) if (now - item.at > CONFIRM_TTL_MS) pending.delete(id)
      const id = String(Math.floor(1000 + Math.random() * 9000))
      pending.set(id, { alias: entry.alias, image: entry.image, at: now })
      return {
        ok: false,
        needConfirm: true,
        id,
        alias: entry.alias,
        message: `要关「${entry.alias}」得先确认一下（怕有没保存的东西）。主人回「确认 ${id}」或者再让我关一次，我就关。`,
      }
    }

    /** 确认码核销。id 是我们自己发的 4 位数，猜不中就没法绕过确认。 */
    async function confirm(id, alias = '') {
      if (!settings().enabled) return offMsg()
      const key = String(id ?? '').trim()
      if (!key) {
        const only = [...pending.keys()]
        if (only.length !== 1) return { ok: false, message: only.length ? `有 ${only.length} 个待确认，说清楚是哪个：${only.join('、')}` : '没有待确认的操作。' }
        return confirm(only[0], alias)
      }
      const item = pending.get(key)
      if (!item) return { ok: false, message: `确认码「${key}」不对，或者已经过期了（5 分钟内有效）。要关的话我重新发一次。` }
      pending.delete(key)
      if (Date.now() - item.at > CONFIRM_TTL_MS) {
        return { ok: false, message: `确认码「${key}」已经过期了（5 分钟内有效）。要关的话我重新发一次。` }
      }
      if (alias && findEntry(parse().entries, alias)?.alias !== item.alias) {
        return { ok: false, message: `确认码「${key}」对应的是「${item.alias}」，不是「${alias}」。` }
      }
      const entry = parse().entries.find((e) => e.alias === item.alias)
      if (!entry) return { ok: false, message: `白名单里已经没有「${item.alias}」了。` }
      return stopNow(entry)
    }

    // ================= 命令面（只认主人）=================
    function ownerOnly(msg) {
      try { return api.isOwner(String(msg?.userId || '')) } catch { return false }
    }
    const denyText = '「开程序」只认主人：这台电脑的程序只能由主人来开关。'

    api.command({ name: '程序', aliases: ['开程序', '程序列表'], desc: '/程序 —— 看白名单和运行状态；/程序 日志 —— 看最近的操作日志', run: async (arg, msg) => {
      if (!ownerOnly(msg)) return denyText
      const sub = String(arg || '').trim()
      if (sub === '日志' || sub === 'log') {
        const lines = store.tail()
        return lines.length ? lines.join('\n') : '还没有操作日志。'
      }
      const r = await listResult()
      return r.message
    } })

    api.command({ name: '开', aliases: ['启动'], desc: '/开 微信 —— 启动白名单里的某个程序', run: async (arg, msg) => {
      if (!ownerOnly(msg)) return denyText
      const alias = String(arg || '').trim()
      if (!alias) return '要开哪个？用法：/开 微信（用 /程序 看白名单里的名字）'
      const r = await start(alias)
      return r.message
    } })

    api.command({ name: '关', aliases: ['结束程序'], desc: '/关 微信 —— 关掉白名单里的某个程序（要确认一次）', run: async (arg, msg) => {
      if (!ownerOnly(msg)) return denyText
      const alias = String(arg || '').trim()
      if (!alias) return '要关哪个？用法：/关 微信'
      const r = await stop(alias)
      return r.message
    } })

    api.command({ name: '确认', aliases: [], desc: '/确认 1234 —— 确认关掉刚才那个程序；不带数字时只有一条待确认就直接执行', run: async (arg, msg) => {
      if (!ownerOnly(msg)) return denyText
      const r = await confirm(arg)
      return r.message
    } })

    // ================= 工具面（只在主人私聊的轮次挂出来）=================
    // 主人判定放在生成工具的闭包里：宿主给 buildTools 的 chat 是 { chatId, kind, userId, groupId }，
    // 没有 isOwner 字段；而 execute 收到的第二个参数是 DSH 的执行信息，不是 chat。
    // 所以「是谁在说话」只能在挂工具时定下来，execute 里用这个闭包核一次。
    api.tool((toolCtx) => {
      const chat = toolCtx?.chat || {}
      if (toolCtx?.level !== 'full' || chat.kind !== 'private') return []
      const isOwnerChat = () => {
        try { return api.isOwner(String(chat.userId || '')) } catch { return false }
      }
      return api.defineTool({
        name: 'app_launcher',
        description: '按主人配置的白名单启动或关闭这台电脑上的程序（微信、游戏、播放器这类）。'
          + '只能按「别名」选白名单里已有的那一行，不能指定路径或参数（白名单里写死的才算数）。'
          + 'op=list 看清单和运行状态；op=start 启动；op=stop 关闭——关闭需要主人确认：'
          + '第一次调用会返回一个确认码，把要关的程序念给主人听，主人点头后再带 confirm=true 和那个 id 调一次。',
        properties: {
          op: { type: 'string', description: 'list（看白名单和运行状态）/ start（启动）/ stop（关闭）' },
          name: { type: 'string', description: '白名单里的别名，比如 微信、游戏。不知道有哪些就先 op=list' },
          id: { type: 'string', description: 'op=stop 且已得到主人同意时，填上一步返回的确认码' },
          confirm: { type: 'boolean', description: 'op=stop 且主人已经明确同意关闭时才填 true' },
        },
        required: ['op'],
        execute: async (args) => {
          if (!isOwnerChat()) return { ok: false, message: denyText }
          const op = String(args.op || '').trim().toLowerCase()
          if (op === 'list' || op === 'status' || op === 'ls') return listResult()
          if (op === 'start' || op === 'open') {
            if (!args.name) return { ok: false, message: '要开哪个程序？给我白名单里的别名（op=list 能看到）。' }
            return start(args.name)
          }
          if (op === 'stop' || op === 'close' || op === 'kill') {
            if (!args.name) return { ok: false, message: '要关哪个程序？给我白名单里的别名（op=list 能看到）。' }
            if (args.confirm === true && args.id) return confirm(args.id, args.name)
            return stop(args.name)
          }
          return { ok: false, message: `不认识的 op「${args.op}」：只能 list / start / stop。` }
        },
      })
    })

    // ================= 注入给模型的规矩（只在私聊，开着才注入）=================
    // 宿主的 api.rule 只收一个函数：fn(kind, cfg)，kind 是 private / social / group-owner。
    // 传成 api.rule('private', fn) 的话，字符串会被当成一条规则原文塞进系统提示，函数反而不会被调用。
    if (typeof api.rule === 'function') {
      api.rule((kind) => {
        if (kind !== 'private' || !settings().enabled) return ''
        const { entries } = parse()
        const names = entries.map((e) => e.alias)
        return [
          '【开程序】主人配了白名单，你可以用 app_launcher 启动/关闭这几样：' + (names.length ? names.join('、') : '（白名单还是空的）') + '。',
          '只能按别名操作，不要自己编路径、不要拼参数；不在白名单里的程序直接说做不了，让主人去面板加。',
          '关闭程序要先跟主人确认（第一次调用只会拿到确认码），主人点头后再带 confirm=true 和 id 调一次。',
        ].join('\n')
      })
    }

    // 把默认值写进配置，面板上才会显示默认值而不是一片空白。
    try {
      const cur = api.settings() || {}
      if (Object.keys(DEFAULTS).some((key) => cur[key] === undefined)) {
        api.saveSettings({ ...DEFAULTS, ...cur })
        api.log.info('开程序：已把默认参数写入配置')
      }
    } catch (error) { api.log.warn(`开程序：写默认参数失败：${error.message}`) }

    return { list: listResult, start, stop, confirm }
  },
}
