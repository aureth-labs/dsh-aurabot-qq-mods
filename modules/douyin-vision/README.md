# 抖音可见画面（douyin-vision）

让她真看见抖音画面。这个模块自己不截图，它守两处补丁——Aurabot 插件一升级，两处都可能被冲掉。

## 它守什么

1. **后台轮次能带图** — `.../dsh-aurabot-qq/src/chat/hub.js` 的 `runSystemTurn`。
   1.3.0 之后这个函数签名里没有 `images` 了，刷抖音、看抖音私信这些后台轮次传上来的截图会被静默丢掉
   （不报错、不打日志，表现就是「她只看得见标题」）。
   模块发现缺 `backgroundContent` / `images` 参数 / followup 里的调用，就把补丁写回去。

2. **抖音页的「画面」块** — `.../dsh-aurabot-qq/client/client.js` 的「内容平台 → 抖音」这一页。
   这里放张数与间隔（刷视频一套、私信分享的视频一套、一轮合计上限）、「让她看一个视频」和两处补丁的落点路径。
   插件升级会整个换掉 client.js，这块就没了，模块会按 `lib/panel-fragment.js` 补回去。

## 生效方式（两处都写在文件上）

- hub.js 补丁写好之后，**重载一次 Aurabot 插件**（或重启 DSH）才吃上。
- client.js 补丁写好之后，**刷新一次面板网页**就能看到。

模块做不到运行时接管：`api.core.hub` 是冻结对象，赋值会抛
`Cannot assign to read only property 'runSystemTurn'`。

## 配置（模块卡片里的自动表单）

| 键 | 默认 | 意思 |
| --- | --- | --- |
| `enabled` | 开 | 总开关 |
| `autoHeal` | 开 | 发现缺补丁就自动写回 |
| `checkMinutes` | 10 | 复查间隔（分钟） |
| `hubFile` | 空 | 留空自动找 hub.js |

## 路由

- `GET /aurabot/api/ext/douyin-vision/douyin-vision/state` — 两处补丁在不在、缺什么、上次备份是哪份
- `POST /aurabot/api/ext/douyin-vision/douyin-vision/heal` — 立刻检查并补回
- `POST /aurabot/api/ext/douyin-vision/douyin-vision/reveal` — 在资源管理器里选中文件，请求体 `{"which":"hub"}` 或 `{"which":"panel"}`

## 张数与间隔存在哪

在 `config.json` 的 `ext.douyin` 里，一个视频为单位：

| 键 | 范围 | 意思 |
| --- | --- | --- |
| `shotsBrowse` | 0～8 | 刷视频：每个视频截几张（0 = 只读标题和热评） |
| `shotGapSec` | 1～60 | 刷视频：几秒截一张 |
| `shotsShare` | 0～8 | 私信分享的视频：打开后截几张（0 = 只看私信里那张封面） |
| `shotGapShareSec` | 1～60 | 私信分享的视频：几秒截一张 |
| `shotsTotal` | 1～8 | 一轮合计最多带几张（模型侧上限就是 8） |

越界由刷抖音模块夹回合法范围，面板输入框失焦时也会夹一次。改完点抖音页下面的「保存设置」，下一轮生效。
秒数需要抖音模块 2.3.9+（低版本只认张数，间隔用它自己的默认）。

## 她自己的工具：`douyin_check_dm`

给她加了一个能主动去看私信的工具。之前「看私信」只有三个入口（定时轮、面板按钮、接口），她在聊天里说「我去看看私信」只是一句话，不会真去看。

- **只给主人私聊**（`level === 'full'`），群聊和别人看不到这个工具。
- 调用的是刷抖音模块导出的 `checkOwnerDms`（`api.use('douyin')`），所以要刷抖音模块在跑、且抖音是开着的。
- 快路径：忙锁、浏览器起不来这类几秒内就有结论，直接当工具结果返回。
- 慢路径：真开始翻消息和截图（几十秒到一两分钟），先回一句「我去看了，正在翻」，结束后用 `api.send` 在同一个聊天里通报「回了 N 条 / 没有新消息」。
- 工具注册在我们自己的模块里，刷抖音模块升级或被替换都不会把这条能力冲掉。

## 文件

- `index.mjs` — 模块入口：启动时查一次，之后按 `checkMinutes` 定时复查；注册 `douyin_check_dm` 工具
- `lib/heal.mjs` — hub.js 的检查与补丁（锚点唯一性不满足就整体放弃，不写文件）
- `lib/client.mjs` — client.js 的检查与补丁（同上，卡片整段比对，旧版会换成新版）
- `lib/panel-fragment.js` — 抖音页那块「画面」卡片的源码，补 client.js 时原样插入

## 网络行为

模块不联网。它只做三件事：读本机两份文件的文本、写回补丁（写前备份成 `<file>.bak-douyinvision-<时间戳>`）、
用 `explorer.exe /select` 打开资源管理器。

## 面板上能看补丁落在哪

抖音页那张「画面」卡片底部有「后台带图」「面板这块」两行，显示 hub.js / client.js 的完整路径，前面标着「在 ·」还是「缺补丁 ·」。
每行两个按钮：**复制**（路径进剪贴板）、**打开**（资源管理器里选中）。

## 从模块市场装

`module.json` 已按社区索引写好（id / version / capabilities / minPluginVersion 1.3.0）。
安装包内容就是本目录除 `.aurabot-cache/` 以外的文件，zip 根目录直接放 `module.json` 和 `index.mjs`。
