// 注册所有聊天命令。默认只允许主人；普通用户命令显式声明 delegatable，
// 由 Aurabot 官方权限系统授权（当前官方委托仅支持私聊白名单），每条命令仍只操作调用者自己的上下文。

export function registerCommands(api, runtime) {
  const guard = (label, fn, { admin = false } = {}) => async (arg, msg) => {
    try { return await fn(String(arg ?? '').trim(), msg) } catch (error) {
      return runtime.commandError(label, error, { admin })
    }
  }
  const user = (name, desc, run, label = name) => api.command({
    name, desc, delegatable: true, run: guard(label, run),
  })
  const admin = (name, desc, run, { sensitive = false } = {}) => api.command({
    name, desc, delegatable: false, sensitive, run: guard(name, run, { admin: true }),
  })

  user('视频帮助', '视频感知怎么用、有哪些命令', (_arg, _msg) => runtime.commandHelp())
  user('视频状态', '查看视频识别开关、模型状态与最近视频', (_arg, msg) => runtime.commandStatus(msg))
  user('分析视频', '概括最近 / 引用的视频（不重复调用模型优先走缓存）', (_arg, msg) => runtime.commandAnalyze(msg, 'summary'))
  user('详细分析', '看时间线、人物、镜头、字幕及不确定信息', (_arg, msg) => runtime.commandAnalyze(msg, 'detailed'))
  user('视频摘要', '只要简短摘要', (_arg, msg) => runtime.commandAnalyze(msg, 'summaryOnly'))
  user('视频字幕', '看画面文字与语音转写', (_arg, msg) => runtime.commandAnalyze(msg, 'transcript'))
  user('视频评价', '看剪辑、构图、灯光和视觉效果', (_arg, msg) => runtime.commandAnalyze(msg, 'evaluation'))
  user('重新分析', '重新通过公开接口获取最近视频并强制再分析', (_arg, msg) => runtime.commandReanalyze(msg))
  user('分析片段', '只分析指定片段：/分析片段 00:05-00:10', (arg, msg) => runtime.commandSegment(arg, msg))
  user('清除视频缓存', '清除你自己的当前聊天缓存、上下文和保留原片', (arg, msg) => runtime.commandClear(arg, msg))
  user('视频用量', '查看今天的分析次数、缓存命中与 Token 用量', (arg, msg) => runtime.commandUsage(arg, msg))

  admin('开启视频识别', '主人专用：全局开启视频识别', (_arg, msg) => runtime.commandSetEnabled(true, msg))
  admin('关闭视频识别', '主人专用：全局关闭视频识别', (_arg, msg) => runtime.commandSetEnabled(false, msg))
  admin('测试视觉模型', '主人专用：用内置小图测试已配置的视觉模型', (_arg, msg) => runtime.commandTestVision(msg), { sensitive: true })
  admin('测试FFmpeg', '主人专用：检查 FFmpeg 和 FFprobe 是否可执行', (_arg, msg) => runtime.commandTestFfmpeg(msg), { sensitive: true })
  admin('视频配置状态', '主人专用：查看全部设置、模型和 FFmpeg 状态（密钥不显示）', (_arg, msg) => runtime.commandConfigStatus(msg), { sensitive: true })
}

