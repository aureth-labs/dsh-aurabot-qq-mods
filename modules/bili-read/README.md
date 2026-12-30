# B站视频解析

用户发来 B 站 BV 号、av 号或视频链接时，她不用登录、不用额外凭据，也能读到这条视频的**标题、UP 主、简介和字幕**，然后用自己的话回答或总结。

## 做什么

- 从文字里认出 BV 号、av 号、普通视频链接、`b23.tv` / `bili2233.cn` 短链，以及 `?p=2` 这种分 P 链接
- 读视频信息：标题、UP 主、时长、播放量、投稿日期、简介、分 P 列表
- 读字幕：优先中文（人工 CC 中文 → AI 中文 → 英文 → 其它），也可以指定语言或自动挑
- 长字幕截断并提示 `offset` 续读；超过默认字数时不会悄悄丢掉后半段
- 用户消息里带链接时，自动把读到的内容附到这一轮给她的上下文（可关）；失败也会附上失败原因，不让她瞎编
- 她也可以自己调用工具 `bili_read` 去读某个视频

不下载视频、不做语音转写、不读评论和弹幕。没有字幕的视频只能读到标题和简介，这一点会如实说明。

## 怎么用

### 直接发给她

把 BV 号或链接发到聊天里就行：

```text
看看这个 BV1Gf4y1y7wc
https://www.bilibili.com/video/BV1Gf4y1y7wc?p=2
https://b23.tv/AbC123
```

默认（`autoRead` 开着）会自动读取，并把标题、简介和字幕附到这一轮内容后面。一条消息里只自动读**第一个**认出的视频；要读别的，用工具或命令。

### 工具 `bili_read`

她自己决定什么时候读。工具参数：

| 参数 | 必填 | 说明 |
|---|---|---|
| `video` | 是 | BV 号、av 号或链接（支持 `b23.tv` / `bili2233.cn` 短链） |
| `part` | 否 | 分 P 序号，从 1 开始；不填用链接里的 `?p=`，没有就是第 1 P |
| `lang` | 否 | 字幕语言偏好：`zh`（中文优先，默认）/ `en` / `auto`；也可以填 `ja` 这类语言代码 |
| `offset` | 否 | 字幕从第几个字开始读，默认 `0`；用来续读长字幕 |
| `limit` | 否 | 这次最多返回多少字字幕；不填用设置里的 `maxChars` |

### 主人命令

```text
/bili-read BV1Gf4y1y7wc
/bili-read BV1Gf4y1y7wc 2
/bili-read https://www.bilibili.com/video/BV1Gf4y1y7wc?p=2
/bili-read https://b23.tv/AbC123
```

- 命令名 `bili-read`，别名 `读视频`、`读b站`
- 第二个参数是分 P（`2` 表示第 2 P）
- 命令回执用当前设置里的 `maxChars`，没有 `offset` 参数；要翻页读长字幕，用工具 `bili_read` 传 `offset`
- 默认仅主人可用（Aurabot 的主机命令权限规则；没有对别人开放）

### 设置页

Aurabot 面板里本模块的设置页（模块名「B站视频解析」）会自动生成表单，改完保存就生效，不用重载模块。

| 设置 | 默认值 | 说明 |
|---|---|---|
| 发链接自动读（`autoRead`） | 开 | 用户消息带 BV 号 / 链接时，自动把视频内容附到这一轮上下文 |
| 自动读最多等（`autoBudgetMs`） | `6000` 毫秒 | 自动读最多等这么久（1000～20000）；超时先放这一轮过去，后台读完会进缓存，下一轮或调用工具时直接用 |
| 字幕最多返回字数（`maxChars`） | `6000` 字 | 每次最多返回多少字字幕（500～30000）；超出会截断并提示用 `offset` 续读 |
| 简介最多展示字数（`descChars`） | `400` 字 | 0～2000；`0` = 完全不展示简介 |
| 字幕语言（`lang`） | `zh`（中文优先） | 可选 `zh` 中文优先、`en` 英文优先、`auto` 按可用字幕自动挑 |
| 内存缓存（`cacheMinutes`） | `30` 分钟 | 0～1440；同一个视频在缓存期内不重复请求 B 站；`0` = 不缓存 |

