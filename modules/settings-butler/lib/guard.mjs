// 设置管家的纯逻辑：保护名单、密钥过滤、类型校验、配置路径推导。
//
// 全部是纯函数，不碰 api、不读写文件，方便单测。
//
// 设计（按主人的要求）：
//   · 保护名单里的三个模块不许改：anti-ai / speak-natural / memory
//   · 其余模块都能改
//   · 密钥类字段永不返回、永不写入
//   · 有几个「会让她自己逃出权限」的基础设施项，即使不在保护名单里也不给改

/** 主人明确要求的保护名单：这三个不许改。 */
export const PROTECTED = ['anti-ai', 'speak-natural', 'memory']

/**
 * 基础设施保护：不是「模块」，改了会出事。
 *   ownerQQ / ownerLevel / ownerAuthorization —— 改了自己就成了主人，或把主人换掉
 *   security —— 关掉 dangerConfirm、改 ssrfMode，等于拆掉自己的护栏
 *   modules / safeMode —— 能停掉任意模块，包括上面三个保护名单
 *   gateway / qqApi / snowluma —— 改错了整个 QQ 连接断掉，她就再也收不到消息
 */
export const INFRA_PROTECTED = [
  'ownerQQ',
  'ownerLevel',
  'ownerAuthorization',
  'security',
  'modules',
  'safeMode',
  'gateway',
  'qqApi',
  'snowluma',
]

/**
 * 这些键名一出现就屏蔽，不管在哪个模块、哪一层。
 *
 * 两种写法都要认：
 *   1. 整名就是敏感词：apiKey / token / cookie
 *   2. 前缀 + 敏感词：tavilyApiKey / xiaomiCookie / botToken / minimaxApiKey
 * 所以第二条用「任意前缀 + 敏感词结尾」，但排除几个明显的误伤（tokenizer 之类）。
 */
const SECRET_RE = /^(?:.*(?:api_?key|access_?key|secret_?key|cookie|token|secret|password|passwd|passcode|authorization|bearer|credential|private_?key|session_?key|access_?token|refresh_?token))$/i

/** 白名单：名字里带敏感词但其实是普通配置的，放行。 */
const NOT_SECRET = new Set(['tokenizer', 'tokenizerModel', 'tokenLimit', 'maxTokens', 'maxTokensPerTurn', 'tokenCount', 'cookiesEnabled', 'cookieEnabled'])

/** 这个字段名是不是密钥类。 */
export function isSecretKey(key) {
  const k = String(key || '')
  if (!k) return false
  if (NOT_SECRET.has(k)) return false
  return SECRET_RE.test(k)
}

/** 模块能不能改。 */
export function isWritable(id) {
  const k = String(id || '')
  if (!k) return false
  if (PROTECTED.includes(k)) return false
  if (INFRA_PROTECTED.includes(k)) return false
  return true
}

/** 拒绝原因（给人看的一句话）。 */
export function denyReason(id) {
  const k = String(id || '')
  if (PROTECTED.includes(k)) return `「${k}」在保护名单里，不许改（这三个是主人特意锁住的）`
  if (INFRA_PROTECTED.includes(k)) return `「${k}」是基础设置，改了她会把自己锁在外面，不许改`
  return ''
}

/**
 * 递归去掉密钥字段。给模型看的内容一律先过这里。
 */
export function stripSecrets(value, depth = 0) {
  if (depth > 8) return '[过深]'
  if (Array.isArray(value)) return value.map((v) => stripSecrets(v, depth + 1))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (isSecretKey(k)) { out[k] = '[已隐藏]'; continue }
      out[k] = stripSecrets(v, depth + 1)
    }
    return out
  }
  return value
}

/**
 * 某个模块的当前设置：ext.<id> 优先，没有就看顶层 <id>。
 *
 * 插件自己的 api.settings() 读的是 ext.<id>（modules.js 第 623 行），
 * 所以写回一律写 ext；但像 memory 这种内置模块读的是顶层 config.memory，
 * 读取时两边都看一眼才不会显示成空。
 */
export function currentSettings(id, config = {}) {
  const fromExt = (config.ext || {})[id]
  const fromRoot = config[id]
  if (fromExt && typeof fromExt === 'object') return { ...(fromRoot || {}), ...fromExt }
  if (fromRoot && typeof fromRoot === 'object') return { ...fromRoot }
  return {}
}

/** 当前设置（去密钥版）。 */
export function currentSettingsSafe(id, config = {}) {
  return stripSecrets(currentSettings(id, config))
}

/** 值的类型名，用来做「别把布尔改成字符串」这类校验。 */
export function typeOf(v) {
  if (typeof v === 'boolean') return 'boolean'
  if (typeof v === 'number') return 'number'
  if (typeof v === 'string') return 'string'
  if (Array.isArray(v)) return 'array'
  if (v && typeof v === 'object') return 'object'
  return 'unknown'
}

/**
 * 校验一次修改请求。
 *
 * 规则：
 *   1. 模块不在保护名单里
 *   2. 不能改密钥字段
 *   3. 键必须已经存在（防止拼错键名写进一堆垃圾），或者是模块声明过的设置项
 *   4. 类型要和现有值一致（布尔还是布尔、数字还是数字）
 *
 * @param {string} id 模块 id
 * @param {object} patch 要改的键值
 * @param {object} current 当前该模块的设置
 * @param {Array} schema 模块声明过的 settings 定义（可空）
 * @returns {{ ok: boolean, error?: string, clean?: object }}
 */
