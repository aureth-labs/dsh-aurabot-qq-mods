// 设置默认值和归一化。纯函数，方便测试。

export const DEFAULTS = Object.freeze({
  port: 18080,
  gameDir: '',
  timeoutSeconds: 120,
  maxStateChars: 8000,
  whitelist: '',
})

export const SETTINGS = Object.freeze([
  {
    key: 'port',
    label: '模组 MCP 端口',
    type: 'number',
    min: 1,
    max: 65535,
    step: 1,
    hint: '要和游戏里 BlindWhaleFarmer 的 config.json 里的 McpPort 一致，默认 18080',
  },
  {
    key: 'gameDir',
    label: '游戏目录',
    type: 'text',
    hint: '有 StardewModdingAPI.exe 的那个文件夹（Steam 库里 ...\\steamapps\\common\\Stardew Valley）。只有「/星露谷听令 启动」会用到；留空就不能启动游戏',
  },
  {
    key: 'timeoutSeconds',
    label: '一次动作最多等多少秒',
    type: 'number',
    min: 10,
    max: 600,
    step: 5,
    hint: '默认 120。游戏模组做久了会先回“还在执行”，结果要去状态里看；超时不会重发动作',
  },
  {
    key: 'maxStateChars',
    label: '状态最多返回多少字',
    type: 'number',
    min: 500,
    max: 30000,
    step: 500,
    hint: '默认 8000。游戏状态原文很长，超出会截断，省她的上下文',
  },
  {
    key: 'whitelist',
    label: '白名单 QQ',
    type: 'textarea',
    hint: '每行一个 QQ 号，也可以用逗号、顿号或空格分隔。填了以后这些人在私聊里也能指挥她操作星露谷；留空就是只有主人能用。群聊仍然不给用',
  },
])

const clampInt = (value, fallback, min, max) => {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** 面板里的值可能是字符串；统一成合法数字，坏值退回默认值。 */
export function normalizeSettings(raw = {}) {
  return {
    port: clampInt(raw.port ?? DEFAULTS.port, DEFAULTS.port, 1, 65535),
    gameDir: String(raw.gameDir ?? '').trim(),
    timeoutSeconds: clampInt(raw.timeoutSeconds ?? DEFAULTS.timeoutSeconds, DEFAULTS.timeoutSeconds, 10, 600),
    maxStateChars: clampInt(raw.maxStateChars ?? DEFAULTS.maxStateChars, DEFAULTS.maxStateChars, 500, 30000),
    whitelist: String(raw.whitelist ?? ''),
  }
}

/** 把「白名单 QQ」那段文字拆成 QQ 号集合（换行 / 逗号 / 顿号 / 分号 / 空格都认）。 */
export function whitelistIds(text) {
  const ids = new Set()
  for (const part of String(text ?? '').split(/[\s,，、;；]+/)) {
    const id = part.trim()
    if (/^\d+$/.test(id)) ids.add(id)
  }
  return ids
}

export function isWhitelisted(settings, userId) {
  const id = String(userId ?? '').trim()
  if (!id) return false
  return whitelistIds(settings?.whitelist).has(id)
}
