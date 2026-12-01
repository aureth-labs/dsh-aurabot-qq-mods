// programs.mjs —— 解析面板里那段「程序白名单」文本。
// 一行一个程序：别名 = "C:\完整\路径.exe" 固定参数1 固定参数2
// 只做解析和校验，不启动进程、不读磁盘（exists 由调用方注入），所以能直接单测。
//
// 为什么参数只能写在白名单里：模块的入口是 AI 工具，工具的参数由模型生成。
// 只要允许 AI 传命令行，就等于给它一个「用你的权限执行任意程序」的口子——
// 别名 + 写死的参数把这条路径彻底掐掉：AI 只能选中白名单里已有的那一行。

import { win32 as path } from 'node:path'

const MAX_LINES = 50
const MAX_ARGS = 20
const MAX_ARG_LEN = 200
const MAX_TOTAL_LEN = 20000
const ALIAS_RE = /^[\w\u4e00-\u9fff-]{1,32}$/

// 这些 exe 拿到参数就能执行任意代码（或本身就是系统工具）。放进白名单等于开一个
// 远程命令执行口子，白名单再严也没意义，所以一律拒绝——白名单只放 GUI 程序。
const BANNED_IMAGES = new Set([
  'cmd.exe', 'powershell.exe', 'pwsh.exe', 'wscript.exe', 'cscript.exe', 'mshta.exe',
  'rundll32.exe', 'regsvr32.exe', 'msiexec.exe', 'certutil.exe', 'bitsadmin.exe', 'installutil.exe',
  'node.exe', 'nodejs.exe', 'python.exe', 'pythonw.exe', 'python3.exe', 'java.exe', 'javaw.exe',
  'ruby.exe', 'perl.exe', 'php.exe', 'wsl.exe', 'bash.exe', 'sh.exe', 'tssh.exe',
  'schtasks.exe', 'reg.exe', 'sc.exe', 'net.exe', 'net1.exe', 'bcdedit.exe', 'diskpart.exe',
  'taskkill.exe', 'tasklist.exe', 'explorer.exe', 'conhost.exe', 'svchost.exe', 'winlogon.exe',
  'lsass.exe', 'csrss.exe', 'services.exe', 'wininit.exe', 'smss.exe', 'userinit.exe',
])

/** 引用记号里这些字符得加引号，README 里也这么写。 */
export const EXAMPLE = '# 一行一个程序：别名 = "C:\\完整\\路径.exe" 可选固定参数\n# 微信 = "C:\\Program Files\\Tencent\\WeChat\\WeChat.exe"\n# 游戏 = "D:\\Games\\My Game\\game.exe" -windowed'

/** 按命令行规则切词：双引号内保留空格，引号本身不留下。 */
export function tokenize(text) {
  const out = []
  let cur = ''
  let quoted = false
  let started = false
  for (const ch of String(text ?? '')) {
    if (ch === '"') { quoted = !quoted; started = true; continue }
    if (!quoted && /\s/.test(ch)) {
      if (started) { out.push(cur); cur = ''; started = false }
      continue
    }
    cur += ch
    started = true
  }
  if (quoted) throw new Error('双引号没闭合')
  if (started) out.push(cur)
  return out
}

/** Windows 绝对路径：盘符开头，或 UNC（\\server\share）。 */
function isAbsolute(exe) {
  return /^[a-zA-Z]:[\\/]/.test(exe) || /^\\\\/.test(exe)
}

function imageOf(exe) {
  return path.basename(exe).toLowerCase()
}

/**
 * 解析白名单文本。
 * @param {string} text 面板里那段多行文本
 * @param {{ exists?: (p: string) => boolean }} [options] exists 用来标记「文件不在」，只提示不拦
 * @returns {{ entries: Array<{alias:string, exe:string, image:string, args:string[], cwd:string, line:number, missing:boolean}>, errors: string[], warnings: string[] }}
 *   errors：这一行没进白名单，用户必须改；warnings：进了但要注意（比如 exe 现在不在）。
 */
