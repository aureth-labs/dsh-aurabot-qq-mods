#!/usr/bin/env node
/**
 * 用插件安装目录里**当前磁盘上的** backup.js 生成一份 slim 备份。
 * 为什么要独立进程：插件进程里加载的是启动时的旧代码，改完 SKIP 后不重启不会生效；
 * 独立进程每次重新 import，能立刻用上瘦身补丁，而且打包几分钟不会卡住宿主事件循环。
 *
 * AURABOT_EXPECT：期望进包的关键路径（config.json、modules-data/<id> ...），
 * 打完核对一遍再报告，别等主人恢复时才发现少了一半。
 */

import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { readZip } from '../lib/zip.mjs'

const pluginRoot = process.argv[2]
if (!pluginRoot) {
  console.error('缺少插件目录参数')
  process.exit(2)
}

const mod = await import(pathToFileURL(join(pluginRoot, 'src', 'core', 'backup.js')).href)
const expect = JSON.parse(process.env.AURABOT_EXPECT || '[]')
const result = await mod.createBackup({
  version: process.env.AURABOT_VERSION || '',
  workspaceDir: process.env.AURABOT_WORKSPACE_DIR || '',
})

// 用模块自己的 zip 读取器核对：插件生成、插件读回，两边格式对得上才算数
try {
  const { readFileSync } = await import('node:fs')
  const entries = readZip(readFileSync(result.file))
  const seen = entries.map((e) => e.name)
  const missing = expect.filter((want) => !seen.some((name) => name === 'data/' + want || name.startsWith('data/' + want + '/')))
  result.expect = expect
  result.expectOk = missing.length === 0
  result.expectMissing = missing
  result.entries = seen.length
} catch (error) {
  result.expect = expect
  result.expectOk = false
  result.expectMissing = ['（读不回备份包：' + (error?.message || error) + '）']
}

process.stdout.write(JSON.stringify(result) + '\n')
