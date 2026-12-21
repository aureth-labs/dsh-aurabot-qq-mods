import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, open, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'

export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

export async function readHead(filePath, bytes = 8192) {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close().catch(() => {})
  }
}

/**
 * cleanupSource=false 时才调用：把已验证的视频复制到模块自己的持久化目录。
 * 路径由主用户哈希、内容 sha256 和固定扩展名组成，不包含 QQ 号或客户端文件名。
 */
export async function retainOriginal(filePath, { root, ownerKey, videoHash, ext, maxFilesPerOwner = 20 }) {
  const dir = join(root, ownerKey)
  await mkdir(dir, { recursive: true })
  const dest = join(dir, `${videoHash}.${String(ext).replace(/[^a-z0-9]/gi, '') || 'bin'}`)
  try {
    await copyFile(filePath, dest)
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
  let rows = []
  try {
    const names = (await readdir(dir)).filter((name) => /^[a-f0-9]{64}\.(mp4|mov|avi|webm|mkv)$/.test(name))
    rows = await Promise.all(names.map(async (name) => {
      const file = join(dir, name)
      try { return { file, mtimeMs: (await stat(file)).mtimeMs } } catch { return null }
    }))
  } catch { return dest }
  rows = rows.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const row of rows.slice(maxFilesPerOwner)) await unlink(row.file).catch(() => {})
  return dest
}

export async function findRetained(root, ownerKey, videoHash, ext) {
  const safeExt = String(ext || '').replace(/[^a-z0-9]/gi, '')
  if (!/^[a-f0-9]{64}$/.test(videoHash) || !/^[a-z0-9]+$/i.test(safeExt)) return null
  const file = join(root, ownerKey, `${videoHash}.${safeExt}`)
  try { return (await stat(file)).isFile() ? file : null } catch { return null }
}
