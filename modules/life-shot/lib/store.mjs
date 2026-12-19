// 保存生图结果：只写本模块自己的 dataDir/shots，并保留最近几张。
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SHOT_NAME = /^life-.*\.(png|jpe?g|webp|gif)$/i

export function imageExtension(buf) {
  const b = Buffer.from(buf)
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (b.length >= 6 && b.toString('ascii', 0, 3) === 'GIF') return 'gif'
  return 'png'
}

function prune(dir, keep) {
  try {
    const rows = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && SHOT_NAME.test(entry.name))
      .map((entry) => {
        try {
          return { name: entry.name, at: statSync(join(dir, entry.name)).mtimeMs }
        } catch { return null }
      })
      .filter(Boolean)
      .sort((a, b) => b.at - a.at || b.name.localeCompare(a.name))
    for (const row of rows.slice(keep)) {
      try { unlinkSync(join(dir, row.name)) } catch { /* 清理失败不影响这一张 */ }
    }
  } catch { /* 目录读不了就留着，下次再清 */ }
}

/** 把 Buffer 写成磁盘图片，返回绝对路径；调用方负责把它发出去。 */
export function saveShot(api, buf, keepShots = 12) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  const dir = api.dataDir('shots')
  mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 17)
  const tail = Math.random().toString(36).slice(2, 8)
  const file = join(dir, `life-${stamp}-${tail}.${imageExtension(bytes)}`)
  writeFileSync(file, bytes)
  prune(dir, Math.min(50, Math.max(1, Math.round(Number(keepShots) || 12))))
  return file
}