## 会访问哪些网址

只访问 B 站自己的接口，**不访问**其它域名，也没有第三方统计 / 上报：

| 网址 | 用途 |
|---|---|
| `https://api.bilibili.com/x/frontend/finger/spi` | 申请一个匿名设备号 `buvid3` |
| `https://api.bilibili.com/x/web-interface/nav` | 拿 WBI 签名用的 key（不用登录） |
| `https://api.bilibili.com/x/web-interface/wbi/view` 或 `https://api.bilibili.com/x/web-interface/view` | 视频标题、简介、UP 主、分 P 列表 |
| `https://api.bilibili.com/x/v2/dm/view` | 字幕轨列表（弹幕元数据接口里带着 `subtitle.subtitles`，匿名能拿到 AI 字幕和人上传的 CC 字幕） |
| `https://api.bilibili.com/x/player/v2` | 上面那个接口失败时的备用字幕轨接口 |
| `https://*.hdslb.com`（主要 `aisubtitle.hdslb.com`） | 下载字幕 JSON 正文 |
| `https://b23.tv/...`、`https://bili2233.cn/...` | 只解析短链跳转地址（看 `Location` 头，不读落地页内容，最多跟 3 跳） |
| `https://www.bilibili.com` | 只在回复里拼视频链接用，**不会请求**页面 |

接口返回的字幕地址会先校验：只接受 `https://` 且主机是 `hdslb.com` / `bilibili.com`（或其子域名），否则拒绝下载，免得不小心把带 `auth_key` 的地址发到别的主机。

### 隐私和边界

- **不读**插件配置、Cookie、本机文件，也不需要账号；不读写 `plugins-data/`
- 只发视频 ID / 分 P 参数和匿名 `buvid3` 给 B 站；QQ 消息里的其它文字、昵称、QQ 号不会发出去
- 匿名 `buvid3` 和字幕正文只在内存里，缓存不落盘，重启后清空
- 输出的视频内容和错误信息里不包含字幕地址的 `auth_key`（只保留语言、段数、正文）
- 不绕过验证码、风控、付费 / 充电 / 地区限制；读不到就报读不到
- 不做群发、加好友、发帖、评论、点赞、弹幕等任何写操作
- 字幕由 B 站 / UP 主提供，可能有识别错误；模块只负责把原文读回来，怎么总结由她自己来

## 能力声明

`module.json` 里只声明了 `network`（联网）。没有用到 `filesystem`、`process`、`dynamic-code`、`plugin-config`、`plugin-internals`：

- 不调用 `api.config` / `api.setConfig`，也不碰 `api.core` / `api.lib` / `api.dsh`
- 只使用插件公开接口：`api.on`、`api.tool`、`api.defineTool`、`api.command`、`api.rule`、`api.settings`、`api.log`
- 网络请求用 Node 自带的 `fetch`（走系统代理）；WBI 签名用 Node 自带的 `node:crypto` 做 MD5
- 没有 npm 依赖、没有构建步骤、没有运行时下载并执行代码

## 限制

- **不是所有视频都有字幕**：有的视频没字幕，有的字幕只对登录用户可见，还有的会被风控拦下；这些情况模块会直接说没读到，不会编内容
- 一条消息里自动读只会读**第一处**认出的视频；其它视频可以用工具或命令单独读
- 只读链接指定的那一 P，不会自动遍历所有分 P
- `B 站接口以后可能变`：接口行为变了会以「读不了 / 没取到」的形式暴露出来，不会静默假装成功
- 不读评论、弹幕、画面，也不下载视频做语音识别；没字幕时只有标题 / 简介可用

## 测试

```sh
node --test modules/bili-read/test/*.test.mjs
```

测试全部使用假接口（不联网、不需要登录），覆盖视频号 / 短链 / 分 P 解析、字幕轨选择、缓存、接口失败、工具和命令接线。

## 版本要求

- Aurabot 插件 `1.2.0` 或更高（扩展接口 v1）
- 模块 id：`bili-read`

## 许可

MIT。见 [LICENSE](LICENSE)。没有使用第三方代码或库。
