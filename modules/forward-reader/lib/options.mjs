// 设置项：默认值、面板表单、读出来的类型转换。index.mjs 只引用，不在这里改逻辑。

export const DEFAULTS = {
  enabled: true,
  protocol: 'auto',
  idParam: 'auto',
  prefetch: true,
  cacheMinutes: 10,
  maxNodes: 60,
  maxChars: 3000,
  lineChars: 300,
  showQq: true,
  showTime: false,
  showImages: true,
  depth: 1,
  markFailed: true,
}

export const SETTINGS = [
  { key: 'enabled', label: '展开合并转发', type: 'switch', hint: '关掉之后她只看到「[合并转发]」占位符，和没装这个模块一样' },
  {
    key: 'protocol',
    label: '协议端',
    type: 'select',
    options: [
      { value: 'auto', label: '自动 / 不确定' },
      { value: 'napcat', label: 'NapCat' },
      { value: 'lagrange', label: 'Lagrange' },
      { value: 'other', label: '其他 OneBot 实现' },
    ],
    hint: '主人先确认机器人接的是哪个协议端：只有实现了 get_forward_msg（转发消息节点 API）的协议端才拉得到正文。选错不会坏，只是自检提示不准确',
  },
  {
    key: 'idParam',
    label: '拉取参数名',
    type: 'select',
    options: [
      { value: 'auto', label: '自动逐个试' },
      { value: 'id', label: 'id' },
      { value: 'message_id', label: 'message_id' },
      { value: 'res_id', label: 'res_id' },
    ],
    hint: 'get_forward_msg 的参数名各协议端不一样。auto 会按协议端常见顺序逐个试，成功后记住能用的那个；只在协议端行为古怪时才需要手动指定',
  },
  { key: 'prefetch', label: '收到就先拉一份', type: 'switch', hint: '转发 ID 会过期（撤回、过期、风控），收到消息时先拉下来存着，之后展开更稳；关掉则展开时才现拉' },
  { key: 'cacheMinutes', label: '缓存几分钟', type: 'number', min: 1, max: 120, step: 1, hint: '拉到的正文和她还没展开的转发最多留多久，默认 10 分钟' },
  { key: 'maxNodes', label: '最多展开几条', type: 'number', min: 1, max: 200, step: 1, hint: '一条转发里最多列几层消息，默认 60；多出来的只记一句「还有几条」' },
  { key: 'maxChars', label: '最多多少字', type: 'number', min: 200, max: 12000, step: 100, hint: '整段展开的总字数上限，默认 3000；太长会挤占她的上下文' },
  { key: 'lineChars', label: '每条最多多少字', type: 'number', min: 40, max: 1000, step: 10, hint: '单条消息截断长度，默认 300' },
  { key: 'showQq', label: '带上 QQ 号', type: 'switch', hint: '写成「昵称(123456)：内容」，方便她分清同名的人；默认开' },
  { key: 'showTime', label: '带上时间', type: 'switch', hint: '节点里带时间时写成「19:40 昵称：内容」；默认关' },
  { key: 'showImages', label: '图片写成 [图片]', type: 'switch', hint: '关掉后图片、表情直接略过，只留文字；默认开' },
  { key: 'depth', label: '嵌套展开几层', type: 'number', min: 1, max: 3, step: 1, hint: '转发里套转发时展开到第几层，默认 1（只展开最外层），最多 3' },
  { key: 'markFailed', label: '读不到时留个记号', type: 'switch', hint: '拉不到正文时把占位符换成「[合并转发·没能读取]」，免得她以为转发是空的；默认开' },
]

const clamp = (value, min, max, fallback) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback)

/** 面板里的设置可能缺项、是字符串、被手改成越界值：这里统一成能直接用的形状。 */
export function optionsOf(settings = {}) {
  const s = { ...DEFAULTS, ...(settings || {}) }
  return {
    enabled: s.enabled !== false,
    protocol: pick(s.protocol, ['auto', 'napcat', 'lagrange', 'other'], 'auto'),
    idParam: pick(s.idParam, ['auto', 'id', 'message_id', 'res_id'], 'auto'),
    prefetch: s.prefetch !== false,
    cacheMinutes: clamp(s.cacheMinutes, 1, 120, DEFAULTS.cacheMinutes),
    maxNodes: clamp(s.maxNodes, 1, 200, DEFAULTS.maxNodes),
    maxChars: clamp(s.maxChars, 200, 12000, DEFAULTS.maxChars),
    lineChars: clamp(s.lineChars, 40, 1000, DEFAULTS.lineChars),
    showQq: s.showQq !== false,
    showTime: s.showTime === true,
    showImages: s.showImages !== false,
    depth: clamp(s.depth, 1, 3, DEFAULTS.depth),
    markFailed: s.markFailed !== false,
  }
}
