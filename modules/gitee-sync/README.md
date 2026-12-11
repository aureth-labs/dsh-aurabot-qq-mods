# Gitee 备份同步 v2

**只做模块 + 记忆的增量快照。** 全量备份推送已彻底停用。

> **v2 是破坏性升级**（从 v1.2.0 起）：不再有全量备份仓库、不再有「备份列表 / 备份拉取 / 备份恢复 / 备份推送」、快照仓库只保留一份 `current` 清单而不是按日期堆目录。升级前请读完下面的「从 v1 升级」。

## 做什么

| 命令 | 作用 |
|---|---|
| `快照推送` | 生成瘦身备份（模块 + 记忆）→ 按内容分块 → 只推 Gitee 上还没有的块，覆盖远端 `current` |
| `快照列表` | 看远端唯一的 `current` 快照 |
| `快照恢复 --mode slim --yes` | 从 `current` 恢复，模式 `slim / full / config / memory` |

面板在「系统 → Gitee 备份同步」，只有三项：模块设置、`刷新快照`、`生成并推送`。

**每天自动**：默认 17:00 只跑增量快照（设置 `autoSnapshot`，留空/off 关闭）。到点若当天没跑过会自动补一次。全量备份的定时打包与推送已由模块在宿主内关掉（`backup.remote.enabled=false`）。

## 从 v1 升级（破坏性）

v1 把仓库拆成「全量备份仓 + 快照仓」，快照按日期一个目录，模块启动还会读面板「云备份」那份配置。v2 全部砍掉：

| 变化 | v1 | v2 |
|---|---|---|
| 仓库 | 备份仓 `*-backup` + 快照仓 `*-snap` | 只填一个快照仓 |
| 快照清单 | `snapshots/snap-<日期>/` 多目录，index 留多份 | 只有 `snapshots/current/manifest.json` 一份 |
| 设置 | 依赖面板「云备份」的 owner/repo/token | 模块设置里自填 `owner/repo/branch/token` |
| 配置字段 | `snapshotRepo` / `snapshotBranch` | 已删除，`repo` 直接是快照仓 |
| 全量命令 | 备份列表 / 拉取 / 恢复 / 推送 | 全部移除 |
| 令牌来源 | 面板云备份配置 | 只认模块设置里的令牌 |

**升级步骤**：
1. 装 v2 后到模块设置填快照仓 `owner/repo/branch/token`（v2 首次启动会自动把 v1 的 `snapshotRepo`、`云备份`里的令牌搬过来）。
2. 确认面板顶部显示 `增量快照仓：<owner>/<repo>` 且令牌已保存。
3. 点一次「生成并推送」：会把远端 `snapshots/` 下所有日期目录删掉，只留 `current`。旧块 `chunks/` 不动，仍可复用。

**注意**：旧的全量备份 zip 不再被读取；如果只做过全量备份、从未做过快照，请先回到 v1 把需要的备份拉下来，再升 v2。远端旧日期快照目录会在第一次 v2 推送时被清理，不可恢复。

## 快照仓结构

```text
chunks/<sha前2>/<sha3-4>/<sha256>    按 2MB 切开的内容块（跨快照复用）
snapshots/current/manifest.json      唯一一份清单：文件 → 块列表
snapshots/index.json                 索引，只保留 current 一条
```

只有远端没有的块才上传。manifest 很小，第二次之后通常只传几 MB。恢复时按 manifest 把块拼回文件，生成只含目标文件的 zip 交给插件 `stageReceivedBackup`。

## 四种恢复模式

| 模式 | 会换掉什么 | 不碰什么 |
|---|---|---|
| `slim`（默认） | 配置、人格、模块代码与状态、记忆库、聊天流水、会话 | 媒体、浏览器资料、缓存 |
| `full` | 同上，模块数据不再过滤子目录 | 媒体、浏览器资料、缓存 |
| `config` | 配置、人格、模块代码与状态 | 记忆库、聊天流水 |
| `memory` | 记忆库、人格记忆、聊天流水、心情、目的状态 | 当前配置、模块代码 |

所有模式都**不会**写回媒体与浏览器资料：`data/xhs`、`data/douyin`、`data/stickers`、`data/imagegen`、`data/local`、`data/bili-shots`、`data/video-out`，以及任何层级的 `browser/`、`edge-profile/`、`Cache/`、`*.aurabot-cache/`、`node_modules/`。

`slim` 收什么（白名单）：

```text
data/config.json                  配置（快照里强制脱敏）
data/personas/ persona-look/      人格文件
data/modules/                     模块代码
data/modules-data/<模块>/         模块状态；scopeModules 可限定范围
data/memory.sqlite(-wal)          记忆库
data/sessions.json mood.json recall-log.json diary.json stats.json
data/chatlog/                     聊天流水，上限 60MB
data/purpose/ data/autotelic/     目的与自主状态
dsh-sessions/                     DSH 会话记录
```

恢复前插件会把当前文件挪到 `backups/pre-restore-<时间戳>/`；恢复要重启 DSH 才生效。

## 密钥不会以明文进快照

拆块前把 `data/config.json` 里的 `apiKey / token / password / cookie / secret …` 替换成 `***AURABOT-SECRET***`。恢复时用**本机当前**配置补回；新电脑没有就删掉字段等你自己填。

注意：插件自己生成的普通备份里 `config.json` 仍是明文，只有走快照路径才脱敏。

## 打包范围怎么定

`scopeModules` 留空时按：设置里的列表 → 上次推送记录（`scope.json`）→ 扫描 `modules-data/`。填 `memory,autotelic,meme-wiki` 可固定范围。

## 凭据

跑 git 时先 `-c credential.helper=` 清空 helper 列表（避开 Git Credential Manager 缓存的旧令牌），再挂一个只读环境变量的脚本。令牌不进命令行、不进 `.git/config`、不进脚本文件。

## 会访问什么

- `gitee.com`：Contents API 读写 `snapshots/index.json` 与 `current/manifest.json`；本机 `git` 对 `https://gitee.com/<owner>/<repo>.git` 浅克隆/推送。
- 本机：`~/.aurabot/gitee-snapshots/<owner>/<repo>`（快照镜像）、`modules-data/gitee-sync/cred.sh`（不含令牌）。

除此之外不向任何地址发送数据。备份含聊天记录，仓库必须保持私有。

## 限制

- 单块损坏不连坐：hash 对不上的文件会被跳过并记进 `dropped`，一个都拼不出来才报错。
- 固定 2MB 分块；追加型文件只变最后一块，SQLite 整文件换块。
- 旧块暂不自动回收。快照仓接近 Gitee 1GB 配额时，需要重建仓库。
- 单槽位意味着没有历史时间点可回滚，只有最新一份。

## 许可

MIT
