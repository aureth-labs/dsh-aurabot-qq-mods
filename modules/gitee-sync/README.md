# Gitee 备份同步

插件自带的「云备份」只有一条腿：每天把备份推到 Gitee 私有仓库，但面板里没有「从 Gitee 拉回来」的入口——能双向的只有 WebDAV。

这个模块补上另一半：列出仓库里的备份、拉回本地、三种恢复模式，以及按内容分块的增量快照。插件升级不会覆盖它。

## 做什么

| 命令 | 作用 |
|---|---|
| `备份列表` | 列出 Gitee 仓库 `backups/` 里的备份（只读目录，不下载文件） |
| `备份拉取 1` | 把第 1 份备份下载到本机，不动当前数据 |
| `备份恢复 1 --yes` | 下载并暂存，重启 DSH 后换成这份（默认全量） |
| `备份推送` | 把本机最新备份推到 Gitee |
| `快照推送` | 生成瘦身备份 → 按内容分块 → 只推 Gitee 上还没有的块 |
| `快照列表` | 看远端增量快照 |
| `快照恢复 1 --mode memory --yes` | 从增量快照恢复，可选 `full / config / memory` |

序号按时间倒序，1 是最新的一份；也可以填日期片段，比如 `备份恢复 20261126 --yes`。

面板在「系统」分组的「Gitee 备份同步」页，按钮和命令等价。

## 三种恢复模式

| 模式 | 会换掉什么 | 不碰什么 | 适合 |
|---|---|---|---|
| `full` | 配置、人格、记忆、会话、模块、模块数据 | 无 | 换电脑 / 整机回滚 |
| `config` | 配置、人格文件、模块代码与模块状态 | 记忆库、聊天流水 | 只回滚配置和模块 |
| `memory` | 记忆库、人格记忆、聊天流水、心情、目的/自主状态 | 当前配置、模块代码 | 只回滚记忆，不覆盖当天配置 |

`memory` 模式会把**本机当前**的 `config.json` 放进恢复包，避免把配置一起回滚；记忆库仍然按备份时间点整组替换，所以备份时间点之后的记忆不会自动合并。恢复前插件会把当前文件挪到 `backups/pre-restore-<时间戳>/`，需要找回时去那里拿。

## 增量快照

增量快照不重复上传整包：

```text
chunks/<sha前2>/<sha3-4>/<sha256>   按 2MB 切开的文件块
snapshots/<id>/manifest.json         文件 → 块列表
snapshots/index.json                 快照索引
```

每次快照先生成一份备份包，再把包里的每个文件拆成块；只有远端没有的块才会写进 git。manifest 很小，所以第二次之后通常只传几十 KB 到几 MB。恢复时按 manifest 把块拼回文件，再生成只含目标文件的 zip 交给插件 `stageReceivedBackup`，三种模式共用同一条安全链路。

快照分块时会强制跳过浏览器资料目录（`data/xhs/edge-profile`、`data/douyin/edge-profile`），这类缓存常有 1GB 以上，且绑定当前电脑，恢复后本来就要重新登录。

### 为什么单独一个仓库

Gitee 免费私有仓库有 1GB 配额。全量备份仓累积几份后很容易超过限制，继续推会被 `pre-receive hook declined`。所以增量快照默认放在：

```text
<备份仓库名>-snap
```

例如 `your-name/aurabot-backup` → `your-name/aurabot-backup-snap`。模块会自动建私有仓；也可以在模块设置里用 `snapshotRepo` 指定别的名字。

## 密钥不会以明文进快照

增量快照在拆块前会把 `data/config.json` 里的 `apiKey / token / password / cookie / secret / accessToken …` 替换成 `***AURABOT-SECRET***`。恢复时用**本机当前**配置补回；本机也没有（新电脑）就删掉这个字段，等你自己重填。

这一步在模块里完成，不依赖宿主是否打过补丁，也不会修改插件安装目录里的任何文件。

## 顺带修好了一个坑

装了 Git for Windows 的机器，`system gitconfig` 里通常有 `credential.helper=manager`。Git Credential Manager 会缓存一份旧的 Gitee 令牌并抢先回答，插件用 `GIT_CONFIG_COUNT` 追加的 helper 抢不过它，于是令牌明明是对的却报 `Incorrect username or password (access token)`。

本模块跑 git 时先 `-c credential.helper=` 清空 helper 列表，再挂一个只读环境变量的脚本，令牌不进命令行、不进 `.git/config`、不进脚本文件。「备份推送」也走这条修好的路，所以推送比插件面板更可靠。

## 会访问什么

- `gitee.com`：列目录用 Contents API，下载走本机 `git` 对 `https://gitee.com/<owner>/<repo>.git` 的浅克隆。
- 本机文件：`~/.aurabot/gitee-mirror`（全量备份镜像）、`~/.aurabot/gitee-snapshots/<owner>/<repo>`（增量快照镜像）、`~/.aurabot/downloads`（只下载模式生成的 zip）、`modules-data/gitee-sync/cred.sh`（凭据脚本，不含令牌）。镜像特意放在插件数据目录外，否则会被插件的备份一起打进 zip。

除此之外不向任何地址发送数据。备份本身含聊天记录，仓库必须保持私有。

## 限制

- 恢复要重启 DSH 才生效，和面板导入备份一样。
- 第一次拉取会把整个仓库下载到本机镜像；之后只拉增量。空间紧张时可以直接删掉镜像目录，下次会重新下载。
- V1 增量快照使用固定 2MB 分块；追加型文件（聊天流水）只变最后一块，SQLite 小文件会整文件换块。
- 快照索引默认保留 3 份（跟随「云备份」里的保留份数）；旧 manifest 会被清掉，块暂不自动回收。Gitee 快照仓如果接近 1GB，需要重建仓库或清理历史。
- 单份全量包合并后需在 2GB 以内（Node 单个 Buffer 的限制）；更大的备份请在面板「备份」页直接导入 zip。
- 分卷必须从 `part01` 开始连续，缺卷的备份会拒绝恢复，不会生成坏包。

## 许可

MIT
