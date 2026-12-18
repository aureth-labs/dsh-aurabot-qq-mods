// index.mjs —— 键鼠宏：定义与接线
//
// 这个文件只放「模块定义 + 把命令/工具/规则接上去」，具体实现都在 lib/：
//   lib/record.ps1  录键盘鼠标（低级钩子），写成 JSONL
//   lib/replay.ps1  按 JSONL 回放（keybd_event / mouse_event）
//   lib/store.mjs   宏的存取与校验（数据目录 macros.json）
//   lib/format.mjs  聊天里给主人看的文字
//   lib/ps.mjs      powershell.exe 的调用底座
//
// 安全约定（也是审核会看的）：
//   · 默认关闭；关着时录制、回放、工具全部拒绝
//   · 功能只开在主人私聊：命令本来就只认主人，工具用 level === 'full' 再筛一次
//   · 第一次跑一条新宏要回口令（/macro confirm 1234），口令 2 分钟过期
//   · 回放前核对前台进程，和录制时不一样就先停下问主人（除非明确带 force）
//   · 全程不出网：这个模块不发任何请求，只在本机起 powershell.exe

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createStore, isValidName, parseRecording } from './lib/store.mjs'
import { describeMacro, formatDuration, listLine } from './lib/format.mjs'
import { isWindows, runPsFile, spawnPsFile } from './lib/ps.mjs'

const STOP_KEYS = { F8: 119, F9: 120, F10: 121, F12: 123 }
const CONFIRM_TTL_MS = 120_000

/** 插件里的「一个上下文」（命令 / 工具），用来决定允不允许动这台电脑。 */
const allowHere = (level, settings) => {
  if (!isWindows()) return '这个模块只在 Windows 上能用'
  if (!settings.enabled) return '「键鼠宏」的总开关还没开（面板 → 扩展 → 键鼠宏）'
  if (level && level !== 'full') return '键鼠操作只允许在主人私聊里做'
  return ''
}

