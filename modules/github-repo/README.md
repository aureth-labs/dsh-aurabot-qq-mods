# GitHub 仓库访问（github-repo）

用主人给的 GitHub 令牌调 GitHub 官方 REST API：读公共仓库的目录、读文件内容、搜代码。三个只读工具只在**主人私聊**里给，令牌只存在插件设置里，不进日志也不进提示词。

## 做什么

- `github_list`：列仓库目录（不传 `repo` 就用默认仓库）
- `github_read`：读一个文件的内容（最多 12000 字，超了截断并注明）
- `github_search`：在 GitHub 上搜代码；带了 `repo` 就只搜这个仓库

## 怎么用

1. 面板「已安装 → GitHub 仓库访问」里填 **GitHub 令牌**（建议只勾 `public_repo`，或只读的细粒度令牌）和 **默认仓库**（`owner/name`）。
2. 在主人 QQ 私聊里直接让她看仓库，例如「帮我看看 aureth-labs/dsh-aurabot-qq-mods 的 modules 目录」。
3. 命令：`/gh` 看现在怎么配的（令牌只显示位数，不显示内容）。

## 设置项

| 键 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | switch | `true` | 关掉就不给工具、不发任何请求 |
| `token` | password | 空 | GitHub 个人访问令牌；面板不回显 |
| `repo` | text | 空 | 默认仓库 `owner/name`；工具不传 `repo` 时用它 |

## 会访问哪些网址

只访问 `https://api.github.com`（GitHub 官方 REST API）：`/repos/{owner}/{repo}/contents/...` 和 `/search/code`。不访问别的域名，不写任何文件。

## 用到哪些能力

- `network`：调 api.github.com
- `plugin-config`：`api.config()` 读总开关/试运行状态（`/gh` 摘要里显示）

## 注意

- 只读：没有写文件、开 PR、发评论之类的工具。
- 仓库名支持 `owner/name`、`https://github.com/owner/name` 和带 `.git` 的地址。
- 401 令牌无效、403 限流或没权限、404 仓库或路径不对，都会翻成一句人话回给她。

## 许可

MIT
