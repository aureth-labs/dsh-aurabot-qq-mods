// 这一层把 MCP 客户端、设置和文本处理拼起来，提供 index.mjs 要用的几个动作。

import { McpClient, McpError } from './mcp.mjs'
import { describeError, trimText, summarizeState, inSaveGame, buildHelp } from './text.mjs'
import { inspectGameDir, gameDirNotes, isGameProcessRunning, spawnGame } from './launcher.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 模组忙的时候会回这两个意思的句子之一。
const BUSY_HINT = /做完后结果会出现在|cancel_action 让它停下/
const RUNNING_HINT = /还在执行/

export function createGame({ getSettings, fetchImpl, log = null }) {
  let queue = Promise.resolve()
  // 一次只让一个游戏调用在途：DSH 可能把同一轮里的几个工具调用并发发来。
  const serial = (fn) => {
    const run = queue.then(fn, fn)
    queue = run.then(() => {}, () => {})
    return run
  }
  const clientOf = (s) => new McpClient({
    url: `http://127.0.0.1:${s.port}/mcp`,
    timeoutMs: s.timeoutSeconds * 1000,
    fetchImpl,
  })

  async function stateOf(client, s, section, timeoutMs = s.timeoutSeconds * 1000) {
    const args = section ? { section: String(section) } : {}
    const r = await client.callTool('get_state', args, timeoutMs)
    if (r.isError) throw new McpError(r.text || 'get_state 返回了错误', 'rpc')
    return r.text
  }

  /** 给 stardew_status 工具用：返回真实的游戏状态。 */
  function status(section) {
    const s = getSettings()
    return serial(async () => {
      const client = clientOf(s)
      try {
        const text = await stateOf(client, s, section)
        if (!inSaveGame(text)) {
          return {
            ok: false,
            message: `游戏还没进存档（停在标题画面或正在加载）。\n${trimText(text, 800)}\n\n可在 QQ 私聊里发「/星露谷听令 启动」让我开游戏并读档；也可以自己在游戏里点“加载”。`,
          }
        }
        return { ok: true, message: trimText(text, s.maxStateChars) }
      } catch (error) {
        return { ok: false, message: describeError(error, s) }
      }
    })
  }

  /** 给 stardew_act 工具用：真的去游戏里做一个动作。 */
  function act(action, args) {
    const s = getSettings()
    const name = String(action ?? '').trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      return Promise.resolve({ ok: false, message: 'action 要是单个动作名（字母、数字、下划线），比如 water_crops。可以先用 stardew_help 看有哪些。' })
    }
    let payload = {}
    if (args !== undefined && args !== null) {
      if (typeof args !== 'object' || Array.isArray(args)) {
        return Promise.resolve({ ok: false, message: 'args 要是对象（JSON），比如 {"max":5}。' })
      }
      payload = args
    }
    return serial(async () => {
      const client = clientOf(s)
      try {
        const r = await client.callTool(name, payload, s.timeoutSeconds * 1000)
        const raw = r.text || '（游戏没有返回文字）'
        const body = trimText(raw, s.maxStateChars)
        if (r.isError) return { ok: false, message: body }
        if (BUSY_HINT.test(raw)) {
          return { ok: false, message: `${body}\n\n（上一个动作还在游戏里执行，这一步没被接受。先用 stardew_status 看进度，等它做完再试。）` }
        }
        if (RUNNING_HINT.test(raw)) {
          return { ok: true, message: `${body}\n\n（这个动作还在游戏里继续。过一会儿用 stardew_status 看结果；做完前别重复执行同一个动作。）` }
        }
        return { ok: true, message: body }
      } catch (error) {
        return { ok: false, message: describeError(error, s) }
      }
    })
  }

  /** 给 stardew_help / 命令用：列出模组提供的动作。 */
  function help(query) {
    const s = getSettings()
    const q = String(query ?? '').trim()
    return serial(async () => {
      const client = clientOf(s)
      try {
        const init = await client.initialize(Math.min(s.timeoutSeconds * 1000, 15000))
        const tools = await client.listTools(Math.min(s.timeoutSeconds * 1000, 20000))
        return buildHelp(tools, init?.instructions || '', q)
      } catch (error) {
        return { ok: false, message: describeError(error, s) }
      }
    })
  }

  /** 中止正在执行的长动作（模组的 cancel_action）。 */
  function cancel() {
    const s = getSettings()
    return serial(async () => {
      try {
        const r = await clientOf(s).callTool('cancel_action', {}, Math.min(s.timeoutSeconds * 1000, 30000))
        const body = trimText(r.text || '（游戏没有返回文字）', 1200)
        return { ok: !r.isError, message: body }
      } catch (error) {
        return { ok: false, message: describeError(error, s) }
      }
    })
  }

  /** /星露谷听令 [状态]：一句短回执，给 QQ 命令用。 */
  function brief() {
    const s = getSettings()
    return serial(async () => {
      const client = clientOf(s)
      try {
        const text = await stateOf(client, s)
        const notes = gameDirNotes(s.gameDir, s.port)
        const tail = notes.length ? `\n\n提示：${notes.join(' ')}` : ''
        const sum = summarizeState(text)
        if (!inSaveGame(text)) {
          return `连上了 127.0.0.1:${s.port}，但游戏还没进存档（标题画面或正在加载）。\n${sum}\n可在 QQ 私聊里发「/星露谷听令 启动」让我开游戏并读档。${tail}`
        }
        return `连上了 127.0.0.1:${s.port}。\n${sum || '（没解析到摘要，可以让它用 stardew_status 看完整状态）'}${tail}`
      } catch (error) {
        const notes = gameDirNotes(s.gameDir, s.port)
        return describeError(error, s) + (notes.length ? `\n\n提示：${notes.join(' ')}` : '')
      }
    })
  }

  /** /星露谷听令 启动：没开就开 SMAPI；在标题画面就读档。 */
  function launch() {
    const s = getSettings()
    return serial(async () => {
      if (process.platform !== 'win32') return '「启动」只支持 Windows；其它系统请手动启动 SMAPI 和游戏。'
      if (!s.gameDir) return '还没设置游戏目录：打开 Aurabot 面板 →「星露谷听令」的设置 → 游戏目录，填有 StardewModdingAPI.exe 的那个文件夹。'
      const info = inspectGameDir(s.gameDir)
      if (!info.exeExists) return `没在游戏目录里找到 StardewModdingAPI.exe：${s.gameDir}\n确认路径对不对、SMAPI 装没装。`
      if (!info.modInstalled) return '游戏目录里没找到 Mods/BlindWhaleFarmer 模组。先按 README 装好 BlindWhaleFarmer；它的 MCP 服务器是本模块要用的接口。'

      const client = clientOf(s)
      let stateText = ''
      try { stateText = await stateOf(client, s, undefined, 6000) } catch {}

      let started = false
      if (!stateText) {
        let running = false
        try { running = await isGameProcessRunning() } catch {}
        if (!running) {
          const r = spawnGame(s.gameDir)
          if (!r.ok) return r.message
          started = true
        }
        const deadline = Date.now() + 150_000
        while (Date.now() < deadline) {
          await sleep(2000)
          try {
            stateText = await stateOf(client, s, undefined, 8000)
            if (stateText) break
          } catch {}
        }
        if (!stateText) {
          return `游戏${started ? '已经启动' : '进程在跑'}，但等了 150 秒还没连上 127.0.0.1:${s.port}。确认模组 config.json 里 EnableMcp 是 true、McpPort 是 ${s.port}；SMAPI 控制台应该会说 MCP 服务器已启动。`
        }
      }

      if (inSaveGame(stateText)) {
        return `${started ? '游戏启动了，' : ''}现在在一个存档里。\n${summarizeState(stateText)}`
      }

      try {
        let r = await client.callTool('load_save', {}, 30000)
        if (r.isError || /现在不在标题画面/.test(r.text || '')) {
          // 可能刚启动还在加载界面：等一会儿再试一次。
          await sleep(10000)
          const now = await stateOf(client, s, undefined, 8000).catch(() => '')
          if (inSaveGame(now)) return `${started ? '游戏启动了，' : ''}已经读档进入农场。\n${summarizeState(now)}`
          r = await client.callTool('load_save', {}, 30000)
        }
        if (r.isError) return `游戏已经开着了，但读档没成：${trimText(r.text, 400)}`
      } catch (error) {
        return `游戏已经开着了，但读档请求失败：${describeError(error, s)}`
      }

      const deadline = Date.now() + 90_000
      while (Date.now() < deadline) {
        await sleep(2000)
        try {
          stateText = await stateOf(client, s, undefined, 8000)
          if (inSaveGame(stateText)) {
            return `${started ? '游戏启动了，' : ''}已经读档进入农场。\n${summarizeState(stateText)}`
          }
        } catch {}
      }
      return '游戏已经开着了，也发了读档请求，但等了 90 秒还没进存档。可以在游戏里手动点一下“加载”。'
    })
  }

  return { status, act, help, cancel, brief, launch, log }
}
