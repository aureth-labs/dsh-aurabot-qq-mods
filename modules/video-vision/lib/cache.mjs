// 磁盘结构化结果缓存。Namespace 由「聊天 + 用户」派生，内容键由视频 sha256 + 配置签名派生。
// 同一视频换了用户/群聊不能命中别人的缓存；缓存文件里也没有原始视频、密钥或下载地址。

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hashText } from './security.mjs'

function digestKey(videoHash, signature) {
  return createHash('sha256').update(JSON.stringify([String(videoHash), String(signature)])).digest('hex')
}

export function createAnalysisCache({ dir, ttlMs = 30 * 60_000, maxEntriesPerPrincipal = 30, now = Date.now } = {}) {
  if (!dir) throw new Error('cache dir 必填')
  const clock = () => Number(now())
  const principalDir = (principal) => join(dir, hashText(String(principal), 40))

  async function get(principal, { videoHash, signature, ttlMs: ttl = ttlMs, now: at = clock() } = {}) {
    if (!videoHash || !signature || !(Number(ttl) > 0)) return null
    const ns = hashText(String(principal), 40)
    const file = join(dir, ns, `${digestKey(videoHash, signature)}.json`)
    let entry
    try { entry = JSON.parse(await readFile(file, 'utf8')) } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTEMPTY') return null
      if (error instanceof SyntaxError) { await unlink(file).catch(() => {}); return null }
      throw error
    }
    const expiresAt = Math.min(Number(entry?.expiresAt) || 0, (Number(entry?.createdAt) || 0) + Number(ttl))
    if (!entry || entry.principal !== ns || !Number.isFinite(expiresAt) || at >= expiresAt) {
      await unlink(file).catch(() => {})
      return null
    }
    return structuredClone(entry.result)
  }

  async function prunePrincipal(principal, keep = maxEntriesPerPrincipal) {
    const ns = hashText(String(principal), 40)
    const folder = join(dir, ns)
    let names
    try { names = (await readdir(folder)).filter((name) => /^[a-f0-9]{64}\.json$/.test(name)) } catch { return }
    if (names.length <= keep) return
    const rows = await Promise.all(names.map(async (name) => {
      const file = join(folder, name)
      try { return { file, mtimeMs: (await stat(file)).mtimeMs } } catch { return null }
    }))
    for (const row of rows.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(keep)) await unlink(row.file).catch(() => {})
  }

  async function set(principal, { videoHash, signature, result, ttlMs: ttl = ttlMs, now: at = clock() } = {}) {
    if (!videoHash || !signature || !(Number(ttl) > 0)) return false
    const ns = hashText(String(principal), 40)
    const folder = join(dir, ns)
    await mkdir(folder, { recursive: true })
    const file = join(folder, `${digestKey(videoHash, signature)}.json`)
    const entry = {
      version: 1,
      principal: ns,
      createdAt: Number(at),
      expiresAt: Number(at) + Number(ttl),
      result: structuredClone(result),
    }
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
    try {
      await writeFile(tmp, JSON.stringify(entry), { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, file)
    } finally {
      await unlink(tmp).catch(() => {})
    }
    await prunePrincipal(principal)
    return true
  }

  async function clear(principal) {
    await rm(principalDir(principal), { recursive: true, force: true })
  }

  async function clearAll() {
    let names = []
    try { names = await readdir(dir) } catch { return 0 }
    for (const name of names) await rm(join(dir, name), { recursive: true, force: true }).catch(() => {})
    return names.length
  }

  async function stats(principal = null) {
    const roots = principal === null ? [dir] : [principalDir(principal)]
    let entries = 0
    let bytes = 0
    for (const root of roots) {
      let nsNames = []
      try { nsNames = principal === null ? await readdir(root) : ['.'] } catch { continue }
      for (const ns of nsNames) {
        const folder = principal === null ? join(root, ns) : root
        let names = []
        try { names = (await readdir(folder)).filter((n) => n.endsWith('.json')) } catch { continue }
        for (const name of names) {
          entries++
          try { bytes += (await stat(join(folder, name))).size } catch {}
        }
      }
    }
    return { entries, bytes }
  }

  return { get, set, clear, clearAll, stats, prunePrincipal, principalDir, digestKey }
}
