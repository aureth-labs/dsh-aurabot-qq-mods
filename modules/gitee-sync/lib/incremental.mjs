/**
 * 基于内容分块的增量快照。
 *
 * 设计：
 *   chunks/<sha前2>/<sha3-4>/<sha256>   文件块（2MB 一块）
 *   snapshots/<id>/manifest.json         文件 → 块列表
 *   snapshots/index.json                 快照索引（最新在前）
 *
 * 每次快照只上传远端没有的块；manifest 很小。恢复时按 manifest 把块拼回文件，
 * 再生成一个只含目标文件的 zip 交给插件 stageReceivedBackup，三种恢复模式共用同一条安全链路。
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { humanBytes } from './archive.mjs'
import { humanGit, runGit, syncMirror } from './git.mjs'
import { makeZip, readZip } from './zip.mjs'

const CHUNK_SIZE = 2 * 1024 * 1024
const MAX_RESTORE = 1500 * 1024 * 1024
const INDEX = 'snapshots/index.json'
const SNAP_RE = /^snap-\d{8}-\d{6}(?:-\d+)?$/
const CACHE_RE = /(^|\/)(browser|edge-profile|Cache|Code Cache|GPUCache|ShaderCache|GrShaderCache|Crashpad|component_crx_cache|ProvenanceData|EdgeOnDeviceSpeechModel)(\/|$)/i
/** 不管宿主有没有打瘦身补丁，分块前都强制跳过浏览器资料。 */
const SNAPSHOT_SKIP = /^data\/(?:xhs|douyin)\/edge-profile\//
/** 规范化后的路径一律用 `/` 分隔，所以这里的斜杠不能再转义（写成 `\/` 会永远匹配不上）。 */
const APP_BUILD_RE = /\/app\/(?:node_modules|dist)\//

const SECRET_MASK = '***AURABOT-SECRET***'
const SECRET_FIELD_RE = /^(apiKey|token|accessToken|refreshToken|secret|secretKey|accessKey|privateKey|clientSecret|password|webuiPassword|httpToken|wsToken|fishApiKey|cookie|cookies|sessionToken|botToken|appSecret)$/i

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

/** 快照里的 config.json 强制脱敏：模块不依赖宿主是否打过补丁。 */
function redactConfigText(text) {
  let parsed
  try { parsed = JSON.parse(text) } catch { return text }
  const walk = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 12) return
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return }
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string' && v && SECRET_FIELD_RE.test(k)) node[k] = SECRET_MASK
      else if (v && typeof v === 'object') walk(v, depth + 1)
    }
  }
  walk(parsed)
  return JSON.stringify(parsed, null, 2)
}

/** 恢复时用本机当前 config 补回占位符；本机没有就删掉，别把占位符落盘。 */
function unmaskConfigText(text, localText) {
  let parsed, local
  try { parsed = JSON.parse(text) } catch { return text }
  try { local = localText ? JSON.parse(localText) : null } catch { local = null }
  const walk = (node, mine, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 12) return
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, Array.isArray(mine) ? mine[i] : undefined, depth + 1))
      return
    }
    for (const [k, v] of Object.entries(node)) {
      const own = mine && typeof mine === 'object' ? mine[k] : undefined
      if (v === SECRET_MASK) {
        if (typeof own === 'string' && own) node[k] = own
        else delete node[k]
      } else if (v && typeof v === 'object') walk(v, own, depth + 1)
    }
  }
  walk(parsed, local)
  return JSON.stringify(parsed, null, 2)
}

function chunkBuffer(buf) {
  const out = []
  for (let i = 0; i < buf.length; i += CHUNK_SIZE) out.push(buf.subarray(i, Math.min(buf.length, i + CHUNK_SIZE)))
  return out
}

function chunkPath(mirrorDir, hash) {
  return join(mirrorDir, 'chunks', hash.slice(0, 2), hash.slice(2, 4), hash)
}

function readChunk(mirrorDir, hash) {
  const file = chunkPath(mirrorDir, hash)
  if (!existsSync(file)) throw new Error(`快照缺块 ${hash.slice(0, 12)}：先重新拉一次快照`)
  const buf = readFileSync(file)
  if (sha256(buf) !== hash) throw new Error(`快照块校验失败 ${hash.slice(0, 12)}：文件可能损坏`)
  return buf
}

function localStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}

function snapshotId(mirrorDir) {
  const base = 'snap-' + localStamp()
  let id = base
  let n = 2
  while (existsSync(join(mirrorDir, 'snapshots', id))) id = base + '-' + n++
  return id
}

function zipNameOf(dateText) {
  const d = new Date(dateText)
  if (Number.isNaN(d.getTime())) return 'aurabot-backup-19700101-0000.zip'
  const p = (n) => String(n).padStart(2, '0')
  return `aurabot-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.zip`
}

function readIndex(mirrorDir) {
  try {
    const parsed = JSON.parse(readFileSync(join(mirrorDir, INDEX), 'utf8'))
    return parsed && Array.isArray(parsed.snapshots) ? parsed : { schema: 1, app: 'aurabot-gitee-snapshot', snapshots: [] }
  } catch {
    return { schema: 1, app: 'aurabot-gitee-snapshot', snapshots: [] }
  }
}

function writeIndex(mirrorDir, index) {
  const file = join(mirrorDir, INDEX)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(index, null, 2))
}

/**
 * 把一份 slim 备份 zip 拆成块，写进镜像。调用前镜像必须已经 sync 过。
 * @returns manifest
 */
export function createSnapshotFromZip({ zipPath, mirrorDir, keep = 3, onLog = () => {} }) {
  const zipBuf = readFileSync(zipPath)
  const entries = readZip(zipBuf).filter((e) => !e.name.endsWith('/'))
  const manEntry = entries.find((e) => e.name === 'aurabot-backup.json')
  if (!manEntry) throw new Error('备份包里没有 aurabot-backup.json，不能做增量快照')
  let pluginManifest
  try { pluginManifest = JSON.parse(manEntry.read().toString('utf8')) } catch { throw new Error('备份清单读不出来') }

  const id = snapshotId(mirrorDir)
  const files = []
  const skipped = []
  const seen = new Set()
  let bytes = 0
  let chunks = 0
  let newChunks = 0
  let newBytes = 0

  for (const entry of entries) {
    if (entry.name === 'aurabot-backup.json') continue
    if (SNAPSHOT_SKIP.test(entry.name)) { skipped.push(entry.name); continue }
    let data = entry.read()
    if (entry.name === 'data/config.json') data = Buffer.from(redactConfigText(data.toString('utf8')), 'utf8')
    const hashes = []
    for (const chunk of chunkBuffer(data)) {
      const hash = sha256(chunk)
      hashes.push(hash)
      chunks++
      if (!seen.has(hash)) {
        seen.add(hash)
        const file = chunkPath(mirrorDir, hash)
        if (!existsSync(file)) {
          mkdirSync(dirname(file), { recursive: true })
          writeFileSync(file, chunk)
          newChunks++
          newBytes += chunk.length
        }
      }
    }
    files.push({ path: entry.name, size: data.length, mtime: entry.mtime || Date.now(), chunks: hashes })
    bytes += data.length
    if (bytes > MAX_RESTORE * 4) throw new Error('备份展开超过 6GB，增量快照拒绝处理')
  }

  const manifest = {
    schema: 1,
    app: 'aurabot-gitee-snapshot',
    id,
    createdAt: new Date().toISOString(),
    source: zipPath.split(/[\\/]/).pop(),
    pluginManifest,
    files,
    skipped,
    totals: { files: files.length, bytes, chunks, newChunks, newBytes, skipped: skipped.length },
  }
  const dir = join(mirrorDir, 'snapshots', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))

  const index = readIndex(mirrorDir)
  const summary = {
    id, createdAt: manifest.createdAt, files: files.length, bytes,
    chunks, newChunks, newBytes, source: manifest.source,
  }
  index.snapshots = [summary, ...index.snapshots.filter((s) => s.id !== id)]
  const kept = index.snapshots.slice(0, Math.max(1, Math.round(Number(keep) || 3)))
  for (const old of index.snapshots.slice(kept.length)) {
    try { rmSync(join(mirrorDir, 'snapshots', old.id), { recursive: true, force: true }) } catch { /* 下次再清 */ }
  }
  index.snapshots = kept
  writeIndex(mirrorDir, index)
  onLog(`快照 ${id}：${files.length} 个文件，新增 ${newChunks} 块 / ${humanBytes(newBytes)}`)
  return manifest
}

