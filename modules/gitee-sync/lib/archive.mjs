/**
 * 备份包命名与分卷处理。
 *
 * 远端目录结构（插件推送时定下的，不能改）：
 *   backups/aurabot-backup-YYYYMMDD-HHMM/aurabot-backup-YYYYMMDD-HHMM.zip
 *   或超 95MB 时：同目录下 .zip.part01 / .zip.part02 / …
 *
 * 这里只做纯计算：认名字、排序、合并。读写文件由调用方负责，方便单测。
 */

/** 一份完整备份的 zip 文件名（插件 stageReceivedBackup 只认这个格式）。 */
export const ZIP_RE = /^aurabot-(?:backup|config)-\d{8}-\d{4}\.zip$/
/** 分卷：同一份备份被切开后，按 part 序号顺序拼接回来。 */
export const PART_RE = /^(aurabot-(?:backup|config)-\d{8}-\d{4}\.zip)\.part(\d+)$/
/** 远端目录名（每份备份一个文件夹）。 */
export const DIR_RE = /^aurabot-(?:backup|config)-\d{8}-\d{4}$/

/** `aurabot-backup-20261126-1011` → 2026-11-26 10:11（本地时间，只用于给人看）。 */
export function stampOf(name) {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(String(name))
  if (!m) return ''
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`
}

/** 时间戳 → 可比较的排序键；认不出来算 0，排到最后。 */
export function stampKey(name) {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(String(name))
  return m ? Number(m[1] + m[2] + m[3] + m[4] + m[5]) : 0
}

/**
 * 把目录里的文件名归成一份份备份。
 * 返回按时间倒序的 [{ dir, zip, parts, complete }]：
 *   dir      —— 远端文件夹名
 *   zip      —— 合并后要交给插件的 zip 文件名
 *   parts    —— 按序号排好的分卷文件名（整包时只有一个元素）
 *   complete —— 分卷是否从 part1 开始连续（缺卷时不能合并）
 */
export function groupFiles(dir, names) {
  const list = (Array.isArray(names) ? names : []).map(String)
  const whole = list.find((n) => ZIP_RE.test(n))
  if (whole) return [{ dir, zip: whole, parts: [whole], complete: true }]

  const parts = []
  for (const name of list) {
    const m = PART_RE.exec(name)
    if (m) parts.push({ name, zip: m[1], index: Number(m[2]) })
  }
  if (!parts.length) return []
  parts.sort((a, b) => a.index - b.index)
  const zip = parts[0].zip
  const sameZip = parts.filter((p) => p.zip === zip)
  // 分卷一定从 1 开始、序号连续，否则合并出来是坏包
  const complete = sameZip.every((p, i) => p.index === i + 1)
  const missing = []
  if (!complete) {
    for (let i = 1; i <= sameZip[sameZip.length - 1].index; i++) {
      if (!sameZip.some((p) => p.index === i)) missing.push(i)
    }
  }
  return [{ dir, zip, parts: sameZip.map((p) => p.name), complete, missing }]
}

/** 从一批 (文件夹, 文件名列表) 里理出全部备份，按时间倒序。 */
export function collectArchives(entries) {
  const out = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const dir = String(entry?.dir || entry?.name || '')
    if (!DIR_RE.test(dir)) continue
    for (const item of groupFiles(dir, entry?.files || [])) out.push({ ...item, at: stampKey(dir) })
  }
  out.sort((a, b) => b.at - a.at)
  return out
}

/** zip 文件头：`PK\x03\x04`（普通）或 `PK\x05\x06`（空包）。合并错位时能立刻发现。 */
export function looksLikeZip(buf) {
  if (!buf || buf.length < 4) return false
  return buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06)
}

/** 给人看的大小。 */
export function humanBytes(n) {
  const v = Number(n) || 0
  if (v >= 1024 * 1024 * 1024) return (v / 1073741824).toFixed(2) + ' GB'
  if (v >= 1024 * 1024) return (v / 1048576).toFixed(1) + ' MB'
  return Math.ceil(v / 1024) + ' KB'
}