export function validatePatch(id, patch, current = {}, schema = []) {
  if (!isWritable(id)) return { ok: false, error: denyReason(id) || `「${id}」不许改` }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: '要改的内容得是一个对象，比如 {"maxLines": 2}' }
  }

  const declared = new Map((Array.isArray(schema) ? schema : []).map((f) => [f.key, f]))
  const clean = {}

  for (const [key, raw] of Object.entries(patch)) {
    if (isSecretKey(key)) return { ok: false, error: `「${key}」是敏感字段，不能改` }

    const exists = Object.prototype.hasOwnProperty.call(current, key)
    const decl = declared.get(key)
    if (!exists && !decl) {
      const keys = Object.keys(current).filter((k) => !isSecretKey(k)).slice(0, 40)
      return {
        ok: false,
        error: `「${id}」里没有「${key}」这一项。现有的项：${keys.join('、') || '（空）'}`,
      }
    }

    const conv = coerce(decl, raw, exists ? current[key] : undefined)
    if (conv.error) return { ok: false, error: `「${key}」${conv.error}` }
    clean[key] = conv.value
  }

  if (!Object.keys(clean).length) return { ok: false, error: '没给要改的内容' }
  return { ok: true, clean }
}

/**
 * 按声明或现有值的类型，把输入转成正确的值。
 * 声明优先（有 min/max/options 就用），没有声明就跟现有值的类型走。
 */
export function coerce(decl, raw, currentValue) {
  // 有声明：按声明来
  if (decl) {
    const t = decl.type
    if (t === 'switch' || t === 'boolean') {
      const b = toBool(raw)
      if (b === null) return { error: '要是 true 或 false' }
      return { value: b }
    }
    if (t === 'number') {
      const n = Number(raw)
      if (!Number.isFinite(n)) return { error: '要是一个数字' }
      if (decl.min !== undefined && n < decl.min) return { error: `不能小于 ${decl.min}` }
      if (decl.max !== undefined && n > decl.max) return { error: `不能大于 ${decl.max}` }
      return { value: n }
    }
    if (t === 'select') {
      const opts = (decl.options || []).map((o) => (o && typeof o === 'object' ? o.value : o))
      const s = String(raw ?? '').trim()
      if (opts.length && !opts.includes(s)) return { error: `只能是 ${opts.join(' / ')} 之一` }
      return { value: s }
    }
    if (t === 'password') return { error: '是敏感字段，不能改' }
    // text / textarea
    return { value: String(raw ?? '') }
  }

  // 没声明：跟现有值类型
  const ct = typeOf(currentValue)
  if (ct === 'boolean') {
    const b = toBool(raw)
    if (b === null) return { error: '要是 true 或 false' }
    return { value: b }
  }
  if (ct === 'number') {
    const n = Number(raw)
    if (!Number.isFinite(n)) return { error: '要是一个数字' }
    return { value: n }
  }
  if (ct === 'array') {
    if (Array.isArray(raw)) return { value: raw }
    if (typeof raw === 'string') return { value: raw.split(/[\n,，]+/).map((x) => x.trim()).filter(Boolean) }
    return { error: '要是一个数组，或者用换行/逗号分隔的字符串' }
  }
  if (ct === 'object') return { error: '是嵌套对象，不能整体改，请改里面的具体字段' }
  if (ct === 'string') return { value: String(raw ?? '') }
  return { value: raw }
}

function toBool(raw) {
  if (typeof raw === 'boolean') return raw
  if (raw === 'true' || raw === '1' || raw === 1) return true
  if (raw === 'false' || raw === '0' || raw === 0) return false
  return null
}

/**
 * 拼出可以喂给 api.setConfig 的补丁。
 * 模块设置统一写 ext.<id>（和 api.saveSettings 的行为一致）。
 */
export function buildConfigPatch(id, clean, config = {}) {
  const cur = (config.ext || {})[id] || {}
  return { ext: { [id]: { ...cur, ...clean } } }
}

/**
 * 从模块 status 里挑出它的设置声明。
 * status() 的 settings 只对「用户模块」或「有定义的模块」返回，内置的可能为空。
 */
export function schemaOf(statusList, id) {
  const m = (Array.isArray(statusList) ? statusList : []).find((x) => x && x.id === id)
  return Array.isArray(m?.settings) ? m.settings : []
}

/** 把模块清单整理成「可改 / 受保护」两组，给模型看。 */
export function catalog(statusList, config = {}) {
  const list = Array.isArray(statusList) ? statusList : []
  const writable = []
  const locked = []
  for (const m of list) {
    if (!m || !m.id) continue
    const item = {
      id: m.id,
      name: m.name || m.id,
      enabled: m.enabled !== false,
      running: m.running || null,
      builtin: Boolean(m.builtin),
      fields: Object.keys(currentSettings(m.id, config)).filter((k) => !isSecretKey(k)).length,
    }
    if (isWritable(m.id)) writable.push(item)
    else locked.push({ ...item, reason: denyReason(m.id) })
  }
  return { writable, locked }
}
