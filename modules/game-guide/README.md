# 游戏攻略 · game-guide

给 Aurabot 的 QQ 机器人加一个「游戏攻略库」：主人把游戏的任务、送货、菜谱、等级数据和攻略文档放进来（面板粘贴、文件导入，或者配置一个公网 JSON 地址同步），她在群里或私聊被问到游戏里的任务在哪接、要送什么货、菜谱怎么做、厨艺/钓鱼等级在哪看时，先查这个库，再按命中的原文回答；查不到就直说库里没有，不瞎编。

内置的「她也不知道」问题——问云穹港送货任务在哪接、菜谱和厨艺/钓鱼等级在哪看——都能靠主人导入的攻略数据回答。

## 能力

- `filesystem`：读写模块自己的数据目录 `plugins-data/aurabot/modules-data/game-guide/`（`data/*.json` 与 `guides/*.md|txt`）。
- `network`：只请求主人在模块设置里填的「远程数据地址」（GET 一个 JSON 文件）。
- 不用 `process`、`dynamic-code`、`plugin-config`、`plugin-internals`（不读插件配置/Cookie、不碰 `api.core`，面板接口的请求体由模块自己从 req 流读取）。

## 她会怎么用

- 工具 `game_guide_search`（任务 / 送货 / 菜谱 / 等级 / 攻略，可按类型过滤）：返回命中的条目、id，以及「已经查到了」还是「攻略库里没有、不要编」。
- 工具 `game_guide_get`：按 id 或名称取某一条的完整内容，返回末尾带来源文件。
- 工具 `game_guide_sync`（仅主人私聊）：按设置里的远程地址同步一次。
- 群聊可用（可在设置里关掉）；系统会话（自由时间/自驱）不开放查询工具。
- 规则会自动告诉她：有人问游戏任务/送货/菜谱/等级时先查库，按原文回答，没查到就直说。

## 主人怎么配置

在 Aurabot 面板「系统」分组下的「游戏攻略」页面（`panel.js`）里：

1. **导入攻略文档**：粘贴正文或选 `.md` / `.txt` 文件（2MB 以内），保存到 `guides/`；标题取第一行 `# 标题`，没有就用文件名/填写的标题。
2. **导入 JSON 数据**：粘贴 JSON 或选 `.json` 文件（2MB 以内），保存到 `data/<文件名>.json`；同一文件名会覆盖。
3. **远程同步（可选）**：填一个直接返回 JSON 的公网地址（http/https，不能带账号密码，不能是 localhost/内网，不能是重定向），点「保存地址」后点「同步远程」，或在 QQ 私聊发「攻略同步」。同步结果写入 `data/remote.json`，记录写入 `meta.json`。
4. **已导入文件**：看列表、删除（只允许删除 `data/*.json` 和 `guides/*.md|txt`）。
5. QQ 私聊发「攻略状态」可以看当前收录条数、分类、文件数和数据目录。

### JSON 数据格式

最外层是对象，数组字段是一类条目（字段名决定类型，也接受别名）：

| 字段名（别名） | 类型 | 说明 |
|---|---|---|
| `tasks`（`task`、`quests`、`quest`、`任务`） | 任务 | 任务在哪接、要送什么货 |
| `recipes`（`recipe`、`菜谱`、`食谱`） | 菜谱 | 做法、材料、等级要求 |
| `levels`（`level`、`等级`、`数值`、`等级表`） | 等级/数值 | 等级在哪看、数值表 |
| `guides`（`guide`、`攻略`、`攻略文档`） | 攻略 | 文字说明 |
| 其它数组字段 | 资料 | 照常收进库，按 `data` 类型 |

条目可以是对象或字符串。对象里用 `name` / `title` / `任务` / `名称` 等作标题，`id` / `编号` 作显式 id，`aliases` / `alias` / `keywords` / `关键词` 作额外搜索别名；其余字段原样展示。示例见 `assets/example-data.json`。

## 设置项

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 关掉后不提供查询工具，命令提示已关闭，不注入规则 |
| `remoteUrl` | 空 | 远程 JSON 地址；留空则完全离线，只用本地文件 |
| `maxResults` | 5 | `game_guide_search` 默认返回条数（1–10） |
| `maxResultChars` | 4000 | 单次工具结果最多多少字（1000–8000），超了截断 |
| `allowInGroup` | `true` | 关掉后只在主人私聊可用 |

## 会访问哪里

- 联网只发生在两种场景，且只对主人明确配置的 `remoteUrl` 发一个 `GET`（`Accept: application/json`、不带 Cookie、不自动跟随重定向、20 秒超时、最多 5MB，会拒绝解析到本机/内网 IP 的地址）：面板的「同步远程」/ QQ 命令「攻略同步」/ 主人私聊里的 `game_guide_sync` 工具。
- 不会上传聊天内容、消息、Cookie 或任何本地文件；不会主动向其它域名发请求。
- 不配置远程地址时完全不联网。

## 数据目录

`api.dataDir()` → `plugins-data/aurabot/modules-data/game-guide/`

- `data/*.json`：结构化数据（`remote.json` 为远程同步结果）
- `guides/*.md|txt`：攻略文档
- `meta.json`：上次远程同步时间、地址、条数

## 开发与测试

```bash
node --test modules/game-guide/test/*.test.mjs
npm run catalog
npm run check
npm run pack
```

测试目录 `test/` 不进发布包；测试全部用临时目录和假 fetch，不联网。

## 许可

MIT，见 `LICENSE`。
