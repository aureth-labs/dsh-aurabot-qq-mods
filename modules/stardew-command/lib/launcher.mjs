// 游戏目录的只读检查，以及「把游戏拉起来」这一件事。
// 真正玩游戏的指令全部走游戏内模组的 MCP；这里只负责启动 SMAPI。

import { existsSync, readFileSync } from 'node:fs'
import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'

const MOD_NAME = 'BlindWhaleFarmer'

/** 只读地看看游戏目录：SMAPI 在不在、模组装没装、模组配置的 MCP 端口是多少。 */
export function inspectGameDir(gameDir) {
  const dir = String(gameDir ?? '').trim()
  const out = {
    dir,
    exePath: dir ? join(dir, 'StardewModdingAPI.exe') : '',
    exeExists: false,
    modInstalled: false,
    modPort: null,
    mcpEnabled: null,
  }
  if (!dir) return out
  try { out.exeExists = existsSync(out.exePath) } catch {}
  try { out.modInstalled = existsSync(join(dir, 'Mods', MOD_NAME, 'manifest.json')) } catch {}
  try {
    const cfg = JSON.parse(readFileSync(join(dir, 'Mods', MOD_NAME, 'config.json'), 'utf8'))
    const port = Number(cfg.McpPort)
    if (Number.isInteger(port) && port > 0) out.modPort = port
    if (typeof cfg.EnableMcp === 'boolean') out.mcpEnabled = cfg.EnableMcp
  } catch {}
  return out
}

/** 给命令回执用的提示：目录没填/没装好/端口对不上。没问题就返回空数组。 */
export function gameDirNotes(gameDir, port) {
  const dir = String(gameDir ?? '').trim()
  if (!dir) return []
  const info = inspectGameDir(dir)
  const notes = []
  if (!info.exeExists) notes.push('在游戏目录里没找到 StardewModdingAPI.exe。')
  if (!info.modInstalled) notes.push(`在游戏目录里没找到 Mods/${MOD_NAME} 模组。`)
  if (info.modPort && info.modPort !== Number(port)) {
    notes.push(`模组 config.json 里的 McpPort 是 ${info.modPort}，和模块里设的端口 ${port} 不一样。`)
  }
  if (info.mcpEnabled === false) notes.push('模组 config.json 里的 EnableMcp 是 false，MCP 服务器不会启动。')
  return notes
}

/** 游戏进程（SMAPI）在不在跑。 */
export function isGameProcessRunning() {
  return new Promise((resolve) => {
    try {
      execFile('tasklist', ['/FI', 'IMAGENAME eq StardewModdingAPI.exe', '/NH', '/FO', 'CSV'],
        { windowsHide: true, timeout: 15000 },
        (error, stdout) => {
          if (error) return resolve(false)
          resolve(String(stdout || '').toLowerCase().includes('stardewmoddingapi.exe'))
        })
    } catch {
      resolve(false)
    }
  })
}

/** 用 SMAPI 启动游戏（后台拉起，不等它退出）。 */
export function spawnGame(gameDir) {
  const exe = join(gameDir, 'StardewModdingAPI.exe')
  if (!existsSync(exe)) return { ok: false, message: '游戏目录里没有 StardewModdingAPI.exe，启动不了。' }
  try {
    const child = spawn(exe, [], { cwd: gameDir, detached: true, stdio: 'ignore' })
    child.on('error', () => {})
    child.unref()
    return { ok: true }
  } catch (error) {
    return { ok: false, message: `启动 StardewModdingAPI.exe 失败：${String(error?.message || error)}` }
  }
}