export default {
  id: 'pc-macro',
  name: '键鼠宏',
  version: '1.0.0',
  api: 1,
  description: '把主人在电脑上的一串鼠标键盘操作录成宏，之后一句话或定时重放',

  defaults: {
    enabled: false,
    requireConfirm: true,
    recordMaxSeconds: 20,
    stopKey: 'F8',
    recordMoves: false,
    replaySpeed: 1,
  },

  settings: [
    { key: 'enabled', label: '总开关', type: 'switch', hint: '默认关。关着时录制、回放、工具全部拒绝' },
    { key: 'requireConfirm', label: '新宏首次运行要口令', type: 'switch', hint: '默认开：第一次跑某条宏要先回 /macro confirm 四位口令' },
    { key: 'recordMaxSeconds', label: '单次录制上限（秒）', type: 'number', min: 5, max: 120, step: 5, hint: '默认 20 秒；到时自动停，也可以按 F8 提前结束' },
    { key: 'stopKey', label: '结束录制的键', type: 'select', options: ['F8', 'F9', 'F10', 'F12'], hint: '默认 F8' },
    { key: 'recordMoves', label: '录制鼠标移动轨迹', type: 'switch', hint: '默认关：只记点击和滚轮，宏更短；开了会把每一帧鼠标位置都记下' },
    { key: 'replaySpeed', label: '回放倍速', type: 'number', min: 0.25, max: 4, step: 0.25, hint: '默认 1（原速）。2 = 快一倍；机器慢的时候用 0.5' },
  ],

  setup(api) {
    const dataDir = api.dataDir()
    const store = createStore(dataDir)
    const scriptDir = join(api.dir, 'lib')
    const settings = () => api.settings() || {}

    /** 录制中：{ done, stop, chatId, seconds, startedAt, outFile, stopFile }；录制结束后是「上一次录制」。 */
    let recording = null
    let lastTake = null // { fg, steps, durationMs, at }
    /** name → { code, at }：等主人回口令的宏。 */
    const pending = new Map()

    const secs = () => {
      const s = settings()
      const n = Number(s.recordMaxSeconds)
      if (!Number.isFinite(n)) return 20
      return Math.min(120, Math.max(5, Math.trunc(n)))
    }
    const stopVk = () => STOP_KEYS[String(settings().stopKey || 'F8')] || STOP_KEYS.F8

    const looksLikeBusy = () => (recording ? '正在录一条宏，先发 /macro stop 结束它' : '')

    // ---------- 录制 ----------

    function startRecording(chatId, secondsOverride) {
      const blocked = allowHere('full', settings()) || looksLikeBusy()
      if (blocked) return { ok: false, message: blocked }
      mkdirSync(dataDir, { recursive: true })
      const outFile = join(dataDir, 'last-record.jsonl')
      const stopFile = join(dataDir, 'stop-recording')
      try {
        rmSync(stopFile, { force: true })
      } catch {
        /* 没这个文件也行 */
      }
      const seconds = Math.min(120, Math.max(5, Math.trunc(Number(secondsOverride) || secs())))
      const session = spawnPsFile(join(scriptDir, 'record.ps1'), [
        '-MaxSeconds',
        seconds,
        '-StopVk',
        stopVk(),
        '-RecordMoves',
        settings().recordMoves ? 1 : 0,
        '-OutFile',
        outFile,
        '-StopFile',
        stopFile,
      ])
      recording = { ...session, chatId, seconds, startedAt: Date.now(), outFile, stopFile }
      session.done.then(({ code, stderr }) => {
        const stopped = recording
        recording = null
        const text = readTake(stopped ? stopped.outFile : outFile)
        if (!text.steps.length) {
          const why = stderr ? `：${stderr.slice(0, 160)}` : ''
          notify(stopped && stopped.chatId, `录完了，但没抓到任何操作（可能没点开别的窗口就停了）${why}`)
          return
        }
        lastTake = { ...text, at: Date.now() }
        const summary = `录到了：${text.steps.length} 步 / ${formatDuration(text.durationMs)}` +
          (text.fg ? `，前台是 ${text.fg}` : '')
        notify(
          stopped && stopped.chatId,
          `${summary}\n存下来就发 /macro save 名字（比如 /macro save 上班签到）；不满意就 /macro rec 重录`,
        )
      })
      return {
        ok: true,
        message: `开始录了：${seconds} 秒内你的键盘鼠标都会被记下来，按 ${settings().stopKey || 'F8'} 或发 /macro stop 提前结束。录的时候正常操作就行。`,
      }
    }

    function readTake(file) {
      try {
        return parseRecording(readFileSync(file, 'utf8'))
      } catch {
        return { fg: '', why: '', durationMs: 0, steps: [] }
      }
    }

    function stopRecording() {
      if (!recording) return { ok: false, message: '现在没有在录' }
      try {
        writeFileSync(recording.stopFile, 'stop', 'utf8')
      } catch {
        /* 写不进去就直接杀进程，下面兜着 */
      }
      const timer = setTimeout(() => {
        try {
          recording && recording.stop()
        } catch {
          /* 已经结束了 */
        }
      }, 1500)
      if (timer.unref) timer.unref()
      return { ok: true, message: '好，停了（正在整理这一步录到的东西）' }
    }

    // ---------- 回放 ----------

    async function foregroundName() {
      const res = await runPsFile(join(scriptDir, 'foreground.ps1'), [], { timeoutMs: 8000 })
      return res.ok ? res.stdout.trim() : ''
    }

    async function replay(name, { force = false } = {}) {
      const blocked = allowHere('full', settings()) || looksLikeBusy()
      if (blocked) return { ok: false, message: blocked }
      if (!isValidName(name)) return { ok: false, message: '宏名不合法' }
      const macro = store.get(name)
      if (!macro) return { ok: false, message: `没有叫「${name}」的宏先 /macro list 看看` }
      if (!macro.steps.length) return { ok: false, message: '这条宏是空的' }

      if (!force && macro.fg) {
        const now = await foregroundName()
        if (now && now.toLowerCase() !== macro.fg.toLowerCase()) {
          return {
            ok: false,
            message: `现在前台是 ${now}，这条宏是在 ${macro.fg} 里录的。\n要真在当前窗口跑一遍就发 /macro run ${name} force；想先切窗口再跑就取消这条。`,
          }
        }
      }

      const s = settings()
      const speed = Math.min(4, Math.max(0.25, Number(s.replaySpeed) || 1))
      const macroFile = join(dataDir, 'replay.jsonl')
      const lines = [`{"e":"start","fg":""}`]
      for (const step of macro.steps) lines.push(JSON.stringify(step))
      lines.push(`{"e":"stop","why":"replay","ms":${macro.durationMs || 0}}`)
      writeFileSync(macroFile, lines.join('\n'), 'utf8')

      const res = await runPsFile(join(scriptDir, 'replay.ps1'), ['-MacroFile', macroFile, '-Speed', speed, '-MaxMs', 180_000], {
        timeoutMs: 200_000,
      })
      if (!res.ok) return { ok: false, message: `回放出错了：${res.message}` }
      store.markRun(name)
      const played = /played=(\d+)/.exec(res.stdout)
      const count = played ? played[1] : String(macro.steps.length)
      return { ok: true, message: `跑完了：「${name}」${count} 步（${speed}x）。有什么不对就 /macro show ${name} 看看它记了什么。` }
    }

    // ---------- 口令 ----------

    const newCode = () => String(Math.floor(1000 + Math.random() * 9000))

    function askConfirm(name) {
      const code = newCode()
      pending.set(name, { code, at: Date.now() })
      return `「${name}」还没确认过。要跑它就发 /macro confirm ${code}（2 分钟内有效）；不想跑就别理它。`
    }

    async function confirmAndRun(code) {
      const now = Date.now()
      for (const [name, item] of pending) {
        if (now - item.at > CONFIRM_TTL_MS) {
          pending.delete(name)
          continue
        }
        if (item.code !== String(code || '').trim()) continue
        pending.delete(name)
        store.markConfirmed(name)
        return replay(name)
      }
      return { ok: false, message: '口令不对或已经过期了。再发一次 /macro run 名字，我会给你新的口令' }
    }

    // ---------- 通知 ----------

    function notify(chatId, text) {
      if (!chatId || !text) return
      try {
        const out = api.sendText(chatId, text)
        if (out && typeof out.catch === 'function') out.catch(() => {})
      } catch {
        api.log.warn('键鼠宏：通知发不出去', String(text).slice(0, 60))
      }
    }

    // ---------- 命令 ----------

    const HELP = [
      '键鼠宏（只在你私聊里能用）：',
      '/macro rec [秒]        开始录（默认 20 秒，按 F8 或 /macro stop 结束）',
      '/macro stop            提前结束录制',
      '/macro save 名字       把刚录的存成宏',
      '/macro list            看有哪些宏',
      '/macro show 名字       看这条宏都记了什么',
      '/macro run 名字 [force] 跑一遍（force = 不管前台是不是同一个程序）',
      '/macro confirm 口令    确认第一次运行',
      '/macro del 名字        删掉一条',
      '/macro status          看开关和当前状态',
    ].join('\n')

    api.command({
      name: 'macro',
      aliases: ['宏'],
      desc: '键鼠宏：录制 / 回放电脑上的鼠标键盘操作（仅主人）',
      run: async (arg, msg) => {
        // 命令本身只认主人，但主人在群里发 /macro 也会被执行 —— 键鼠操作和宏名不该出现在群里。
        // 这里再加一道：只有私聊才响应，群里的 /macro 当普通消息（她照常处理）。
        if (msg && msg.kind && msg.kind !== 'private') return ''
        const raw = String(arg || '').trim()
        const [sub = 'help', ...rest] = raw.split(/\s+/)
        const name = rest[0] || ''
        const s = settings()

        if (sub === 'help' || !raw) return HELP

        if (sub === 'status') {
          const on = s.enabled ? '开' : '关'
          const list = store.list()
          const lines = [
            `总开关：${on}；首次运行要口令：${s.requireConfirm ? '要' : '不要'}`,
            `录制上限 ${secs()} 秒，结束键 ${s.stopKey || 'F8'}，回放倍速 ${s.replaySpeed || 1}x`,
            `已存 ${list.length} 条宏${lastTake ? `；手上还有一条刚录的（${lastTake.steps.length} 步）没存` : ''}`,
          ]
          if (recording) lines.push(`正在录：还剩约 ${Math.max(0, recording.seconds - Math.round((Date.now() - recording.startedAt) / 1000))} 秒`)
          return lines.join('\n')
        }

        if (sub === 'rec' || sub === 'record') {
          const asked = Number(name)
          const seconds = Number.isFinite(asked) && asked > 0 ? Math.min(120, Math.max(5, Math.trunc(asked))) : 0
          const started = startRecording(msg && msg.chatId, seconds || undefined)
          return started.message
        }

        if (sub === 'stop') return stopRecording().message

        if (sub === 'save') {
          const blocked = allowHere('full', s)
          if (blocked) return blocked
          if (!lastTake) return '手上没有刚录好的东西，先 /macro rec 录一段'
          if (!name) return '要起个名字：/macro save 上班签到'
          const put = store.put(name, { steps: lastTake.steps, fg: lastTake.fg, durationMs: lastTake.durationMs })
          if (!put.ok) return put.message
          lastTake = null
          return `存好了：${listLine(put.macro, 1).replace(/^1\. /, '')}\n第一次跑要确认，直接 /macro run ${name}`
        }

        if (sub === 'list') {
          const list = store.list()
          if (!list.length) return '还没有宏。先 /macro rec 录一段，然后 /macro save 名字'
          return ['现有宏：', ...list.map((m, i) => listLine(m, i + 1))].join('\n')
        }

        if (sub === 'show') {
          if (!name) return '看哪条？/macro show 上班签到'
          const macro = store.get(name)
          if (!macro) return `没有叫「${name}」的宏`
          return describeMacro(macro)
        }

        if (sub === 'del' || sub === 'remove') {
          if (!name) return '删哪条？/macro del 上班签到'
          const out = store.remove(name)
          return out.ok ? `删掉了「${name}」` : out.message
        }

        if (sub === 'run' || sub === 'play') {
          const blocked = allowHere('full', s)
          if (blocked) return blocked
          if (!name) return '跑哪条？/macro run 上班签到'
          if (!store.get(name)) return `没有叫「${name}」的宏`
          const force = rest.includes('force') || rest.includes('-f')
          const macro = store.get(name)
          if (s.requireConfirm && !macro.confirmedAt && !force) {
            const pendingItem = pending.get(name)
            if (pendingItem && Date.now() - pendingItem.at < CONFIRM_TTL_MS) {
              return `还在等你确认：/macro confirm ${pendingItem.code}`
            }
            return askConfirm(name)
          }
          const out = await replay(name, { force })
          return out.message
        }

        if (sub === 'confirm') {
          const code = rest.join('').trim()
          if (!code) return '口令呢？/macro confirm 1234'
          const out = await confirmAndRun(code)
          return out.message
        }

        return `不认识的子命令「${sub}」\n\n${HELP}`
      },
    })

    // ---------- 工具（她自己决定什么时候用） ----------

    api.tool(({ level, chat }) => {
      if (clusterBlocked(level, chat)) return []
      const s = settings()
      if (!s.enabled) return []
      return [
        api.defineTool({
          name: 'pc_macro_list',
          description: '列出现在存了哪些键鼠宏（主人录好的电脑操作）。主人问「你有哪些宏」时用。',
          properties: {},
          execute: async () => {
            const list = store.list()
            if (!list.length) return { ok: true, message: '还没有任何宏。要录的话得主人自己在私聊里发 /macro rec。' }
            return { ok: true, message: ['现有宏：', ...list.map((m, i) => listLine(m, i + 1))].join('\n') }
          },
        }),
        api.defineTool({
          name: 'pc_macro_run',
          description: '替主人在他自己电脑上重放一条键鼠宏。主人明确说「跑一下某条宏」时才用。第一次跑要先让主人私聊发 /macro confirm 口令。',
          properties: {
            name: { type: 'string', description: '宏的名字（先 pc_macro_list 看）' },
            force: { type: 'boolean', description: '前台程序对不上时是否硬跑，默认否' },
          },
          required: ['name'],
          execute: async (args) => {
            const blocked = allowHere(level, settings())
            if (blocked) return { ok: false, message: blocked }
            const name = String(args && args.name ? args.name : '').trim()
            if (!name) return { ok: false, message: '要指定宏名' }
            const macro = store.get(name)
            if (!macro) return { ok: false, message: `没有叫「${name}」的宏` }
            if (settings().requireConfirm && !macro.confirmedAt) {
              return { ok: false, message: `「${name}」还没被主人确认过。让主人在私聊里发 /macro run ${name} 拿口令，再 /macro confirm 口令。` }
            }
            const out = await replay(name, { force: Boolean(args && args.force) })
            return { ok: out.ok, message: out.message }
          },
        }),
      ]
    })

    /** 工具只在主人私聊给：system 会话不给，别人也不给。 */
    function clusterBlocked(level, chat) {
      if (!isWindows()) return true
      if (level !== 'full') return true
      if (chat && chat.kind && chat.kind !== 'private') return true
      return false
    }

    api.rule(() => {
      if (!isWindows() || !settings().enabled) return ''
      return '你会重放主人在电脑上录好的键鼠宏（工具 pc_macro_list / pc_macro_run）。只有主人明确说要跑某条宏时才用 pc_macro_run；没确认过的宏要先让主人在私聊里发 /macro run 名字 拿口令。不要自己主动跑宏。'
    })

    api.onDispose(() => {
      if (recording) {
        try {
          writeFileSync(recording.stopFile, 'stop', 'utf8')
        } catch {
          /* 忽略 */
        }
        try {
          recording.stop()
        } catch {
          /* 忽略 */
        }
        recording = null
      }
      pending.clear()
    })

    api.log.info(`键鼠宏已就绪（数据目录 ${dataDir}）`)

    return {
      /** 给别的模块用：能跑哪些宏、现在在不在录。 */
      state: () => ({ enabled: Boolean(settings().enabled), recording: Boolean(recording), macros: store.list() }),
    }
  },
}
