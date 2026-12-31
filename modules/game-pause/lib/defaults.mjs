// 用户可见的设置和默认值。paused/pausedAt 是内部运行状态，故意不放进 defaults 和 settings。

export const DEFAULTS = Object.freeze({
  pauseCommand: '',
  resumeCommand: '',
  pauseWords: [
    '先别操作',
    '先不要操作',
    '别操作了',
    '不要操作了',
    '停手',
  ].join('\n'),
  resumeWords: [
    '继续游戏',
    '游戏继续',
    '恢复操控',
    '可以继续操作',
    '可以操作了',
  ].join('\n'),
  commandTimeoutMs: 10000,
  commandCwd: '',
})

export const SETTINGS = [
  {
    key: 'pauseCommand',
    label: '暂停命令（主人提供的游戏操控接入方式）',
    type: 'text',
    hint: '默认空。收到暂停触发后立刻执行，用来关闭你那边的手柄输入、停止手柄映射/模拟器控制脚本，或调用游戏 mod 接口。命令不经过 shell，按空格和引号拆成程序与参数；带空格的路径请用双引号包住。留空时只能软暂停（只加规则约束她），无法强制切断输入。',
  },
  {
    key: 'resumeCommand',
    label: '恢复命令',
    type: 'text',
    hint: '默认空。收到恢复触发后执行。留空时只解除暂停状态；如果暂停命令停止了你的手柄映射/控制程序，需要你手动恢复它。',
  },
  {
    key: 'pauseWords',
    label: '暂停触发词（一行一个，也可用逗号分隔）',
    type: 'textarea',
    hint: '默认：先别操作、先不要操作、别操作了、不要操作了、停手。只认主人发送的消息，整句匹配（忽略首尾空白、句末标点和英文大小写）。也可以用 /游戏暂停 命令。',
  },
  {
    key: 'resumeWords',
    label: '恢复触发词',
    type: 'textarea',
    hint: '默认：继续游戏、游戏继续、恢复操控、可以继续操作、可以操作了。只认主人发送的消息；当前已暂停时整句匹配才恢复，否则不接管。也可以用 /游戏继续 命令。',
  },
  {
    key: 'commandTimeoutMs',
    label: '命令超时（毫秒）',
    type: 'number',
    min: 1000,
    max: 30000,
    hint: '默认 10000。暂停/恢复命令超过这个时间会被结束，并按失败处理。',
  },
  {
    key: 'commandCwd',
    label: '命令工作目录（可选）',
    type: 'text',
    hint: '默认空，使用 Aurabot 进程当前目录。如果你的脚本用相对路径，建议填绝对目录；更推荐在命令里直接写绝对路径。',
  },
]
