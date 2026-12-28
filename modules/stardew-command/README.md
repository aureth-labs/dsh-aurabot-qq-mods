# 星露谷听令（stardew-command）

让主人（和设置里白名单里的 QQ 朋友）在 QQ 里指挥她操作《星露谷物语》——**这次是真的在游戏里动手**，不是嘴上答应。

她在私聊里收到「去把农场浇一下」「走道上的杂草清一清」这类话时，先用只读工具看游戏里的真实状态，再把动作交给游戏侧模组的 MCP 服务器执行，最后按工具返回的真实结果回话：没做成就说没做成。

## 它需要什么

- Aurabot 插件 **1.3.0 或更高**（扩展接口 v1）
- Windows（只有「启动游戏」这一步限定 Windows；其它系统手动开好游戏后，状态和动作照样能用）
- 《星露谷物语》+ [SMAPI](https://smapi.io)
- 游戏侧模组 **Blind Whale Farmer（大肥鱼种白饭）**  
  <https://github.com/Darianliu23/dsh-stardew-blind-whale-farmer>  
  作者 Darianliu23，MIT。**本模块不分发它**，请按原帖安装进游戏的 `Mods/`。

模组的 `config.json` 里要保证 `"EnableMcp": true`，`"McpPort"`（默认 `18080`）和本模块设置里的端口一致。装好后启动一次游戏，SMAPI 控制台出现 MCP 服务器已启动即可；进入存档（农场）后才能执行动作。

## 怎么用

### 自然语言（主人私聊 / 白名单私聊）

直接对她说就行，比如：

- 「帮我把农场的作物浇一下」
- 「把走道上的杂草清一清」
- 「去海滩钓 3 竿鱼」

她会先 `stardew_status` 看状态，再用 `stardew_act` 执行，做完再确认。语音消息转成文字后走的是同一条路。

这些工具**只挂给私聊**：主人（`level === 'full'`），或者设置里「白名单 QQ」里的人（`level === 'social'` 且 `chat.kind === 'private'`）。群聊和别人拿不到。

### 白名单（可选，设置里填 QQ 号）

在面板「星露谷听令」的设置里找到 **白名单 QQ**，每行一个 QQ 号（也认逗号、顿号、分号、空格），保存后立即生效，不用重载：

- 留空（默认）：只有主人能用。
- 填了 QQ：这些人在**自己的私聊**里也能拿到 `stardew_status` / `stardew_act` / `stardew_help`，直接说人话就能指挥她操作游戏。
- 群聊永远不给这些工具；只按 QQ 号认人，昵称、群名片不算数。
- **白名单和主人拥有同样的动作权限**（包括会花钱、卖东西、睡觉的 `stardew_act` 动作），只加你信得过的人。

白名单用户要发斜杠命令 `/星露谷听令 …` 的话，模块这边是放行的（命令标了 `delegatable: true`，每次执行还会再查一次本模块白名单）；另外还需要在 Aurabot 的权限面板把这条命令授予他（Aurabot 自己的私聊白名单也照常需要）。只用自然语言指挥就不用这一步。

### QQ 命令（主人可用；白名单用户经授权后也可用）

| 命令 | 作用 |
|---|---|
| `/星露谷听令`、`/星露谷听令 状态` | 看连没连上，以及时间、钱、体力、地点的短摘要 |
| `/星露谷听令 启动` | 用 `gameDir` 里的 `StardewModdingAPI.exe` 启动游戏，等 MCP 起来，然后调模组的 `load_save` 读档 |
| `/星露谷听令 动作 <动作名> [JSON参数]` | 直接执行一个动作。例：`/星露谷听令 动作 water_crops`、`/星露谷听令 动作 move_to {"x":64,"y":15}` |
| `/星露谷听令 帮助 [关键词]` | 列出模组提供的动作名、参数和说明。例：`/星露谷听令 帮助 浇水` |
| `/星露谷听令 停止` | 调模组的 `cancel_action`，中止正在执行的长动作（比如钓鱼、下矿） |

别名叫 `/星露谷指令`。不认识的子命令会回用法提示。

### 设置（面板里「星露谷听令」的自动表单）

| 键 | 说明 | 默认值 |
|---|---|---|
| `port` | 游戏模组 MCP 端口，要和模组 `config.json` 的 `McpPort` 一致 | `18080` |
| `gameDir` | 有 `StardewModdingAPI.exe` 的那个文件夹（Steam 库里 `...\steamapps\common\Stardew Valley`）。只有「启动」会用到 | 空（不自动找） |
| `timeoutSeconds` | 一次动作 MCP 请求最多等多少秒。超时**不会重发**动作 | `120` |
| `maxStateChars` | 状态原文最多回给模型多少字，超出截断，省上下文 | `8000` |
| `whitelist` | 白名单 QQ：每行一个（也可用逗号/顿号/分号/空格分隔）。这些人在私聊里也能指挥她操作星露谷；只按 QQ 号认人，群聊不给用 | 空（只有主人） |

## 它会访问哪些网址

- **只有本机的游戏模组**：`http://127.0.0.1:<port>/mcp`（默认 `http://127.0.0.1:18080/mcp`），是本机回环地址。
- **不访问任何外网地址**，不把聊天内容、配置或 Cookie 发到外部服务。
- 游戏模组如果开着它自带的 AI（F8 那个），它自己会连它配置的模型地址——那不属于本模块。

## capabilities 为什么是这些

| 能力 | 用在哪 |
|---|---|
| `network` | 用 `fetch` 向本机 `127.0.0.1:<port>` 的 MCP 服务器发 JSON-RPC（读状态、执行动作、列工具、读档） |
| `filesystem` | 只读检查游戏目录：`StardewModdingAPI.exe`、`Mods/BlindWhaleFarmer/manifest.json`，以及读模组 `config.json` 里的 `McpPort` / `EnableMcp` 来做端口不一致之类的提示 |
| `process` | `/星露谷听令 启动` 用 `spawn` 拉起 `StardewModdingAPI.exe`；用 `tasklist` 判断游戏进程在不在跑 |

没有声明 `dynamic-code`、`plugin-config`、`plugin-internals`：没有 eval / 动态代码，不读写 Aurabot 的插件配置，只用公开的 `api.settings` / `api.defineTool` / `api.tool` / `api.rule` / `api.command` / `api.isOwner` / `api.log`，没有 `api.core`、`api.lib`、`api.dsh`。

## 几个注意

- **动作会真的改存档**。卖东西、花钱、送礼、睡觉（结束一天）这类动作，请先想清楚再说；她知道要先看状态，并且只按工具返回的结果回话。
- **白名单不是只读**：名单里的人能调用的就是同一套 `stardew_act` 动作，和主人一样能改存档；不放心就别加，或者用完从设置里删掉。
- **模组同一时间只做一个动作**。上一个还没做完时再发动作，模组会拒绝；本模块会回 `ok: false` 并告诉她「等它做完再试」，不会假装成功。
- **长动作会先回「还在执行」**。钓鱼、下矿这类动作超过约 45 秒时，模组先回一句「还在执行」，结果会在下一次 `get_state` 最前面；本模块会提醒她过会儿看状态、别重复执行。
- **超时不重发**。`timeoutSeconds` 到了还没回话，只会告诉她先去看状态，不会把同一个动作再发一遍。
- **标题画面不算在玩**。`get_state` 回「还没进入存档」时，状态工具返回 `ok: false`；可以发 `/星露谷听令 启动` 让她启动并读档（`load_save` 不传存档时优先读 AI 存档）。
- **和社区里的 `stardew`（自己玩）模块可以共存**，但别同时操作同一个游戏：那边在后台自己玩的时候，先用它的 `/收工` 叫停，再指挥这边。
- 游戏里按 F8 开着的自带 AI 和本模块会抢操作；用本模块时先别开它。
- 「启动」只对 Windows 做了实现；游戏已经开着（MCP 能连上）时，状态、动作这些不需要 gameDir。

## 目录与测试

```
modules/stardew-command/
├── module.json
├── index.mjs        # 只放模块定义和接线
├── README.md
├── LICENSE          # MIT
├── lib/
│   ├── mcp.mjs      # 本机 MCP 的 JSON-RPC 客户端（JSON / SSE）
│   ├── text.mjs     # 纯文本：存档判断、截断、帮助、摘要、错误文案
│   ├── launcher.mjs # 游戏目录检查、tasklist、spawn SMAPI
│   ├── game.mjs     # 把上面几个拼成 status / act / help / cancel / brief / launch
│   ├── commands.mjs # QQ 命令分发
│   └── settings.mjs # 设置默认值与归一化
├── test/            # node:test，全走假 fetch / 临时目录，不联网、不启动游戏
└── package.json     # 只有 test 脚本
```

测试：

```sh
cd modules/stardew-command
npm test
```

（或者回仓库根目录：`node --test "modules/stardew-command/test/*.test.mjs"`）

## 许可

MIT，见 `LICENSE`。游戏侧模组 BlindWhaleFarmer 的许可见其[原仓库](https://github.com/Darianliu23/dsh-stardew-blind-whale-farmer)。
