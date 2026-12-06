# 跨来源统一记忆（memory-bridge）

把说说、日记、B站、抖音归到同一处。被问起时她能一起答上来。

## 起因

主人的原话：

> 说说、日记、刷视频、自己发的B站分享图分散在不同记忆里互不相通，用户问起时她并不知道这些事。

### 现状：四个来源各写各的库

| 来源 | 文件 | 条数 | 结构 |
|---|---|---|---|
| 说说 | `modules-data/qzone-archive/qzone.json` | 29 | `{ at, text, tid, visibility }` |
| 日记 | `modules-data/local-diary/index.json` | 17 | `{ day, mood, summary, wishes[] }` |
| B站 | `bili.json` → `history` | 40 | `{ at, kind, title, bvid, text }` |
| 抖音 | `douyin.json` → `history` | 40 | `{ at, kind, title, awemeId, author, text }` |

**四个库结构都不一样，检索时也各查各的。**

所以「昨天写了什么日记」和「昨天刷了什么」在她脑子里是两件互不相干的事 —— 问「你昨天都干了什么」，她只能答出一部分。

## 它做什么

把它们归一成同一种形状，统一写进 `memory`（`kind: 'seen'`），并提供跨来源检索。

```
四个来源的原始 JSON
      ↓ 归一（统一成 { at, source, kind, text, title, meta }）
      ↓ 去重（同来源同 id 只留一条）
      ↓ 过滤（丢掉太轻的 like）
memory.addEvent({ kind: 'seen', text, meta, source: 'memory-bridge' })
      ↓
语义检索能找回 → 问「最近干了什么」能一起答
```

### 归一后的文本长什么样

| 来源 | 原文 | 归一后 |
|---|---|---|
| 说说 | `text: "今天做了个视频，二十六秒"` | `在空间发了一条说说：今天做了个视频，二十六秒` |
| 日记 | `day: "2026-12-05", mood: "心情不错", summary: "..."` | `2026-12-05 写了日记，那天心情：心情不错，写的是：...` |
| B站 watch | `title: "神界狱告", text: "这个顺序才是关键"` | `在 B 站看了《神界狱告》，当时想的：这个顺序才是关键` |
| B站 reply | `kind: "reply", title: "..."` | `在 B 站回复了《...》` |
| 抖音 | `title: "MC 造藏式宫殿", author: "狸小星"` | `在抖音刷到《MC 造藏式宫殿》，作者是 狸小星，当时想的：...` |

## 怎么用

### 她自己的工具

| 工具 | 作用 |
|---|---|
| `memory_bridge_search` | 跨来源搜（说说/日记/B站/抖音一起查） |
| `memory_bridge_recent` | 看最近各来源按时间混排 |
| `memory_bridge_sync` | 立刻同步（不用等定时） |

### 命令

```
/最近          看最近 24 小时各来源的事
/最近 48       看 48 小时内
/找过 猫       跨来源搜「猫」
```

别名：`/recent`、`/都干了啥`、`/bridge-search`。

### 面板接口

| 接口 | 返回 |
|---|---|
| `GET /state` | 各来源开关、游标、累计条数 |
| `GET /recent?h=24` | 最近条目 + 各来源统计 |
| `GET /search?q=猫` | 跨来源搜索结果 |
| `GET /sync` | 立刻同步 |

## 设置

面板 →「跨来源统一记忆」页：

| 项 | 默认 | 说明 |
|---|---|---|
| 启用 | **开** | |
| 归一说说 | **开** | |
| 归一日记 | **开** | |
| 归一 B 站 | **开** | |
| 归一抖音 | **开** | |
| 多久同步一次（分钟） | **15** | 5~120 |
| 往回看多少小时 | **48** | 1~168。日记一天一条，窗口要够宽 |
| 一次最多写几条 | **12** | 1~40 |

## 会访问哪些网址

**没有。** 不联网、不下载、运行时不执行外部代码。

读的只有四个本地文件：
- `modules-data/qzone-archive/qzone.json`
- `modules-data/local-diary/index.json`
- `bili.json`（只读 `history` 数组）
- `douyin.json`（只读 `history` 数组）

写的是自己的 `state.json`（游标）和调 `memory.addEvent()` 写记忆。

## 能力声明

```json
"capabilities": ["filesystem"]
```

- `filesystem`：写自己的 `state.json`，读上面四个数据文件

**没有声明** `network`（不联网）、`plugin-config`（只用 `api.settings()`）、`plugin-internals`（只用 `api.lazy('memory')` 这个公开接口）、`process`、`dynamic-code`。

> 需求里建议了 `plugin-internals`，但这个模块只用 `api.lazy('memory')` 和 `api.use('memory')` —— 都是 API.md 里列的公开接口，没用 `api.core` / `api.lib` / `api.dsh`，所以按实际行为没声明。

## 用了官方推荐的接口

API.md 第 369 行：

```js
memory.addEvent({ kind: 'seen', text, meta: { title, author, url, platform, id } })
```

> 它表示「她看过的内容」，不是作者对她说的话，不参与人物事实、画像污染

所以这些记忆**不会污染她的性格画像**，只是「做过什么」的记录。

## 和 watch-memory 的区别

| | watch-memory | memory-bridge |
|---|---|---|
| 覆盖 | 只有抖音和 B站 | **说说 + 日记 + B站 + 抖音** |
| 侧重 | 刷过的内容 | 所有来源统一 |
| 去重 | 按 id | 按 id |

两个可以同时开，`memory.addEvent` 有幂等性，不会重复写。

## 测试

```sh
node --test test/bridge.test.mjs
```

34 项，全部离线。覆盖：

- **来源定义**（四个来源字段完整、id 顺序）
- **归一 · 说说**（转文本 / 没正文返回 null / 超长截断）
- **归一 · 日记**（带心情和摘要 / 空返回 null）
- **归一 · B站**（watch / reply / 没标题）
- **归一 · 抖音**（带作者 / comment / 未知来源 / 空输入）
- **批量归一**（过滤 kind / since / 倒序 / limit / 同 id 去重 / 空输入）
- **检索**（标题权重 / 正文 / 跨来源 / 没命中 / 空查询 / 空列表）
- **统计**（按来源计数 / 空输入）
- **游标**（取最大 / 不比旧值小 / 空输入）
- 常量完整性、日期键

## 已知限制

- 依赖 `memory` 模块。它没开时写不了（会明说「memory 模块没开」）
- 依赖四个来源模块产生数据。哪个没开就跳过哪个
- 只在**同步时**才写记忆，所以刚发生的事到下次同步之间（最多 15 分钟）检索不到
- 归一文本有长度上限（说说 300 字、其他 120 字），很长的内容会被截断
- 不做语义归一 —— 同一个视频在 B站和抖音都刷过，会记成两条（id 不同）

## 许可

MIT，见 [LICENSE](LICENSE)。
