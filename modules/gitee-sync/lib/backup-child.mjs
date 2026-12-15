/**
 * 在独立 Node 进程里生成 slim 备份：用磁盘上最新的 backup.js（含瘦身补丁），
 * 不依赖宿主已经加载的旧模块，也不阻塞宿主事件循环。
 */

import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 扫 profile，找 dsh-aurabot-qq 安装目录。 */
export function findPluginRoot() {
  const root = join(homedir(), '.dsh', 'profiles')
  if (!existsSync(root)) return null
  for (const profile of readdirSync(root)) {
    const dir = join(root, profile, 'node_modules', 'dsh-aurabot-qq')
    if (existsSync(join(dir, 'src', 'core', 'backup.js'))) return dir
  }
  return null
}

/**
 * @returns {Promise<{file:string,name:string,bytes:number,files:number,expectOk?:boolean,expectMissing?:string[]}>}
 */
export function createSlimBackup({ pluginRoot, dataRoot, scriptPath, version = '', workspaceDir = '', expect = [], timeoutMs = 40 * 60 * 1000 }) {
  return new Promise((resolve, reject) => {
    if (!pluginRoot) return reject(new Error('找不到 dsh-aurabot-qq 安装目录'))
    if (!dataRoot) return reject(new Error('找不到插件数据目录'))
    if (!existsSync(scriptPath)) return reject(new Error('缺少 scripts/create-backup.mjs'))
    const env = {
      ...process.env,
      AURABOT_DATA_DIR: dataRoot,
      DSH_HOME: process.env.DSH_HOME || join(homedir(), '.dsh'),
      AURABOT_VERSION: String(version || ''),
      AURABOT_WORKSPACE_DIR: String(workspaceDir || ''),
      AURABOT_EXPECT: JSON.stringify(Array.isArray(expect) ? expect : []),
    }
    let child
    try {
      child = spawn(process.execPath, [scriptPath, pluginRoot], {
        cwd: pluginRoot,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      return reject(new Error('起不来备份进程：' + (error?.message || error)))
    }
    let out = ''
    let err = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* 已经退了 */ }
      finish(reject, new Error('备份进程超时（40 分钟）：可能数据太大或磁盘卡住'))
    }, timeoutMs)
    child.stdout?.on('data', (d) => { out += d })
    child.stderr?.on('data', (d) => { err += d })
    child.on('error', (error) => finish(reject, new Error('备份进程出错：' + (error?.message || error))))
    child.on('close', (code) => {
      if (code !== 0) return finish(reject, new Error('备份进程退出码 ' + code + (err.trim() ? '：' + err.trim().split('\n').slice(-3).join('；') : '')))
      const line = out.trim().split('\n').filter(Boolean).pop()
      try {
        const result = JSON.parse(line)
        if (!result || !result.file || !existsSync(result.file)) throw new Error('没有生成备份文件')
        finish(resolve, result)
      } catch (error) {
        finish(reject, new Error('备份进程输出读不出来：' + (error?.message || error)))
      }
    })
  })
}
