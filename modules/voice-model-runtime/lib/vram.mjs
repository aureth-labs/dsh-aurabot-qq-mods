// 显存这事儿嘴上说不清，得看 nvidia-smi 的真话。
// 这里只做两件事：把那张表读成数字，拿数字判断装不装得下。

/** 一行形如 `0, NVIDIA GeForce RTX 4060 Laptop GPU, 8188, 6123, 1800` */
export function parseSmiRow(line) {
  const parts = String(line)
    .split(',')
    .map((piece) => piece.trim())
  if (parts.length < 5) return null
  const index = Number(parts[0])
  const total = Number(parts[2])
  const used = Number(parts[3])
  const free = Number(parts[4])
  if (![index, total, used, free].every((n) => Number.isFinite(n))) return null
  return { index, name: parts[1], totalMiB: total, usedMiB: used, freeMiB: free }
}

/** 整段输出里挑出所有能认的行 */
export function parseSmi(text) {
  const rows = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    if (/name|NVIDIA-SMI|^GPU/i.test(line) && !/^\d/.test(line.trim())) continue
    const row = parseSmiRow(line)
    if (row) rows.push(row)
  }
  return rows
}

/** 多卡时按空闲最多的那张算，不跟自己过不去 */
export function bestGpu(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  return rows.slice().sort((a, b) => b.freeMiB - a.freeMiB)[0]
}

/**
 * 装不装得下。
 * headroom 是留给运行时的余量，不然刚好卡满会一路爆。
 */
export function canFit(needMiB, freeMiB, headroomMiB = 512) {
  const need = Number(needMiB)
  const free = Number(freeMiB)
  const head = Number(headroomMiB)
  if (!Number.isFinite(need) || !Number.isFinite(free)) return false
  return free - head >= need
}

/** 在档位里挑装得下的最大那个，挑不到返回 null */
export function pickFit(profiles, freeMiB, headroomMiB = 512) {
  const list = (Array.isArray(profiles) ? profiles : [])
    .filter((p) => Number.isFinite(Number(p.vramMiB)))
    .sort((a, b) => Number(b.vramMiB) - Number(a.vramMiB))
  return list.find((p) => canFit(p.vramMiB, freeMiB, headroomMiB)) || null
}

/** 一句话讲清显存 */
export function describeSmi(rows, headroomMiB = 512) {
  const gpu = bestGpu(rows)
  if (!gpu) return '没读到显卡信息，nvidia-smi 没给可用数据'
  const spare = gpu.freeMiB - Number(headroomMiB)
  return `${gpu.name}：共 ${gpu.totalMiB}，已用 ${gpu.usedMiB}，空 ${gpu.freeMiB}，扣掉余量还能装 ${Math.max(0, spare)}`
}
