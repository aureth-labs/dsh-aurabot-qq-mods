# aurabot-mod-session-auto-rotate

Aurabot 用户模块：监控全部活跃会话（QQ 私聊、群聊、`system:*` 后台会话与 `dsh-plugin-autonomy` 自主小房间）的上下文水位，在达到 token 阈值且空闲足够久后自动归档旧会话并换绑新会话，减少大上下文冷启与跨模型切换成本。

## 主要特性

- **多帧 zstd 水位解析**：直接读取 `~/.dsh/sessions` 下的 `session.v4.jsonl.zstd`，按最近一次 `assistant/message` 的 `inputTokens + cacheReadTokens` 计算上下文大小，带 `mtimeMs + size` 轻量缓存，不常驻整段事件数组。
- **自动跳过已归档会话**：读取 `workspaceRegistry.archivedSessionIds`，跳过已在 DSH 中归档的旧映射，避免误报或重复轮换。
- **阈值 + 空闲 + 运行态门控**：默认达到 `450000` tokens 且空闲满 `30` 分钟且当前无运行中轮次时才触发换绑，避免打断热缓存。
- **QQ 与系统会话**：调用 `hub.resetChat(chatId)` 归档旧会话，下次消息自动开新会话并沿用现有 `seedHistory` 与记忆注入机制。
- **自主小房间零模型交接**：通过 `dsh-plugin-autonomy` 接口新建并切换小房间会话（同时同步模型与思考强度）；换绑前直接摘取最近 8 轮有效对话原文（过滤召回、提醒等 notice，带 `[MM-DD HH:MM]` 时间戳，上限 3000 字），在新会话首轮通过 `agent/pre-step` 一次性注入并标记已消费。
- **通知与命令**：实际换绑时合并发送一条私聊回执给主人。

## 安装

将本目录放入 Aurabot 用户模块目录（例如 `~/.dsh/plugins-data/aurabot/modules/session-auto-rotate`），Aurabot 会自动识别并加载。

> 运行环境要求 Node.js 24+（依赖内置 `zlib.zstdDecompressSync`）。

## 配置项（面板可调）

| 配置项 | 默认值 | 说明 |
| :--- | :---: | :--- |
| `enabled` | `true` | 启用自动换绑总开关 |
| `thresholdTokens` | `450000` | 上下文触发阈值（tokens） |
| `idleMinutes` | `30` | 空闲时长门槛（分钟） |
| `checkIntervalMinutes` | `5` | 巡检间隔（分钟；修改后重启模块生效） |
| `includeSystem` | `true` | 是否包含 `system:*` 后台会话 |
| `includeWorkroom` | `true` | 是否包含 `dsh-plugin-autonomy` 自主小房间 |
| `workroomSummary` | `true` | 小房间换绑时是否带入上一会话收尾原文 |
| `notifyOwner` | `true` | 发生换绑后是否私聊通知主人 |
| `autonomyApiBase` | `http://127.0.0.1:3301` | DSH Web / Autonomy 接口地址（若监听在内网地址请在此修改） |

## 命令

- `/轮换`（别名 `/会话轮换`、`/rotate`）：只读查看活跃会话当前上下文水位、空闲时长与状态。
- `/轮换 检查`：立即执行一次按阈值与空闲门槛门控的检查和换绑。

## 测试

```bash
node --check lib/session-inspect.mjs && node --check index.mjs
node --test test/index.test.mjs
```

## 联网与能力说明

- **联网目标（`network`）**：**不访问任何外部域名**。仅在开启 `includeWorkroom` 时请求用户配置的本地 `autonomyApiBase`（默认 `http://127.0.0.1:3301`）下的 `/api/dsh-autonomy/state` 与 `/api/dsh-autonomy/action`。
- **文件读写（`filesystem`）**：只读 `~/.dsh/sessions` 下的会话日志（`session.v4.jsonl.zstd`）与回退配置 `~/.dsh/autonomy/config.json`（仅提取 `wakeSession` / `wakeTitle`）；仅在模块数据目录读写 `workroom-handoff.json`。
- **插件配置（`plugin-config`）**：读取本模块设置及 `ownerQQ`（仅用于合并发送换绑回执给主人）。
- **内部对象（`plugin-internals`）**：使用 `api.core.hub.sessions()`、`api.core.hub.turnRunning()`、`api.core.hub.resetChat()`、`api.dsh.get('workspaceRegistry')`（过滤 `archivedSessionIds`）及 `api.dsh.on('agent/pre-step')`（仅在自主小房间新会话首轮一次性注入收尾原文）。
