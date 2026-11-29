/**
 * 只读的 Gitee API 查询：拿远端有哪些备份，不下文件。
 *
 * 为什么不直接 git 拉：一次完整备份动辄几百 MB，只想看看「远端有什么」时
 * 不该先下载一遍。列目录用 Contents API（几百字节），确认要哪一份再去 git 拉。
 */

import { collectArchives } from './archive.mjs'

const TIMEOUT_MS = 20000

function api(path, token) {
  return `https://gitee.com/api/v5${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`
}

async function getJson(url, token) {
  let res
  try {
    res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (error) {
    const msg = String(error?.message || error)
    if (/timeout|aborted/i.test(msg)) throw new Error('Gitee 接口超时（20 秒）：网络或代理不通')
    throw new Error('Gitee 接口连不上：' + msg)
  }
  if (res.status === 401) throw new Error('Gitee 令牌无效或过期：去 Gitee 设置 → 私人令牌重新生成，填进面板「云备份」')
  if (res.status === 403) throw new Error('Gitee 拒绝了这次查询（403）：令牌可能没有 repo 权限，或触发了频率限制')
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Gitee 接口返回 HTTP ${res.status}`)
  try {
    return await res.json()
  } catch {
    throw new Error('Gitee 接口返回的内容读不出来')
  }
}

/**
 * 列出远端备份（按时间倒序）。
 * @returns {Promise<Array<{dir:string, zip:string, parts:string[], complete:boolean}>>}
 */
export async function listRemoteArchives({ owner, repo, token, limit = 20 }) {
  const root = await getJson(api(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/backups`, token), token)
  if (root === null) throw new Error(`仓库 ${owner}/${repo} 里没有 backups 目录：可能还没推送过备份`)
  if (!Array.isArray(root)) throw new Error('Gitee 返回的目录结构不对（backups 不是文件夹）')

  const dirs = root
    .filter((item) => item && (item.type === 'dir' || item.type === 'submodule') && /^aurabot-(?:backup|config)-\d{8}-\d{4}$/.test(String(item.name)))
    .map((item) => String(item.name))
    .sort()
    .reverse()
    .slice(0, Math.max(1, Math.min(50, Number(limit) || 20)))

  if (!dirs.length) return []

  // 逐个目录列文件。并发 4 个，避免一次打太多请求被限频。
  const entries = []
  for (let i = 0; i < dirs.length; i += 4) {
    const batch = dirs.slice(i, i + 4)
    const got = await Promise.all(batch.map(async (dir) => {
      const files = await getJson(api(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/backups/${encodeURIComponent(dir)}`, token), token)
      if (!Array.isArray(files)) return { dir, files: [] }
      return { dir, files: files.map((f) => String(f.name)) }
    }))
    entries.push(...got)
  }
  return collectArchives(entries)
}
