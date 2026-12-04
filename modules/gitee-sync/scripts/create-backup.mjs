#!/usr/bin/env node
/**
 * 用插件安装目录里**当前磁盘上的** backup.js 生成一份 slim 备份。
 * 为什么要独立进程：插件进程里加载的是启动时的旧代码，改完 SKIP 后不重启不会生效；
 * 独立进程每次重新 import，能立刻用上瘦身补丁，而且打包几分钟不会卡住宿主事件循环。
 */

import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

const pluginRoot = process.argv[2]
if (!pluginRoot) {
  console.error('缺少插件目录参数')
  process.exit(2)
}

const mod = await import(pathToFileURL(join(pluginRoot, 'src', 'core', 'backup.js')).href)
const result = await mod.createBackup({
  version: process.env.AURABOT_VERSION || '',
  workspaceDir: process.env.AURABOT_WORKSPACE_DIR || '',
})
process.stdout.write(JSON.stringify(result) + '\n')
