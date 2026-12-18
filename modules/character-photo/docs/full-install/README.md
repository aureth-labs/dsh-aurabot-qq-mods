# 模拟人生5 的完整互动配套

模拟人生的六页及其程序在市场模块 `character-photo` 内。启用完整互动还要让 Aurabot 把真实聊天回执交给恋爱模块，让 DSH 在每轮请求前加入生活和关系状态，并让记忆管理器按人格管理会话。此目录提供这些接口对应的精确源码适配、安装工具与第三方授权。

| 程序 | 匹配版本与用途 |
| --- | --- |
| Aurabot | 1.3.0-beta.1，官方提交 `4658460eb53d4870c8e65753d7d71be1cd95c9e2`。重建工具核对 379 个原文件，应用 48 处程序文件适配，覆盖宿主收发、人格归属、日记、图片和顶栏。 |
| DSH | 0.2.0-rc.2 的 `dsh-agent-loop`、`dsh-compaction-basic`、`dsh-llm-deepseek`。依次处理每轮投影、记忆压缩和恋爱结算的单次模型请求。 |
| 记忆管理器 | `persona-memory` 0.1.0-beta.8。提供原话归档、人格会话归属、记忆接管和重置接口。 |
| 模拟人生5 | `character-photo` 0.8.4，作者 Yobak。随附的恋爱和私聊收件箱由同一模块提供。 |

## 准备一个独立实例

使用 Node.js 24.18 或更高的 24.x、Git 和 npm。已有普通 Aurabot 1.3.0、已有聊天资料或其他设备专用改动时，另建 DSH 安装目录和配置实例，保留原来的程序与数据目录。两个仅配置名称不同、实际共用一处 SDK 的实例不能用于独立测试。启动时只给一个实例连接同一个 QQ 网关。

1. 取得与上表匹配的官方 Aurabot 源码。下载指定提交的源码压缩包并解压，或执行下列命令。Windows 使用 Git 时请保留官方文件原有的 LF 行尾。[上游源码压缩包](https://github.com/aureth-labs/dsh-aurabot-qq/archive/4658460eb53d4870c8e65753d7d71be1cd95c9e2.zip)

   ```sh
   git -c core.autocrlf=false clone --no-checkout https://github.com/aureth-labs/dsh-aurabot-qq.git aurabot-official
   git -C aurabot-official -c core.autocrlf=false checkout --detach 4658460eb53d4870c8e65753d7d71be1cd95c9e2
   ```

2. 准备独立的 DSH 0.2.0-rc.2 安装，找到其**实际运行时使用的** `node_modules/@deepseek-ai` 目录，内含表中三个包。关闭这个目标实例，保留其未改动的官方 SDK 供核验。若使用 pnpm，先确认三个包解析到此独立安装目录；安装器会替换解析后的程序文件。官方软件升级后须重新核对版本。
3. 在已下载或已安装的市场模块 `character-photo` 目录执行下列命令。参数依次为官方 Aurabot 源码的目录、一个尚不存在的输出目录、目标 DSH 实际使用的 SDK 目录。目录名含空格时保留引号。配套目录与模块分开放置时，可在最后增加第四个参数 `character-photo` 所在目录。

   ```sh
   node docs/full-install/prepare.mjs "/path/to/aurabot-official" "/path/to/sim-life-stack" "/path/to/isolated-dsh/node_modules/@deepseek-ai"
   ```

   准备工具核对三个 SDK 和两项模块的程序清单。随后生成 `sim-life-stack/aurabot` 和 `sim-life-stack/aurabot-data/modules`，在目标 SDK 目录原子替换三个公开适配文件，把旧 SDK 存入 `sim-life-stack/sdk-backup`。SDK 已匹配时沿用现状。输出目录只含配套宿主和新实例所需的程序。原有角色档案、相册和 QQ 网关设置继续保存在原实例。
4. 在输出目录执行以下命令打包宿主。第二条命令中的路径替换为第一条生成的本地 TGZ 绝对路径，`web` 替换为独立 DSH 实例使用的配置名。请用该独立实例的 `dsh` 命令，并让它使用自己的 `DSH_HOME`。

   ```sh
   npm pack ./aurabot --ignore-scripts
   dsh plugin --profile web add "/path/to/sim-life-stack/dsh-aurabot-qq-1.3.0-beta.1.tgz"
   ```

5. 为这次 DSH 启动设置环境变量 `AURABOT_DATA_DIR`，值为生成的 `sim-life-stack/aurabot-data` **绝对路径**。使用容器时，请在容器内安装、重启该实例，并使用容器内的路径。打开 Aurabot 后设置自己的 QQ 网关、主人及人格卡，然后在「记忆管理器」预检并决定接管，在「模拟人生5」选预设、启用并保存。真实图片转换还需要支持读图和参考图编辑的服务、自己的凭据及生成额度。自动恋爱结算需启用关系记录及自动结算，并配置可用的判定模型。
6. 在模块设置查看宿主兼容性。可在新实例发送一条主人私聊，检查「恋爱 → 相处记录」是否随该回合更新，再关闭和打开「顶栏」观察状态标签。安装了其他 DSH 记忆插件时先检查其对受管 Aurabot 会话的隔离支持。「跨会话记忆」请在记忆管理器接管前停用。额外社区模块的记忆写入适配按各自版本核对。

## 恢复 SDK

关闭此独立实例，使用原先的 SDK 目录与本次生成的备份目录执行。首次安装时 SDK 已经匹配的文件会保留原有状态。此操作只读写三个 SDK 程序文件。要恢复原服务，使用原先的宿主、配置、数据目录及网关；测试实例的数据可独立保留。

```sh
node docs/full-install/sdk/install.mjs restore "/path/to/isolated-dsh/node_modules/@deepseek-ai" "/path/to/sim-life-stack/sdk-backup"
```

`host/manifest.json` 记录上游提交、原件与目标 SHA-256；`sdk/manifest.json` 记录 npm 原包来源和每个适配文件的前后摘要。授权随 `host/LICENSE`、`sdk/*/LICENSE` 与 `memory/persona-memory/LICENSE` 提供。网络服务、网关和供应商账号由每位使用者自行配置。
