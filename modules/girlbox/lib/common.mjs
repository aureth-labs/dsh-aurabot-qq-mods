// 小工具集：MIME 识别、画作文件名解析、数据目录。
//
// 2026-11-30 从插件内部的 chat/inbound.js、features/paintings.js、core/store.js
// 各抽了一个函数出来，自己维护一份，使模块不再依赖插件内部源码。

import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * 从图片字节的头几个字节猜 MIME。
 *
 * 为什么不用扩展名：QQ 网关给的经常是 `xxx.image` 这种没用的后缀，
 * 而且接口返回的 base64 根本没有名字。看文件头最可靠。
 *
 * @param {Buffer} buf
 * @returns {string} 认不出就 'application/octet-stream'
 */
export function mimeOf (buf) {
  if (!buf || buf.length < 12) return 'application/octet-stream'
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png'
  if (buf[0] === 0x47 && buf[1] === 0x49) return 'image/gif'
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[8] === 0x57) return 'image/webp'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  return 'application/octet-stream'
}

/**
 * 从画作文件名里解析出时间和提示词。
 *
 * 文件名格式是 `20261130-105546-群友纷纷展现厨艺.png`，
 * 解析出来给图库列表按时间排序用。
 *
 * @param {string} file
 * @returns {{at:number, prompt:string}}
 */
export function metaOf (file) {
  const base = String(file || '').replace(/\.[^.]+$/, '')
  const m = /^(\d{8})-(\d{6})-(.*)$/.exec(base)
  if (!m) return { at: 0, prompt: base }
  const [, ymd, hms] = m
  const at = new Date(
    Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)),
    Number(hms.slice(0, 2)), Number(hms.slice(2, 4)), Number(hms.slice(4, 6)),
  ).getTime()
  return { at: Number.isFinite(at) ? at : 0, prompt: m[3] || '' }
}

/**
 * DSH 的根目录（`~/.dsh`）。
 * 环境变量优先，方便测试和便携安装。
 */
export function dshHome () {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/**
 * Aurabot 的数据目录（`~/.dsh/plugins-data/aurabot/`）。
 * 画图模块用它算出默认存图位置。
 */
export function dataDir (...parts) {
  const base = process.env.AURABOT_DATA_DIR || join(dshHome(), 'plugins-data', 'aurabot')
  return join(base, ...parts)
}
