// 档位就是「模型文件 + 大概吃多少显存」两样东西。
// 面板里可以写成 JSON，也可以一行一个 `名字|路径|显存MB`，省得打引号。

function normalizeOne(raw) {
  if (!raw || typeof raw !== 'object') return null
  const name = String(raw.name ?? '').trim()
  const path = String(raw.path ?? '').trim()
  const vramMiB = Number(raw.vramMiB)
  if (!name || !Number.isFinite(vramMiB) || vramMiB <= 0) return null
  return {
    name,
    path,
    vramMiB,
    loadCommand: String(raw.loadCommand ?? '').trim(),
    unloadCommand: String(raw.unloadCommand ?? '').trim(),
    note: String(raw.note ?? '').trim(),
  }
}

/** 一行一个档位：名字|路径|显存MB|（可选）备注 */
export function parseLineProfiles(text) {
  const out = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const body = line.trim()
    if (!body || body.startsWith('#')) continue
    const parts = body.split('|').map((piece) => piece.trim())
    if (parts.length < 3) continue
    const one = normalizeOne({ name: parts[0], path: parts[1], vramMiB: parts[2], note: parts[3] })
    if (one) out.push(one)
  }
  return out
}

/** JSON 写法优先；解析不了再退回行式 */
export function parseProfiles(text) {
  const body = String(text ?? '').trim()
  if (!body) return []
  if (body.startsWith('[') || body.startsWith('{')) {
    try {
      const data = JSON.parse(body)
      const list = Array.isArray(data) ? data : [data]
      const mapped = list.map(normalizeOne).filter(Boolean)
      if (mapped.length > 0) return mapped
    } catch {
      // 掉下去按行式再试一次，面板里手写经常是半截 JSON
    }
  }
  return parseLineProfiles(body)
}

/** 按名字找档位，记不清大小写也能对上 */
export function pickProfile(profiles, name) {
  const list = Array.isArray(profiles) ? profiles : []
  const key = String(name ?? '').trim().toLowerCase()
  if (!key) return null
  return list.find((p) => p.name.toLowerCase() === key) || null
}

/** 给人看的档位表 */
export function describeProfiles(profiles) {
  const list = Array.isArray(profiles) ? profiles : []
  if (list.length === 0) return '还没配档位：面板里填一行「名字|路径|显存MB」就行'
  return list
    .slice()
    .sort((a, b) => a.vramMiB - b.vramMiB)
    .map((p) => `${p.name}（约 ${p.vramMiB} MB${p.path ? '，' + p.path : ''}）`)
    .join('\n')
}
