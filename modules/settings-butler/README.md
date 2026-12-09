# 设置管家（settings-butler）

让她能看、能改插件里**几乎所有模块**的设置。

## 为什么需要它

插件自己的 `api.saveSettings()` 只能改**当前模块自己**的设置 —— `modules.js` 里那个 `[id]` 是硬编码的：

```js
saveSettings: writable('saveSettings', (patch) => {
  setConfig({ ...cfg, ext: { ...cfg.ext, [id]: { ...(cfg.ext?.[id] || {}), ...patch } } })
})
```

所以任何一个模块都改不了别人的设置。唯一的路子是 `api.setConfig()` 深合并，但那个接口**全开放** —— 直接给她等于能拆掉所有护栏。

这个模块就是那层护栏。

## 哪些能改，哪些不能

### 锁住的三个（主人指定）

| 模块 | 为什么锁 |
|---|---|
| `anti-ai` | 关掉后她说话会变机器味 |
| `speak-natural` | 关掉后说话不再收紧 |
| `memory` | 改错了记忆会丢 |

### 也锁住的基础设置

这些不是「模块」，改了会出事：

| 项 | 后果 |
|---|---|
| `ownerQQ` / `ownerLevel` / `ownerAuthorization` | 改了自己就成了主人，或把主人换掉 |
| `security` | 关掉 `dangerConfirm`、改 `ssrfMode`，等于拆掉护栏 |
| `modules` / `safeMode` | 能停掉任意模块，包括上面三个 |
| `gateway` / `qqApi` / `snowluma` | 改错了 QQ 连接断掉，她再也收不到消息 |

### 其余全部可改

`idle-paint`、`minigame`、`livin`、`bili-dynamic`、`real-life`、`rss-reader`、`autonomy`、`tophub`、`meme-wiki`、`smart-search`… 只要配置里有 `ext.<id>` 或顶层 `<id>`，就能读能改。

## 密钥字段一律屏蔽

这些名字的字段**永远不返回、永远不许写**：

```
apiKey / apikey / api_key / access_key / secret_key
cookie / token / secret / password / passwd / passcode
authorization / bearer / credential / privateKey / sessionKey
access_token / refresh_token
```

匹配规则是「任意前缀 + 敏感词结尾」，所以 `tavilyApiKey`、`xiaomiCookie`、`botToken`、`minimaxApiKey` 都能挡住。

同时排除了几个误伤：`tokenizer`、`maxTokens`、`tokenLimit`、`cookiesEnabled`。

她查设置时会看到 `"tavilyApiKey": "[已隐藏]"` —— 知道有这么个字段，但看不到值。

## 三个工具

| 工具 | 作用 |
|---|---|
| `module_list` | 列出所有模块，分成「能改」和「锁住」两组 |
| `module_settings` | 看某个模块的设置项和当前值（密钥已隐藏） |
| `module_set` | 改设置 |

### 用法示例

```
她：让我看看有哪些模块能调。
→ module_list
→ 「一共 62 个模块。能改的 52 个：idle-paint、minigame、livin…
   锁住的 10 个：memory（在保护名单里…）、security（是基础设置…）」

你：把闲置画画的间隔改成 90 分钟
她：→ module_settings { id: "idle-paint" }
   → 「idleMinutes（闲置多久画一张）：现在 40　10~720」
   → module_set { id: "idle-paint", patch: { idleMinutes: 90 } }
   → 「改好了。idleMinutes → 90」
```

## 主人命令

```
/设置                          看有哪些模块能改
/设置 idle-paint               看这个模块的全部设置
/设置 idle-paint idleMinutes=90   直接改
```

支持多个键值对：

```
/设置 speak-natural maxLines=2
```

（但 `speak-natural` 在保护名单里，这条会被拒绝 —— 用面板改。）

## 权限

默认**只有主人能改**（`requireOwner: true`）。

- 主人私聊：能看能改
- 群里别人：只能看，改会被拒绝，她会告诉对方「改设置只有主人能做」

关掉这个开关，任何人都能改 —— 不建议。

## 设置项

面板 →「设置管家」页：

| 项 | 默认 | 说明 |
|---|---|---|
| 启用设置管家 | **开** | 关掉后她既看不到也改不了 |
| 只允许主人改 | **开** | 关掉后任何人都能改 |

## 会访问哪些网址

**没有。** 不联网、不下载、运行时不执行外部代码。

读的只有本进程里的：

| 读什么 | 怎么读 |
|---|---|
| 整份配置 | `api.config()`（只读） |
| 模块清单 | `api.core.modules.status()` |
| 是不是主人这一轮 | `api.core.hub.turnSendersAllOwner(sessionId)` |

写只用 `api.setConfig()`，且只写 `ext.<id>` 这一层。

## 能力声明

```json
"capabilities": ["plugin-config", "plugin-internals"]
```

- `plugin-config`：读写插件配置（这是它的本职）
- `plugin-internals`：读 `api.core.modules` 和 `api.core.hub`

**没有声明** `network`（不联网）、`filesystem`（不读写文件）、`process`、`dynamic-code`。

## 安全设计

| 风险 | 怎么挡 |
|---|---|
| 她改自己的行为到「无限制」 | 三个核心模块锁死；基础设施项锁死 |
| 密钥泄露给她 | 正则匹配 + 递归过滤，读和写都挡 |
| 拼错键名写进一堆垃圾 | 键必须已存在，或在模块声明的 `settings` 里 |
| 类型改错（布尔改成字符串） | 跟现有值类型比对，或按声明校验 |
| 群里别人让她改 | `requireOwner` 默认开，非主人只能看 |
| 一次改太多导致崩 | 只写 `ext.<id>` 这一层，深合并，不动其他键 |

## 测试

```sh
node --test test/guard.test.mjs
```

30 项，全部离线：不读配置、不连插件。覆盖保护名单判定、基础设施拦截、密钥正则（含前缀写法与误伤排除）、递归过滤、配置路径推导（`ext` vs 顶层）、类型转换、范围校验、写回补丁拼装、模块清单分组。

## 许可

MIT，见 [LICENSE](LICENSE)。
