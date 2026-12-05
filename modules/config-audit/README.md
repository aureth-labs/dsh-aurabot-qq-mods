# 配置冲突自检（config-audit）

让她自己查出所有模块有没有打架。

## 起因

主人的原话：

> 让她检查所有模块是否有冲突，但她无法自行检查，而且起床时间出现了 6 点和 7 点不一致的情况。

这句话点出一个结构性问题：**同一个语义有多个来源，彼此不知道对方存在。**

以「起床时间」为例，配置里至少有五处：

```
ext.real-life.wakeAt       = "06:00"   ← 生理模块
speakUp.awakeFrom          = 6         ← 主动搭话
ext.purpose.awakeFrom      = (空)      ← 目的引擎
ext.autotelic.awakeFrom    = (空)      ← 自驱引擎
ext.idle-state.awakeFrom   = -1        ← 待机说明（-1 = 跟随）
```

**谁也不知道其他人在设什么。** 改一个忘一个，就会出现「6 点和 7 点不一致」。

## 它检查什么

### 1. 时间类配置（分组比对）

| 组 | 字段 |
|---|---|
| **起床时间** | `ext.real-life.wakeAt` / `speakUp.awakeFrom` / `ext.purpose.awakeFrom` / `ext.autotelic.awakeFrom` / `ext.idle-state.awakeFrom` |
| **睡觉时间** | `ext.real-life.sleepAt` / `speakUp.awakeTo` / `ext.purpose.awakeTo` / `ext.autotelic.awakeTo` / `ext.idle-state.awakeTo` |

判定：

- 只比「设了值」的字段（`-1` / 空串 表示跟随，不算冲突）
- 设了值的字段之间，**小时数不一致 → error**
- `24` 和 `0` 视为相同
- 值解析不了 → warn

### 2. 主动发消息的模块（抢额度）

| 模块 | 配额字段 |
|---|---|
| `speakUp.enabled` 主动搭话 | `speakUp.maxPerDay` |
| `ext.purpose.enabled` 目的引擎 | `ext.purpose.maxPerDay` |
| `ext.proactive-fill.enabled` 主动补一句 | `ext.proactive-fill.daily` |
| `ext.livin.enabled` 过日子 | `ext.livin.dailyMax` |
| `ext.rss-reader.enabled` 订阅推送 | `ext.rss-reader.shareLimit` |
| `ext.bili-dynamic.enabled` B站动态 | `ext.bili-dynamic.maxPerDay` |
| `ext.autonomy.enabled` 自主生活 | `ext.autonomy.dailyMax` |

判定：

- 同时开 **2 个 → warn**
- 同时开 **3 个 → error**
- 会显示配额加起来一天最多多少条

**为什么这是问题**：它们各算各的额度，不知道对方发过没有，可能同一时段连着发好几条。

### 3. 写记忆的模块（重复记）

`memory` / `memory-grade` / `history-vault` / `cross-chat-memory`

同时开 3 个以上 → warn。同一条对话会被记好几遍。

### 4. 存储后端不一致

如果 `ext.memory-grade.storage` 不是 `sqlite`，会提示：

> 它的「从插件记忆库同步」只支持 sqlite 后端，现在每次同步都会跳过并记一条警告。

这正是 `memory-grade` 那条 `同步插件记忆失败：目标库不是 sqlite（JSON 后端）` 的根因。

### 5. 模块运行时错误

从 `api.core.modules.status()` 读每个模块的 `error`，有错就报 error。

## 怎么用

### 让她查

```
你：模块有没有打架
她：（调 config_audit）
   「2 个要修、1 个留意
    【要修】起床时间不一致：出现了 2 个不同的值
      「生理模块的起床时间」= "06:00"（ext.real-life.wakeAt）
      「主动搭话的醒着起点（小时）」= 7（speakUp.awakeFrom）
    【要修】有 3 个模块会主动发消息
      「主动搭话」开着，每天最多 20 条
      「目的引擎」开着
      「主动补一句」开着，每天最多 3 条
      加起来一天最多 23 条」
```

### 命令

```
/体检              完整检查
/体检 时间         只看时间类
```

别名：`/audit`、`/冲突`。

### 两个工具

| 工具 | 作用 |
|---|---|
| `config_audit` | 完整检查（配置冲突 + 模块错误） |
| `config_audit_times` | 只看起床/睡觉时间 |

### 面板接口

| 接口 | 返回 |
|---|---|
| `GET /state` | 各等级数量 |
| `GET /report` | 完整报告（含渲染文本） |
| `GET /modules` | 所有模块的开关/运行/错误状态 |

## 设置

面板 →「配置冲突自检」页：

| 项 | 默认 | 说明 |
|---|---|---|
| 启用冲突自检 | **开** | 关掉后不检查、工具也撤掉 |
| 启动时自动查一次 | **关** | 开着会在日志里留一条体检结果 |
| 包含提示级项目 | **开** | 像「存储后端不一致」这类也列出来 |

## 会访问哪些网址

**没有。** 不联网、不下载、运行时不执行外部代码。

读的只有本进程里的：
- `api.config()` —— 整份配置（只读）
- `api.core.modules.status()` —— 模块清单和错误

**不写任何配置。** 这个模块是纯只读的体检工具，发现问题由你或她自己决定改不改。

## 能力声明

```json
"capabilities": ["plugin-config", "plugin-internals"]
```

- `plugin-config`：`api.config()` **只读**，用来比对配置值
- `plugin-internals`：`api.core.modules.status()` 读模块清单和运行时错误

**没有声明** `filesystem`（不写文件）、`network`（不联网）、`process`、`dynamic-code`。

## 测试

```sh
node --test test/audit.test.mjs
```

28 项，全部离线。覆盖：

- **基础工具**（点路径读值、`isUnset` 的各种哨兵、`toHour` 归一含 24→0、`sameTime`）
- **时间组比对**（一致 / 6点vs7点 / 只有没设值 / 三个不同值只报一次 / 解析不了 / 24与0等价）
- **主动模块重叠**（开1个不算 / 开2个warn / 开3个error / 配额相加 / 全关）
- **记忆写入重叠**（2个不算 / 3个warn）
- **存储后端**（json → info / sqlite 不报 / 没配不报）
- **全套**（真实场景 / 干净配置 / 空配置不炸）
- **渲染**（没冲突一句话 / 按级别分组 / summary）
- 规则表完整性

## 已知限制

- 时间比对只比**小时**，不比分钟。`06:30` 和 `06:00` 算一致
- 「主动模块重叠」不知道模块内部是否真的会发（比如 `purpose` 可能因为没素材一直沉默），只看开关
- 不检查 `ext` 里自定义模块的私有字段，只认内置和已知的几个

## 为什么不做「自动修复」

这个模块刻意**只读不写**。

自动改配置的风险：改错了你不知道，而且多个来源里「该以谁为准」是人的判断，不是代码能猜的。所以它只负责**告诉你哪几处不一致、各是什么值**，改哪个由你决定。

## 许可

MIT，见 [LICENSE](LICENSE)。
