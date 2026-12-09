// 场景库的读取与合并：内置 data/scenes.json + 主人自己给的清单文件。
// 纯函数都注入 readFile，测试时不用碰真磁盘。

const KINDS = new Set(['real', 'fantasy'])

/** 一条场景洗干净。缺字段的给空值，不抛错——主人的清单不该让整个模块起不来。 */
export function normalizeScene(raw, index = 0) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const camera = s.camera && typeof s.camera === 'object' ? s.camera : {}
  const str = (v) => (typeof v === 'string' ? v.trim() : '')
  const list = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : [])
  const tags = list(s.tags)
  const name = str(s.name) || str(s.id) || `场景 ${index + 1}`
  const id = str(s.id) || name
  return {
    id,
    name,
    kind: KINDS.has(str(s.kind)) ? str(s.kind) : 'real',
    tags: tags.length ? tags : [name],
    time: str(s.time),
    weather: str(s.weather),
    place: str(s.place),
    camera: { height: str(camera.height), distance: str(camera.distance), framing: str(camera.framing) },
    light: str(s.light),
    palette: str(s.palette),
    outfit: list(s.outfit),
    hint: str(s.hint),
    memoryKeys: list(s.memoryKeys),
  }
}

/** 内置的 + 额外的；同一个 id 以额外的为准（主人想改哪条就改哪条）。 */
export function mergeScenes(builtin = [], extra = []) {
  const byId = new Map()
  for (const s of builtin) byId.set(s.id, s)
  for (const s of extra) byId.set(s.id, s)
  return [...byId.values()]
}

/** 从一段 JSON 文本里取场景数组。认 { scenes: [...] } 也认裸数组。 */
export function parseSceneFile(text) {
  let data
  try {
    data = JSON.parse(String(text || ''))
  } catch (error) {
    throw new Error(`场景清单不是合法 JSON：${error.message}`)
  }
  const list = Array.isArray(data) ? data : Array.isArray(data?.scenes) ? data.scenes : null
  if (!list) throw new Error('场景清单要是数组，或者 { "scenes": [...] }')
  return list.map((raw, i) => normalizeScene(raw, i)).filter((s) => s.name)
}

/**
 * 读场景库。readFile 注入（默认 fs.readFileSync，路径当 UTF-8）。
 * builtinFile 读不到就当作空库；extraFile 配了却读不到，记一条警告但不拦。
 */
export function loadScenes({ dir, extraFile = '', readFile }) {
  const joinPath = (a, b) => `${String(a).replace(/[\\/]+$/, '')}/${b}`
  const warnings = []
  let builtin = []
  try {
    builtin = parseSceneFile(readFile(joinPath(dir, 'assets/scenes.json')))
  } catch (error) {
    warnings.push(`内置场景库读不到：${error.message}`)
  }
  let extra = []
  const file = String(extraFile || '').trim()
  if (file) {
    try {
      extra = parseSceneFile(readFile(file))
    } catch (error) {
      warnings.push(`自定义清单读不到：${error.message}`)
    }
  }
  return { scenes: mergeScenes(builtin, extra), builtinCount: builtin.length, extraCount: extra.length, warnings }
}
