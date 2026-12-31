<!-- generated from docs/mechanisms.json by scripts/docs.mjs -->

# 此间 · 机制联动图

箭头表示前一项如何影响后一项。每条路径都受开关、场景和运行状态限制，不代表每次都会触发。

[生活如何延续](#overview) · [睡着后，哪些事会暂停？](#schedule) · [一份灵感怎样变成作品？](#creation) · [她如何记住这一天？](#growth) · [哪些内容可以发给谁？](#social) · [哪些能力来自宿主？](#host) · [功能索引](#list) · [乐子数值](#effects) · [全部联动](#links)

<a id="overview"></a>

## 生活如何延续

顺着一篇帖子的去向读。阅读感想既能成为作品的起点，也能留在今天的经历里。

```mermaid
flowchart TD
    n_body["身体与作息"]
    style n_body fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_life["选乐子"]
    style n_life fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_read["阅读探索"]
    style n_read fill:#fef3c7,stroke:#b45309,color:#172033
    n_idea["灵感池"]
    style n_idea fill:#fef3c7,stroke:#b45309,color:#172033
    n_book["小说"]
    style n_book fill:#fef3c7,stroke:#b45309,color:#172033
    n_art["画室"]
    style n_art fill:#fef3c7,stroke:#b45309,color:#172033
    n_record["完成记录"]
    style n_record fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_diary["私人日记"]
    style n_diary fill:#fce7f3,stroke:#be185d,color:#172033
    n_memory["原生记忆"]
    style n_memory fill:#fce7f3,stroke:#be185d,color:#172033
    n_chat["QQ 聊天"]
    style n_chat fill:#dcfce7,stroke:#15803d,color:#172033
    n_body -->|清醒后| n_life
    n_life -->|挑选| n_read
    n_read -->|感想| n_idea
    n_idea -->|构思| n_book
    n_book -->|封面或插图| n_art
    n_read -->|读完| n_record
    n_record -->|睡前取材| n_diary
    n_record -->|记录自身经历| n_memory
    n_diary -->|重读时复习| n_memory
    n_memory -->|聊起往事| n_chat
```

<a id="schedule"></a>

## 睡着后，哪些事会暂停？

清醒是常规活动的前提。恢复时，队列中的外发消息与错过的来信分别处理。

```mermaid
flowchart TD
    n_body["身体与作息"]
    style n_body fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_life["选乐子"]
    style n_life fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_rice["米缸预警"]
    style n_rice fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_runtime["运行调度"]
    style n_runtime fill:#ede9fe,stroke:#7c3aed,color:#172033
    n_mood["心情与精力"]
    style n_mood fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_record["完成记录"]
    style n_record fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_queue["消息队列"]
    style n_queue fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_missed["补回来信"]
    style n_missed fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_chat["QQ 聊天"]
    style n_chat fill:#dcfce7,stroke:#15803d,color:#172033
    n_diary["私人日记"]
    style n_diary fill:#fce7f3,stroke:#be185d,color:#172033
    n_body -->|清醒后| n_life
    n_rice -->|余额节流| n_runtime
    n_runtime -->|允许执行| n_life
    n_mood -->|调整兴趣| n_life
    n_life -->|完成后| n_record
    n_record -->|结算| n_mood
    n_body -->|暂离或睡眠| n_queue
    n_body -->|恢复后| n_missed
    n_queue -->|分批补发| n_chat
    n_missed -->|合并私聊| n_chat
    n_body -->|正式就寝| n_diary
```

<a id="creation"></a>

## 一份灵感怎样变成作品？

未选中的帖子不进入经历。生成观点、使用人物原型和视觉自查都有各自的启用条件。

```mermaid
flowchart TD
    n_read["阅读探索"]
    style n_read fill:#fef3c7,stroke:#b45309,color:#172033
    n_idea["灵感池"]
    style n_idea fill:#fef3c7,stroke:#b45309,color:#172033
    n_book["小说"]
    style n_book fill:#fef3c7,stroke:#b45309,color:#172033
    n_art["画室"]
    style n_art fill:#fef3c7,stroke:#b45309,color:#172033
    n_record["完成记录"]
    style n_record fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_belief["观点库"]
    style n_belief fill:#fef3c7,stroke:#b45309,color:#172033
    n_wiki["梗与百科"]
    style n_wiki fill:#fef3c7,stroke:#b45309,color:#172033
    n_dream["梦境"]
    style n_dream fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_diary["私人日记"]
    style n_diary fill:#fce7f3,stroke:#be185d,color:#172033
    n_paint["绘画引擎"]
    style n_paint fill:#fef3c7,stroke:#b45309,color:#172033
    n_memory["原生记忆"]
    style n_memory fill:#fce7f3,stroke:#be185d,color:#172033
    n_source["人物来源"]
    style n_source fill:#dcfce7,stroke:#15803d,color:#172033
    n_read -->|感想| n_idea
    n_idea -->|构思| n_book
    n_book -->|封面或插图| n_art
    n_art -->|画完| n_record
    n_read -->|可选提炼| n_belief
    n_wiki -->|百科标题| n_idea
    n_dream -->|非现实素材| n_idea
    n_diary -->|片段| n_idea
    n_idea -->|独立画| n_art
    n_art -->|请求出图| n_paint
    n_memory -->|星图选角| n_source
    n_source -->|记录原型| n_book
```

<a id="growth"></a>

## 她如何记住这一天？

私人日记保留自己的叙述。原生记忆按开关写入或复习，重读不会把往事算成今天发生的事。

```mermaid
flowchart TD
    n_record["完成记录"]
    style n_record fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_memory["原生记忆"]
    style n_memory fill:#fce7f3,stroke:#be185d,color:#172033
    n_chat["QQ 聊天"]
    style n_chat fill:#dcfce7,stroke:#15803d,color:#172033
    n_day["全天素材"]
    style n_day fill:#fce7f3,stroke:#be185d,color:#172033
    n_dream["梦境"]
    style n_dream fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_diary["私人日记"]
    style n_diary fill:#fce7f3,stroke:#be185d,color:#172033
    n_review["回看旧日记"]
    style n_review fill:#fce7f3,stroke:#be185d,color:#172033
    n_bond["关系发展"]
    style n_bond fill:#fce7f3,stroke:#be185d,color:#172033
    n_life["选乐子"]
    style n_life fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_record -->|记录自身经历| n_memory
    n_memory -->|聊起往事| n_chat
    n_chat -->|双方发言| n_day
    n_record -->|活动摘要| n_day
    n_dream -->|区分梦境| n_day
    n_day -->|睡前取材| n_diary
    n_diary -->|随机重读| n_review
    n_review -->|复习匹配项| n_memory
    n_chat -->|互动评估| n_bond
    n_bond -->|调整兴趣| n_life
```

<a id="social"></a>

## 哪些内容可以发给谁？

查阅、主动联系和公开发表是不同权限。群聊中的同人还要核对人物原型来源。

```mermaid
flowchart TD
    n_scene["场景权限"]
    style n_scene fill:#dcfce7,stroke:#15803d,color:#172033
    n_recall["查阅近况"]
    style n_recall fill:#fce7f3,stroke:#be185d,color:#172033
    n_record["完成记录"]
    style n_record fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_chat["QQ 聊天"]
    style n_chat fill:#dcfce7,stroke:#15803d,color:#172033
    n_source["人物来源"]
    style n_source fill:#dcfce7,stroke:#15803d,color:#172033
    n_share["分享近况"]
    style n_share fill:#dcfce7,stroke:#15803d,color:#172033
    n_bond["关系发展"]
    style n_bond fill:#fce7f3,stroke:#be185d,color:#172033
    n_speech["发言保护"]
    style n_speech fill:#dcfce7,stroke:#15803d,color:#172033
    n_book["小说"]
    style n_book fill:#fef3c7,stroke:#b45309,color:#172033
    n_space["QQ 空间"]
    style n_space fill:#dcfce7,stroke:#15803d,color:#172033
    n_art["画室"]
    style n_art fill:#fef3c7,stroke:#b45309,color:#172033
    n_memory["原生记忆"]
    style n_memory fill:#fce7f3,stroke:#be185d,color:#172033
    n_scene -->|限定查阅| n_recall
    n_record -->|已完成经历| n_recall
    n_recall -->|回答追问| n_chat
    n_source -->|限制目标群| n_share
    n_record -->|可公开近况| n_share
    n_bond -->|调整分享意愿| n_share
    n_share -->|检查间隔| n_speech
    n_speech -->|获准后发送| n_chat
    n_book -->|按章发表| n_space
    n_art -->|允许公开的配图| n_space
    n_space -->|成功后记忆| n_memory
```

<a id="host"></a>

## 哪些能力来自宿主？

虚线表示需要额外宿主补丁。市场版可独立运行，工具过滤还需策略模块提供名单。

```mermaid
flowchart TD
    n_host["AuraBot"]
    style n_host fill:#ede9fe,stroke:#7c3aed,color:#172033
    n_profile["人格存档"]
    style n_profile fill:#ede9fe,stroke:#7c3aed,color:#172033
    n_memory["原生记忆"]
    style n_memory fill:#fce7f3,stroke:#be185d,color:#172033
    n_mood["心情与精力"]
    style n_mood fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_debug["会话检查"]
    style n_debug fill:#ede9fe,stroke:#7c3aed,color:#172033
    n_audit["提示词审计"]
    style n_audit fill:#ede9fe,stroke:#7c3aed,color:#172033
    n_usage["用量统计"]
    style n_usage fill:#ede9fe,stroke:#7c3aed,color:#172033
    n_scene["场景权限"]
    style n_scene fill:#dcfce7,stroke:#15803d,color:#172033
    n_patch["可选宿主补丁"]
    style n_patch fill:#ede9fe,stroke:#7c3aed,color:#172033
    n_voice["Breeze 语音"]
    style n_voice fill:#ede9fe,stroke:#7c3aed,color:#172033
    n_body["身体与作息"]
    style n_body fill:#e0f2fe,stroke:#0284c7,color:#172033
    n_host -->|人格与主人| n_profile
    n_host -->|记忆服务| n_memory
    n_host -->|心情服务| n_mood
    n_host -->|会话请求| n_debug
    n_debug -->|按需检查| n_audit
    n_audit -->|独立调用| n_usage
    n_scene -->|插件工具与规则| n_debug
    n_patch -.->|继承工具过滤接口| n_host
    n_patch -.->|动态语气| n_voice
    n_patch -.->|目的引擎避让| n_body
```

<a id="list"></a>

## 功能索引

选择功能名可以查看对应源码入口。

### 自主生活

| 功能 | 如何运作 |
|---|---|
| [选乐子](lib/activities.mjs) | 按空闲时间、额度和间隔筛选活动。自主选择看上次活动时间，不展示兴趣分；兴趣权重保留在内部和面板。 |
| [身体与作息](lib/body/engine.mjs) | 角色设为男性时暂停生理周期。饥饿、精力和作息共同影响选择。睡眠、暂离和恢复积压期间暂停常规活动。睡眠和暂离时默认在授权私聊提示主动搭话只回 [沉默]。 |
| [完成记录](index.mjs) | 区分排队、失败和完成。画画先预约，完成后才结算次数。 |
| [心情与精力](lib/native.mjs) | 按活动调整精力与宿主心情。心情变化受冷却和每日额度限制。 |
| [米缸预警](lib/rice.mjs) | 按余额分级，可节省模型用量。低余额时可以沉默，确认断粮后有一次保底提醒。 |
| [消息队列](lib/body/outbound-queue.mjs) | 其他模块被拦下的消息按原会话暂存，恢复后分批处理。切换丢弃会清空队列。 |
| [补回来信](lib/body/index.mjs) | 只补回符合条件的真实私聊，独立于生理事件主动私聊。 |
| [梦境](lib/body/engine.mjs) | 梦境与真实经历分开标记，可作为创作素材。 |

### 阅读与创作

| 功能 | 如何运作 |
|---|---|
| [阅读探索](lib/reader.mjs) | 从贴吧、知乎、小红书选一篇读正文。保留读到的内容、摘要和感想，舍弃其他候选。 |
| [梗与百科](lib/knowledge/index.mjs) | 按场景提供梗知识和萌娘百科，本地数据与联网搜索互补。 |
| [观点库](lib/knowledge/beliefs.mjs) | 归纳与检索观点，可选模型重排，按当前场景筛选可引用的内容。 |
| [灵感池](lib/creative.mjs) | 区分阅读、日记、梦境及重读作品的素材。 |
| [小说](index.mjs) | 短篇一次写完，长篇按起承转合连载，续写时沿用计划和人物来源。 |
| [画室](lib/studio.mjs) | 启用后创作独立画、封面或章节插图。按人格分别限制每日成功任务和生图请求。 |
| [绘画引擎](lib/paint.mjs) | 按设置使用本地 Krea2 或原生生图，试画、失败请求和重画均计次。自查失败且额度充足时可重画一次。 |

### 记忆与关系

| 功能 | 如何运作 |
|---|---|
| [原生记忆](lib/life-memory.mjs) | 按人格记录自身经历。回看只复习匹配的已有记忆，不批量导入历史说说。 |
| [全天素材](lib/daybook.mjs) | 按会话区分双方消息，整理活动和感想，保留来源。 |
| [私人日记](lib/journal.mjs) | 正式就寝前写一次，可记流水账或聚焦一件事。小睡不触发。 |
| [回看旧日记](index.mjs) | 随机重读一篇，记录此刻感受。分享时只取允许公开的感受。 |
| [关系发展](lib/bond/relationship.mjs) | 根据互动调整关系，考虑体感干扰，按阶段开放关系建议。 |
| [查阅近况](lib/life-recall.mjs) | 用 life_recall 查已完成的活动、作品或阅读记录，按权限核对小说原句。joy_list 只列候选活动。 |

### 交流与分享

| 功能 | 如何运作 |
|---|---|
| [QQ 聊天](lib/scene.mjs) | 区分主人、白名单私聊和群聊，结合实际对话提供交流素材。 |
| [场景权限](lib/scene.mjs) | 按会话类型、级别与设置选择工具和使用规则。「在群里」单独控制，仅注入群聊。 |
| [分享近况](lib/sharing.mjs) | 在获准的渠道分享活动感受或创作动态，聊天不发送整篇小说。 |
| [发言保护](lib/speech.mjs) | 协调主动消息的间隔与并发，降低多个活动连续打扰的概率。 |
| [QQ 空间](lib/studio.mjs) | 按授权选择日常、情绪、梦境或作品。小说逐章发表，原创和同人分别授权。 |
| [人物来源](lib/creative.mjs) | 同人沿用原型来源，不能把群 A 成员的故事发给群 B。 |

### 管理与宿主

| 功能 | 如何运作 |
|---|---|
| [人格存档](lib/core/profile.mjs) | 按人格和主人切换生活数据，规则共享。恢复存档不撤回宿主记忆。 |
| [AuraBot](lib/native.mjs) | 提供人格、记忆、心情及会话能力。不同联动可分别启停。 |
| [运行调度](lib/runtime.mjs) | 结合运行状态、后台任务和资源限制决定何时执行。 |
| [会话检查](lib/debug-session.mjs) | 查看请求和可用的实际工具表。插件预览不能证明宿主最终放行。 |
| [提示词审计](lib/ai-audit.mjs) | 在轻量自检之外按需运行模型审计，标注冲突烈度与检查范围。 |
| [用量统计](lib/usage.mjs) | 统计插件独立调用，按宿主账本时间、模型与缓存用量估算 DeepSeek 峰谷费用。 |
| [Breeze 语音](lib/breeze.mjs) | 启用后处理语音合成。动态语气需要宿主解析支持。 |
| [可选宿主补丁](lib/native.mjs) | 市场版不附带。目的引擎调用前避让、继承工具过滤接口和动态语气需要对应补丁。 |

<a id="effects"></a>

## 乐子默认数值

完成活动时才结算。心情受冷却和每日限额影响，精力需启用生理系统。可在「概览 → 乐子清单 → 高级设置」调整。以下为新配置的默认值。

| 活动 | 心情 | 精力 |
|---|---:|---:|
| 刷贴吧 | +1 | -1 |
| 刷知乎 | +1 | -2 |
| 刷小红书 | +1 | -1 |
| 画画 | +3 | -8 |
| 写小说 | +2 | -5 |
| 吃点零食 | +1 | +3 |
| 放空休息 | +1 | +6 |
| 翻翻百科 | +1 | -2 |
| 回顾自己的作品 | +1 | -2 |
| 回看自己的空间 | +1 | -1 |
| 回看旧日记 | +1 | -1 |
| 胡思乱想 | +1 | -1 |

<a id="links"></a>

## 全部联动

| 来源 | 影响 | 去向 | 对应图 |
|---|---|---|---|
| 身体与作息 | 清醒后 | 选乐子 | [生活如何延续](#overview)、[睡着后，哪些事会暂停？](#schedule) |
| 选乐子 | 挑选 | 阅读探索 | [生活如何延续](#overview) |
| 阅读探索 | 感想 | 灵感池 | [生活如何延续](#overview)、[一份灵感怎样变成作品？](#creation) |
| 灵感池 | 构思 | 小说 | [生活如何延续](#overview)、[一份灵感怎样变成作品？](#creation) |
| 小说 | 封面或插图 | 画室 | [生活如何延续](#overview)、[一份灵感怎样变成作品？](#creation) |
| 阅读探索 | 读完 | 完成记录 | [生活如何延续](#overview) |
| 画室 | 画完 | 完成记录 | [一份灵感怎样变成作品？](#creation) |
| 完成记录 | 睡前取材 | 私人日记 | [生活如何延续](#overview) |
| 完成记录 | 记录自身经历 | 原生记忆 | [生活如何延续](#overview)、[她如何记住这一天？](#growth) |
| 私人日记 | 重读时复习 | 原生记忆 | [生活如何延续](#overview) |
| 原生记忆 | 聊起往事 | QQ 聊天 | [生活如何延续](#overview)、[她如何记住这一天？](#growth) |
| 米缸预警 | 余额节流 | 运行调度 | [睡着后，哪些事会暂停？](#schedule) |
| 运行调度 | 允许执行 | 选乐子 | [睡着后，哪些事会暂停？](#schedule) |
| 心情与精力 | 调整兴趣 | 选乐子 | [睡着后，哪些事会暂停？](#schedule) |
| 选乐子 | 完成后 | 完成记录 | [睡着后，哪些事会暂停？](#schedule) |
| 完成记录 | 结算 | 心情与精力 | [睡着后，哪些事会暂停？](#schedule) |
| 身体与作息 | 暂离或睡眠 | 消息队列 | [睡着后，哪些事会暂停？](#schedule) |
| 身体与作息 | 恢复后 | 补回来信 | [睡着后，哪些事会暂停？](#schedule) |
| 消息队列 | 分批补发 | QQ 聊天 | [睡着后，哪些事会暂停？](#schedule) |
| 补回来信 | 合并私聊 | QQ 聊天 | [睡着后，哪些事会暂停？](#schedule) |
| 身体与作息 | 正式就寝 | 私人日记 | [睡着后，哪些事会暂停？](#schedule) |
| 阅读探索 | 可选提炼 | 观点库 | [一份灵感怎样变成作品？](#creation) |
| 梗与百科 | 百科标题 | 灵感池 | [一份灵感怎样变成作品？](#creation) |
| 梦境 | 非现实素材 | 灵感池 | [一份灵感怎样变成作品？](#creation) |
| 私人日记 | 片段 | 灵感池 | [一份灵感怎样变成作品？](#creation) |
| 灵感池 | 独立画 | 画室 | [一份灵感怎样变成作品？](#creation) |
| 画室 | 请求出图 | 绘画引擎 | [一份灵感怎样变成作品？](#creation) |
| 原生记忆 | 星图选角 | 人物来源 | [一份灵感怎样变成作品？](#creation) |
| 人物来源 | 记录原型 | 小说 | [一份灵感怎样变成作品？](#creation) |
| QQ 聊天 | 双方发言 | 全天素材 | [她如何记住这一天？](#growth) |
| 完成记录 | 活动摘要 | 全天素材 | [她如何记住这一天？](#growth) |
| 梦境 | 区分梦境 | 全天素材 | [她如何记住这一天？](#growth) |
| 全天素材 | 睡前取材 | 私人日记 | [她如何记住这一天？](#growth) |
| 私人日记 | 随机重读 | 回看旧日记 | [她如何记住这一天？](#growth) |
| 回看旧日记 | 复习匹配项 | 原生记忆 | [她如何记住这一天？](#growth) |
| QQ 聊天 | 互动评估 | 关系发展 | [她如何记住这一天？](#growth) |
| 关系发展 | 调整兴趣 | 选乐子 | [她如何记住这一天？](#growth) |
| 场景权限 | 限定查阅 | 查阅近况 | [哪些内容可以发给谁？](#social) |
| 完成记录 | 已完成经历 | 查阅近况 | [哪些内容可以发给谁？](#social) |
| 查阅近况 | 回答追问 | QQ 聊天 | [哪些内容可以发给谁？](#social) |
| 人物来源 | 限制目标群 | 分享近况 | [哪些内容可以发给谁？](#social) |
| 完成记录 | 可公开近况 | 分享近况 | [哪些内容可以发给谁？](#social) |
| 关系发展 | 调整分享意愿 | 分享近况 | [哪些内容可以发给谁？](#social) |
| 分享近况 | 检查间隔 | 发言保护 | [哪些内容可以发给谁？](#social) |
| 发言保护 | 获准后发送 | QQ 聊天 | [哪些内容可以发给谁？](#social) |
| 小说 | 按章发表 | QQ 空间 | [哪些内容可以发给谁？](#social) |
| 画室 | 允许公开的配图 | QQ 空间 | [哪些内容可以发给谁？](#social) |
| QQ 空间 | 成功后记忆 | 原生记忆 | [哪些内容可以发给谁？](#social) |
| AuraBot | 人格与主人 | 人格存档 | [哪些能力来自宿主？](#host) |
| AuraBot | 记忆服务 | 原生记忆 | [哪些能力来自宿主？](#host) |
| AuraBot | 心情服务 | 心情与精力 | [哪些能力来自宿主？](#host) |
| AuraBot | 会话请求 | 会话检查 | [哪些能力来自宿主？](#host) |
| 会话检查 | 按需检查 | 提示词审计 | [哪些能力来自宿主？](#host) |
| 提示词审计 | 独立调用 | 用量统计 | [哪些能力来自宿主？](#host) |
| 场景权限 | 插件工具与规则 | 会话检查 | [哪些能力来自宿主？](#host) |
| 可选宿主补丁 | 继承工具过滤接口 | AuraBot | [哪些能力来自宿主？](#host) |
| 可选宿主补丁 | 动态语气 | Breeze 语音 | [哪些能力来自宿主？](#host) |
| 可选宿主补丁 | 目的引擎避让 | 身体与作息 | [哪些能力来自宿主？](#host) |

[返回使用说明](README.md)