/** 远端快照索引（只读 API，不下载块）。 */
export async function listSnapshots({ readRemoteFile, owner, repo, token }) {
  const buf = await readRemoteFile({ owner, repo, token, path: INDEX })
  if (!buf) return []
  let parsed
  try { parsed = JSON.parse(buf.toString('utf8')) } catch { throw new Error('远端快照索引读不出来') }
  return Array.isArray(parsed.snapshots) ? parsed.snapshots.filter((s) => SNAP_RE.test(String(s.id || ''))) : []
}

function selected(path, mode) {
  if (path === 'aurabot-backup.json') return false
  if (mode === 'full') return true
  if (mode === 'memory') {
    return path === 'data/config.json' ||
      /^data\/(?:memory\.sqlite(?:-wal|-shm)?|memories\.json|memory-json-fallback\.json|sessions\.json|mood\.json|recall-log\.json|diary\.json|stats\.json|chatlog\/|persona-data\/|purpose\/|autotelic\/)/.test(path)
  }
  // config-modules：配置、人格定义、模块代码与模块状态；不碰记忆库和聊天流水
  if (path === 'data/config.json') return true
  if (/^data\/(?:personas\/|persona-look\/|modules\/)/.test(path)) return true
  if (/^data\/modules-data\//.test(path)) return !CACHE_RE.test(path) && !APP_BUILD_RE.test(path)
  return false
}

/** 把已经读出来的文件按模式拼成一个可交给 stageReceivedBackup 的 zip。 */
function buildFilteredZip({ files, pluginManifest, mode, currentConfigText = '', currentWorkspaceDir = '', createdAt = new Date().toISOString(), name }) {
  if (!['full', 'config', 'memory'].includes(mode)) throw new Error('恢复模式不对')
  const picked = files.filter((f) => selected(f.path, mode))
  if (mode === 'memory' && currentConfigText) {
    const idx = picked.findIndex((f) => f.path === 'data/config.json')
    if (idx >= 0) picked.splice(idx, 1)
    picked.unshift({ path: 'data/config.json', data: Buffer.from(currentConfigText, 'utf8'), mtime: Date.now() })
  } else if (currentConfigText) {
    const cfg = picked.find((f) => f.path === 'data/config.json')
    if (cfg && cfg.data.includes(SECRET_MASK)) {
      cfg.data = Buffer.from(unmaskConfigText(cfg.data.toString('utf8'), currentConfigText), 'utf8')
    }
  }
  if (!picked.some((f) => f.path === 'data/config.json')) throw new Error('这个备份里没有 config.json，不能恢复这个模式')
  let total = 0
  const entries = []
  for (const f of picked) {
    total += f.data.length
    if (total > MAX_RESTORE) throw new Error(`恢复内容超过 ${humanBytes(MAX_RESTORE)}，请改用全量包或分批恢复`)
    entries.push({ name: f.path, data: f.data, mtime: f.mtime || Date.now() })
  }
  const base = pluginManifest || {}
  const manifest = {
    ...base,
    schema: 1,
    app: 'aurabot',
    createdAt,
    configOnly: mode !== 'full',
    dataDir: base.dataDir || '',
    home: base.home || '',
    workspaceDir: mode === 'memory' ? (currentWorkspaceDir || base.workspaceDir || '') : (base.workspaceDir || ''),
    platform: base.platform || process.platform,
    market: Array.isArray(base.market) ? base.market : [],
    sessions: 0,
    files: entries.length + 1,
    bytes: total,
    skipped: [],
    excluded: [],
  }
  return {
    zip: makeZip([
      { name: 'aurabot-backup.json', data: Buffer.from(JSON.stringify(manifest, null, 2)), mtime: Date.now() },
      ...entries,
    ]),
    name: name || zipNameOf(createdAt),
    files: entries.length,
    bytes: total,
  }
}

/** 过滤一份普通完整备份（不是增量快照），给 full / config / memory 三种恢复模式用。 */
export function filterBackupZip({ buf, mode, currentConfigText = '', currentWorkspaceDir = '', name }) {
  const entries = readZip(buf).filter((e) => !e.name.endsWith('/'))
  const manEntry = entries.find((e) => e.name === 'aurabot-backup.json')
  if (!manEntry) throw new Error('备份包里没有 aurabot-backup.json')
  let pluginManifest
  try { pluginManifest = JSON.parse(manEntry.read().toString('utf8')) } catch { throw new Error('备份清单读不出来') }
  const files = entries
    .filter((e) => e.name !== 'aurabot-backup.json')
    .map((e) => ({ path: e.name, data: e.read(), mtime: e.mtime }))
  return buildFilteredZip({
    files, pluginManifest, mode, currentConfigText, currentWorkspaceDir,
    createdAt: pluginManifest.createdAt || new Date().toISOString(), name,
  })
}

/**
 * 从本地镜像恢复一份快照。
 * @param {object} o
 * @param {(buf:Buffer, name:string, meta:object)=>Promise<any>} o.stage
 */
export async function restoreSnapshot({
  mirrorDir, remote, helper, id, mode = 'full', currentConfigText = '', currentWorkspaceDir = '',
  stage, sync = true, onLog = () => {},
}) {
  if (!SNAP_RE.test(String(id || ''))) throw new Error('快照 id 不合法')
  if (!['full', 'config', 'memory'].includes(mode)) throw new Error('恢复模式不对')
  if (sync) {
    await syncMirror({
      mirrorDir, owner: remote.owner, repo: remote.repo, branch: remote.branch,
      token: remote.token, helper, onLog,
    })
  }
  const file = join(mirrorDir, 'snapshots', id, 'manifest.json')
  if (!existsSync(file)) throw new Error('本地镜像里没有这个快照：先刷新一次')
  const man = JSON.parse(readFileSync(file, 'utf8'))
  if (!man || man.app !== 'aurabot-gitee-snapshot' || !Array.isArray(man.files)) throw new Error('快照清单格式不对')

  const files = []
  for (const f of man.files.filter((x) => selected(x.path, mode))) {
    if (f.path === 'data/config.json' && mode === 'memory' && currentConfigText) continue
    const parts = []
    for (const hash of f.chunks || []) parts.push(readChunk(mirrorDir, hash))
    const data = parts.length === 1 ? parts[0] : Buffer.concat(parts)
    if (data.length !== Number(f.size)) throw new Error(`${f.path} 大小对不上，快照可能损坏`)
    files.push({ path: f.path, data, mtime: f.mtime })
  }
  const built = buildFilteredZip({
    files, pluginManifest: man.pluginManifest, mode, currentConfigText, currentWorkspaceDir,
    createdAt: man.createdAt, name: zipNameOf(man.createdAt),
  })
  const result = await stage(built.zip, built.name, { snapshot: id, mode, bytes: built.bytes, files: built.files })
  return { ok: true, snapshot: id, mode, zip: built.name, bytes: built.bytes, files: built.files, result }
}

/** git add / commit / push；只推新块和 manifest，git 会自然去重。 */
export async function commitAndPush({ mirrorDir, remote, helper, message, onLog = () => {} }) {
  let r = await runGit(['add', '-A'], { cwd: mirrorDir, user: remote.owner, token: remote.token, helper })
  if (r.code !== 0) throw new Error(humanGit(r, 'git add'))
  r = await runGit(['commit', '-m', message], { cwd: mirrorDir, user: remote.owner, token: remote.token, helper })
  if (r.code !== 0 && !/nothing to commit/i.test(r.err + r.out)) throw new Error(humanGit(r, 'git commit'))
  onLog('推送增量快照到 Gitee…')
  let last = r
  for (let attempt = 1; attempt <= 3; attempt++) {
    last = await runGit(['push', '-u', 'origin', 'HEAD:' + remote.branch], { cwd: mirrorDir, user: remote.owner, token: remote.token, helper })
    if (last.code === 0) return { ok: true, attempts: attempt }
    const text = `${last.err || ''}${last.out || ''}`
    // 网络抖动值得重试；远端明确拒绝（配额/权限/非快进）重试也没用
    if (/pre-receive hook declined|non-fast-forward|fetch first|rejected/i.test(text)) break
    onLog(`推送失败，第 ${attempt} 次重试…`)
    await new Promise((resolve) => setTimeout(resolve, 1500 * attempt))
  }
  throw new Error(humanGit(last, 'git push'))
}

export { CHUNK_SIZE, MAX_RESTORE, SNAP_RE, zipNameOf }