export function parseAllowList(text, options = {}) {
  const exists = typeof options.exists === 'function' ? options.exists : () => true
  const raw = String(text ?? '')
  const entries = []
  const errors = []
  const warnings = []
  const seen = new Map()

  if (raw.length > MAX_TOTAL_LEN) {
    return { entries, errors: [`白名单太长了（超过 ${MAX_TOTAL_LEN} 字），先在面板里精简一下`], warnings }
  }

  raw.replace(/\r\n?/g, '\n').split('\n').forEach((rawLine, index) => {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) return
    const at = `第 ${index + 1} 行`
    if (entries.length >= MAX_LINES) {
      errors.push(`${at}：最多 ${MAX_LINES} 个程序，多的删掉`)
      return
    }
    const eq = line.indexOf('=')
    if (eq < 0) {
      errors.push(`${at}：少了等号。写成「别名 = "C:\\完整\\路径.exe"」`)
      return
    }
    const alias = line.slice(0, eq).trim()
    if (!/^[\w\u4e00-\u9fff-]+$/.test(alias) || !ALIAS_RE.test(alias)) {
      errors.push(`${at}：别名「${alias}」只能用中英文、数字、- 和 _，最长 32 个字，不能带空格`)
      return
    }
    const key = alias.toLowerCase()
    if (seen.has(key)) {
      errors.push(`${at}：别名「${alias}」和第 ${seen.get(key)} 行重复了`)
      return
    }

    let tokens
    try { tokens = tokenize(line.slice(eq + 1)) } catch (error) { errors.push(`${at}：${error.message}`); return }
    if (!tokens.length) { errors.push(`${at}：等号后面没写路径`); return }

    const [exe, ...args] = tokens
    if (!isAbsolute(exe)) {
      errors.push(`${at}：路径要写完整（C:\\... 或 \\\\服务器\\共享\\...）。当前是「${exe}」，相对路径会按机器人自己的工作目录解析，不可靠`)
      return
    }
    if (!/\.exe$/i.test(exe)) {
      errors.push(`${at}：「${path.basename(exe)}」不是 .exe。只支持直接启动 exe；.bat/.cmd 要通过命令行解释器跑，等于把解释器放进白名单，不安全`)
      return
    }
    const image = imageOf(exe)
    if (BANNED_IMAGES.has(image)) {
      errors.push(`${at}：「${path.basename(exe)}」是命令行/解释器/系统工具，放进白名单等于允许执行任意命令，已拒绝`)
      return
    }
    if (args.length > MAX_ARGS) { errors.push(`${at}：参数最多 ${MAX_ARGS} 个`); return }
    const tooLong = args.find((a) => a.length > MAX_ARG_LEN)
    if (tooLong) { errors.push(`${at}：参数太长（超过 ${MAX_ARG_LEN} 字）：${tooLong.slice(0, 20)}…`); return }

    const missing = !exists(exe)
    if (missing) warnings.push(`${at}：「${alias}」的 exe 现在不在这个位置：${exe}`)
    seen.set(key, index + 1)
    entries.push({ alias, exe, image, args, cwd: path.dirname(exe), line: index + 1, missing })
  })

  return { entries, errors, warnings }
}

/** 按别名找一条（别名不分大小写；顺带容忍 AI 把 exe 名当别名传）。 */
export function findEntry(entries, name) {
  const want = String(name ?? '').trim().toLowerCase()
  if (!want) return null
  return entries.find((e) => e.alias.toLowerCase() === want)
    || entries.find((e) => e.image === want || e.image === `${want}.exe`)
    || entries.find((e) => e.alias.toLowerCase().includes(want))
    || null
}

/** 白名单里所有 exe 名（去重），给 tasklist 一次查完用。 */
export function imagesOf(entries) {
  return [...new Set(entries.map((e) => e.image))]
}

/** 给主人看的清单文本。running 是 Set<image>。 */
export function describeList(entries, running = new Set()) {
  if (!entries.length) return '白名单还是空的：到「开程序」面板里按「别名 = "C:\\完整\\路径.exe"」一行写一个。'
  const lines = entries.map((e) => {
    const state = running.has(e.image) ? '运行中' : '没开'
    const extra = e.missing ? '（exe 不在这个位置）' : ''
    const args = e.args.length ? ` 参数 ${e.args.join(' ')}` : ''
    return `${state.padEnd(3)} ${e.alias}${extra}${args}`
  })
  return ['当前白名单：', ...lines].join('\n')
}
