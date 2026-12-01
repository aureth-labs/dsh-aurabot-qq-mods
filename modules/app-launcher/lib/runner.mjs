// runner.mjs —— 真正启动/查询/结束进程的那一层。
// 只认「一条白名单」和「一个 exe 名」，不接受命令行字符串：
// spawn 用 (exe, args[]) 的形式，参数从白名单里来，永远不拼成一整行交给 shell。

import { execFile, spawn } from 'node:child_process'
import { win32 as path } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

// 按映像名结束进程时绝对不能碰的：宿主自己（node.exe）和系统进程。
// 白名单解析阶段已经拦过一遍，这里是第二道——万一有人绕过解析直接调本文件。
const NEVER_KILL = new Set([
  'node.exe', 'explorer.exe', 'svchost.exe', 'conhost.exe', 'winlogon.exe', 'lsass.exe',
  'csrss.exe', 'services.exe', 'wininit.exe', 'smss.exe', 'userinit.exe', 'dwm.exe',
  'taskkill.exe', 'tasklist.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe',
])

/** 结束前的最后一道闸：映像名不能是宿主自己，也不能是系统进程。 */
export function assertKillable(image) {
  const name = path.basename(String(image ?? '')).toLowerCase()
  if (!name) throw new Error('没给映像名')
  if (NEVER_KILL.has(name)) throw new Error(`「${name}」是宿主或系统进程，不能按名字结束`)
  const host = path.basename(process.execPath).toLowerCase()
  if (name === host) throw new Error(`「${name}」就是机器人自己在跑的进程，不能结束`)
  return name
}

/** 解析 `tasklist /FO CSV /NH` 的输出。没有匹配时中文系统会打印「信息: 没有...」，那种行直接跳过。 */
export function parseTasklist(text) {
  const rows = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('"')) continue
    const cols = trimmed.replace(/^"|"$/g, '').split('","')
    if (cols.length < 2) continue
    const pid = Number(cols[1])
    if (!Number.isInteger(pid) || pid <= 0) continue
    rows.push({ image: String(cols[0]).toLowerCase(), pid })
  }
  return rows
}

/**
 * tasklist 的输出按控制台代码页编码（中文系统是 936/GBK），Node 默认按 UTF-8 解，
 * 中文映像名（哔哩哔哩.exe 这种）会被解成一串 U+FFFD，跟白名单里的名字永远对不上。
 * 这里两种解码都试一次、取并集：ASCII 名两边结果一样，中文名至少有一种能对上。
 * （Node 22 自带 full-icu，TextDecoder('gbk') 可用；万一编译时裁掉了就只用 UTF-8。）
 */
export function decodeTasklist(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ''))
  const texts = []
  for (const enc of ['utf-8', 'gbk']) {
    try { texts.push(new TextDecoder(enc).decode(buf)) } catch { /* 这套 ICU 不认识 gbk：跳过 */ }
  }
  return texts
}

/** 一次查完全部白名单程序，返回 { image: [pid...] }。查不动就当全部没开（不抛）。 */
export async function runningMap(images) {
  const want = new Set([...images].map((i) => String(i).toLowerCase()))
  if (!want.size) return {}
  let out
  try {
    out = await run('tasklist', ['/FO', 'CSV', '/NH'], { timeout: 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' })
  } catch (error) {
    return {}
  }
  const map = {}
  const seen = new Set()
  for (const text of decodeTasklist(out.stdout)) {
    for (const row of parseTasklist(text)) {
      if (!want.has(row.image) || seen.has(row.pid)) continue
      seen.add(row.pid)
      ;(map[row.image] ||= []).push(row.pid)
    }
  }
  return map
}

/**
 * 启动一条白名单。detached：机器人重启/模块重载不会把程序带走。
 * spawn 的失败是异步 emit('error')，不挂监听会变成未捕获异常，所以 onError 必须兜住。
 */
export function startProgram(entry, { onError } = {}) {
  if (!entry?.exe) return { ok: false, message: '没给要启动的程序' }
  let child
  try {
    child = spawn(entry.exe, entry.args, {
      cwd: entry.cwd,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      shell: false, // 永远不走 shell：参数只按数组传，不参与命令行解析
    })
  } catch (error) {
    return { ok: false, message: `启动失败：${error.message}` }
  }
  child.once('error', (error) => { try { onError?.(error) } catch { /* 日志都写不进去就算了 */ } })
  if (child.pid == null) return { ok: false, message: '启动失败：进程没起来（多半被杀毒软件拦了，看日志）' }
  child.unref()
  return { ok: true, pid: child.pid }
}

/** 按映像名结束（/T 连子进程一起，/F 强制）。没有匹配的进程不算失败。 */
export async function stopProgram(image) {
  let name
  try { name = assertKillable(image) } catch (error) { return { ok: false, message: error.message } }
  try {
    await run('taskkill', ['/IM', name, '/T', '/F'], { timeout: 20000, windowsHide: true })
    return { ok: true }
  } catch (error) {
    // taskkill 找不到进程时退出码 128；超时或权限不足另说
    if (error?.code === 128) return { ok: true, alreadyClosed: true }
    const detail = String(error?.stderr || error?.message || '').trim().split(/\r?\n/)[0]
    return { ok: false, message: `结束 ${name} 失败${detail ? `：${detail}` : ''}（可能需要管理员权限）` }
  }
}
