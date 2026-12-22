/**
 * style-mix —— 双平台风格融合
 * 做什么：主人把「QQ 这边的口吻」「抖音那边的口吻」和「怎么掺」写进一份风格档案，
 *   模块把档案塞进她的系统规则（api.rule）里，她按话头自己挑着说，不是逐句套模板。
 * 用到的接口：api.settings/saveSettings（设置表单）、api.rule（规则）、api.command（/风格）、api.config（读主人称呼、试运行状态）。
 * 外网：不访问任何网址；不读写文件（样式全在插件设置里）。
 * 契约：扩展接口 v1（api: 1）；capabilities: plugin-config（api.config 读插件配置）。
 */

/** 单个文本框最多收多少字（防一条超长文本把系统提示词撑爆） */
const MAX_FIELD = 2000

/** 默认档案：主人不改也能直接用 */
export const DEFAULTS = {
  enabled: true,
  scope: 'all', // all | private | social
  qqStyle: 'QQ 这边：短句，爱念叨两句，会顺手问一句吃没吃、早点睡；怼完会补半句人话。',
  douyinStyle: '抖音那边：短、冲、不解释，一句怼完就收尾，偶尔自嘲。',
  mixRule: [
    '按话头挑，别定公式：',
    '- 日常关心用 QQ 这边的腔调；',
    '- 被抬杠、被逗了用抖音那边的短冲；',
    '- 怼完可以接半句人话，别一路冲到底；',
    '- 一句里别两边都掺，看着像啥就说啥。',
  ].join('\n'),
  examples: [
    '吃没吃 别又拿面包糊弄',
    '叛逆怎么了，你养的是鱼又不是闺女',
    '行，那我就是条胖闺女，满意了？',
    '到了就好 面下肚了就行',
  ].join('\n'),
}

/** 面板自动生成设置表单 */
export const SETTINGS = [
  { key: 'enabled', label: '启用风格融合', type: 'switch', hint: '关了就还是原来的说话方式' },
  {
    key: 'scope', label: '管哪些聊天', type: 'select',
    options: [
      { value: 'all', label: '私聊和群聊都管' },
      { value: 'private', label: '只管主人私聊' },
      { value: 'social', label: '只管群聊和别人' },
    ],
  },
  { key: 'qqStyle', label: 'QQ 这头是什么口吻', type: 'textarea', hint: '写你感觉里的那个腔调，别写成口号' },
  { key: 'douyinStyle', label: '抖音那头是什么口吻', type: 'textarea', hint: '同上；可以带一两句代表句' },
  { key: 'mixRule', label: '怎么掺（不搞公式）', type: 'textarea', hint: '一行一条：什么场合偏哪边、哪些话可以怼完补半句' },
  { key: 'examples', label: '示例句子', type: 'textarea', hint: '一行一句。学的是语感，不是原样抄' },
]

const clip = (s) => String(s == null ? '' : s).trim().slice(0, MAX_FIELD)

/** 把设置整理成一份干净档案（各字段截断 + 去空行） */
export function normalize(raw = {}) {
  const pick = (k) => clip(raw[k] != null ? raw[k] : DEFAULTS[k])
  return {
    enabled: raw.enabled !== false,
    scope: ['all', 'private', 'social'].includes(raw.scope) ? raw.scope : DEFAULTS.scope,
    qqStyle: pick('qqStyle'),
    douyinStyle: pick('douyinStyle'),
    mixRule: pick('mixRule'),
    examples: pick('examples'),
  }
}

/** 这个 scope 要不要管这种聊天（kind: private | social） */
export function covers(scope, kind) {
  if (scope === 'all') return true
  if (scope === 'private') return kind === 'private'
  if (scope === 'social') return kind === 'social'
  return true
}

/** 拼注入规则的那段话；没启用或没内容就返回空串 */
export function buildRule(raw, kind = 'private') {
  const s = normalize(raw)
  if (!s.enabled) return ''
  if (!covers(s.scope, kind)) return ''
  const lines = []
  if (s.qqStyle) lines.push(s.qqStyle)
  if (s.douyinStyle) lines.push(s.douyinStyle)
  const ex = s.examples.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 12)
  if (!lines.length && !s.mixRule && !ex.length) return ''
  const out = ['【说话风格：两边掺着来（感觉，不是公式）】']
  out.push(...lines)
  if (s.mixRule) out.push('怎么掺：', s.mixRule)
  if (ex.length) out.push('主人给的例子（学语感，别原样抄）：', ...ex.map((x) => `- ${x}`))
  out.push('按话头自己挑，不用每句都掺；哪个场合像哪边，就照那边说。')
  return out.join('\n')
}

/** /风格 看到的摘要 */
export function summary(raw, extra = {}) {
  const s = normalize(raw)
  const scopeLabel = { all: '私聊和群聊', private: '只主人私聊', social: '只群聊和别人' }[s.scope] || s.scope
  return [
    `双平台风格融合：${s.enabled ? '开着' : '关着'}（${scopeLabel}）`,
    `QQ：${s.qqStyle || '（空）'}`,
    `抖音：${s.douyinStyle || '（空）'}`,
    `怎么掺：${(s.mixRule || '（空）').replace(/\n/g, ' / ')}`,
    `例子：${s.examples.split(/\r?\n/).filter((x) => x.trim()).length} 条`,
    ...(extra.note ? [extra.note] : []),
    '改内容去面板「已安装 → 双平台风格融合」；命令：/风格 开｜/风格 关｜/风格 重置',
  ].join('\n')
}

export default {
  id: 'style-mix',
  name: '双平台风格融合',
  version: '1.0.0',
  api: 1,
  description: '把 QQ 和抖音两边的口吻写成一份风格档案，塞进她的规则里按话头掺着说',
  defaults: DEFAULTS,
  settings: SETTINGS,

  setup(api) {
    const s = () => normalize(api.settings() || {})

    // 每轮都把档案递给她（kind: private 主人私聊 / social 群聊和外人）
    api.rule((kind) => buildRule(api.settings() || {}, kind === 'social' ? 'social' : 'private'))

    api.command({
      name: '风格',
      aliases: ['style', '风格融合'],
      desc: '/风格 —— 看现在的风格档案；/风格 开｜关｜重置',
      run: (arg) => {
        const a = String(arg || '').trim()
        if (!a || a === '看') {
          const cfg = api.config() || {}
          const note = `（总开关：${cfg.enabled === false ? '关' : '开'}；试运行：${cfg.dryRun ? '开' : '关'}；主人：${cfg.ownerName || '主人'}）`
          return summary(api.settings() || {}, { note })
        }
        if (a === '开' || a === 'on') { api.saveSettings({ enabled: true }); return '风格融合 开了' }
        if (a === '关' || a === 'off') { api.saveSettings({ enabled: false }); return '风格融合 关了' }
        if (a === '重置' || a === 'reset') { api.saveSettings({ ...DEFAULTS }); return '风格档案恢复默认了' }
        return '用法：/风格（看）；/风格 开；/风格 关；/风格 重置'
      },
    })
  },
}
