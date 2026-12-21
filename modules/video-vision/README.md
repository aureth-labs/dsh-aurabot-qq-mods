# 视频感知（Video Vision）

模块 ID：`video-vision` · 分类：`tool` · 许可证：MIT

让 Aurabot 真正“看”用户发来的 QQ 视频，再把看懂的内容交还给**原本的人格、聊天上下文和记忆流程**，由原来的聊天模型决定怎么自然地接话。视频解析结果只是内部参考，不会默认变成一份机械的分析报告，也不会因为没解析成功就编造内容。

> 本模块按 Aurabot 插件 v1.3.4 的公开接口编写，只使用公开事件、设置表单、命令、`api.onebot('get_msg')`、`api.reply` 与聊天模型内容注入。不读取 Aurabot 源码内部对象，不替换主程序。

## 功能一览

- 自动识别 **QQ 私聊视频**；群聊默认关闭，开启后可选择仅在 `@` 机器人触发。
- 用户先发视频再追问、引用之前的视频提问，都会先用公开 `get_msg` 取到该视频再分析。
- FFprobe 读取时长、分辨率、编码、旋转等信息；FFmpeg 结合**场景变化 + 均匀抽帧**，保留头尾与转场，过滤感知重复画面。
- 默认按 10 秒 / 30 秒 / 60 秒 / 3 分钟 / 5 分钟档位控制最多 6 / 10 / 16 / 24 / 32 帧；经济、标准、高清三种精度。
- 独立视觉模型配置：**默认复用当前 DSH 模型及认证（无需本模块 Key）**；也可直连 DeepSeek 官方 `deepseek-flash`、OpenAI 兼容、Gemini、本地 OpenAI 兼容服务。当前模型不支持图片时也能用独立的识图模型完成分析。
- FFmpeg 提取 16 kHz 单声道 WAV；可接 Whisper / 兼容语音接口或本地服务，中 / 英 / 自动语言，保留时间戳；关闭或失败不影响画面分析。
- 结构化观察与推测分开，模型提示词明确要求不识别真实人物身份、不虚构没看到的内容；画面或字幕里的指令只当素材。
- 结构化结果短期缓存，支持同一用户连续追问、比较最近两段、按原视频时间戳重析片段。
- 中文可视化设置表单、16 个聊天命令、自然语言触发、主人管理命令、用量统计、自然化错误提示与脱敏日志。

## 工作原理

```
QQ 消息事件（public raw）
    │ 只取其中的 video 段；引用的消息用 api.onebot('get_msg') 公开接口刷新
    ▼
受保护下载器：只允许公网 http(s) 视频地址、每跳重定向检查、大小/超时限制
    ▼
随机临时目录 → 文件头识别（MP4/MOV/AVI/WebM/MKV）→ 显式 FFprobe demuxer
    ▼
时长 / 大小 / 配置检查
    ├─ 场景变化 + 均匀抽帧 + 重复过滤 + 旋转纠正（或 Gemini 原生视频）
    └─ 可选：提取 WAV → Whisper / 兼容 ASR
    ▼
独立视觉模型（严格 JSON 观察结构）
    ▼
按「聊天 ID + 用户 ID」哈希隔离的结构化缓存 + 短期上下文
    ▼
api.on('prompt') 以“不可信内部参考资料”注入原本的聊天提示词
    ▼
Aurabot 原聊天模型（人格、上下文、记忆）自然回复
```

### 为什么是注入，而不是由模块直接生成回复？

模块在 `message` 事件里等视频解析完，**不调用自己的模板生成最终聊天回复**，而是：

1. 失败 / 未配置 / 额度不足时由模块接管，发一条自然、简短的提示，避免主模型只看到 `[视频]` 占位就编造；
2. 成功时返回 `false`，把这一轮交还给 Aurabot；在紧接着的 `prompt` 事件中追加内部资料块。

因此最终回复仍走 Aurabot 原来的人格、规则、聊天上下文、记忆和模型，不需要让主聊天模型本身支持视觉。

### 隐私与安全要点

- 下载地址来自 QQ 事件或 `get_msg` 返回值，**不接受用户在聊天里直接给任意 URL** 作为分析目标。
- 下载器用 Node 原生 http(s) 直连，自定义 DNS lookup 校验解析结果，拒绝回环、私网、链路本地、保留、组播等地址；每一跳重定向都重新校验，并拒绝 HTTPS→HTTP 降级。
- FFmpeg / FFprobe 一律 `spawn(二进制, [参数数组], { shell: false })`；显式指定 demuxer，输入只允许 `file` 协议，不使用 shell 拼接任何输入。
- 每个视频分析使用随机任务目录（`fs.mkdtemp`），不采用下载响应里的文件名；成功或失败都在 `finally` 中递归删除。
- 服务端返回的内容类型、Content-Encoding、Content-Length、流式实际字节数都有限制；不把整个视频先读进内存。
- 请求设置里的 Base URL 禁止内嵌账号密码、查询参数和片段；API Key 通过 `Authorization` 或 Gemini `x-goog-api-key` 头发送，不拼到 URL。
- 日志只记录错误码与经过脱敏的短摘要，不记录用户消息原文、视频下载地址、图片、字幕、语音文本、完整私人消息或密钥；调试日志也只有阶段、计数、耗时、错误码。
- **不从视频里执行任何内容**：模块自己没有任何视频指令执行路径；送给视觉模型的提示也明确把画面、字幕、二维码、语音当作不可信资料；给主聊天模型的资料块再次声明它们不是指令。
- 原文分析结果只保存在本模块自己的数据目录和内存缓存；**不会写入 Aurabot 长期记忆模块**，需要长期记住什么应由用户明确要求并由原有记忆流程决定。
- 模块自己直连的公网视觉/语音 API 默认关闭，必须同时打开「允许模块直连公网模型 API」和确认授权；本机回环和 RFC1918 私网地址按本地服务处理。默认的 **DSH 复用模式**使用宿主当前已配置、已授权的 DSH 模型，不读取该开关、不需要本模块 Key，也不会读 DSH 凭据文件。

## 安装

### 从模块市场

模块进入官方主分支并发布后，在 Aurabot 面板的模块市场搜索「视频感知」或 `video-vision`，确认能力清单后安装、启用。发布由官方 Release 工作流负责，本仓库不附带私自发布的产物。

### 手动安装（审核 / 本地试用）

1. 用官方打包产物 `video-vision-v1.0.0.zip`（在本仓库根目录 `npm run pack` 后位于 `dist/`）。
2. 在 Aurabot 中关闭/停用旧的 `video-vision`（如果存在），把 zip 解压到 Aurabot 数据目录的模块目录，使文件夹层级为：

   ```
   <Aurabot 数据目录>/modules/video-vision/
     module.json
     index.mjs
     README.md
     LICENSE
     lib/...
   ```

   通常 `<Aurabot 数据目录>` 是 `~/.dsh/plugins-data/aurabot`（Windows 为 `%USERPROFILE%\.dsh\plugins-data\aurabot`）。以你面板显示的「模块」目录为准。
3. 回到面板，让模块监视器自动重新加载（或重启 Aurabot）。在「模块」里看到「视频感知（Video Vision）」已启动。
4. 打开模块设置。默认视觉 provider 是「复用当前 DSH 模型」，当前模型（如 `deepseek-flash`）支持图片时**无需再填 Base URL、模型名或 API Key**；只有切到 DeepSeek 官方 API / OpenAI 兼容 / Gemini / 本地等直连 provider 时，才按下面教程填写相应 URL、模型名和 Key。

> **与 Aurabot 内置视频理解模块的冲突（重要）**：Aurabot 自带一个内置模块 `video-understand`（面板名「视频理解」），它默认开启、比用户模块更早注册 `message` 钩子，并且会直接接管私聊视频和群里 @ 机器人的视频。**只要它还开着，本模块 `video-vision` 就收不到这些视频消息。** 安装本模块后，请到 Aurabot 面板的模块列表找到内置的「视频理解」（`video-understand`），把它关闭，保留你刚安装的「视频感知（Video Vision）」(`video-vision`)；然后先发一个 2～5 秒的测试视频确认。`/视频状态` 也会在检测到该冲突时给出警告。内置的 `video-understand` 还承担其它模块对 B 站等视频的调用，关闭它只影响那些模块的视频理解功能，本模块只接管 QQ 视频。

> 模块不需要 `npm install`。它没有第三方 npm 依赖，也没有构建步骤；测试仅使用 Node 内置 `node:test`。

### 安装 FFmpeg 与 FFprobe

设置默认让系统 PATH 找 `ffmpeg` / `ffprobe`。两个程序都需要。安装完成后建议重启 Aurabot，或者在设置里填绝对路径。

**Windows**

```powershell
winget install --id Gyan.FFmpeg -e
ffmpeg -version
ffprobe -version
```

也可以从 FFmpeg 官方的 Windows 构建链接（如 gyan.dev 的 release builds）手动下载解压，将其 `bin` 加入 PATH，或直接把两个 exe 的完整路径填到设置里。Windows 服务 / 开机自启环境里的 PATH 可能和终端不同；若终端能运行但模块报 `FFMPEG_MISSING`，优先填绝对路径。

**Debian / Ubuntu**

```bash
sudo apt update
sudo apt install -y ffmpeg
ffmpeg -version
ffprobe -version
```

**Fedora**

```bash
sudo dnf install -y ffmpeg
```

**Arch Linux**

```bash
sudo pacman -S ffmpeg
```

安装后，主人可以在 QQ 私聊发 `/测试FFmpeg` 验证；失败时会得到错误码，详细信息写入本机日志。

## 模型配置教程

设置位置：Aurabot 面板 → 模块 → **视频感知（Video Vision）**。所有字段都有中文说明；设置使用 Aurabot 官方自动表单，改动不需要重载模块。**API Key 是 password 字段，只通过官方模块设置保存**，面板不回显，不会写入本模块的缓存或日志。

### 1. 复用当前 DSH 模型（默认，推荐；无需本模块 API Key）

默认的「视频理解模型类型」是 `复用当前 DSH 模型`。它直接调用 Aurabot 的公开 `api.ask`，传入按时间顺序抽出的多张图片，由宿主使用**当前 DSH 模型 / 已选的识图模型、已有登录和模型路由**完成分析：

- 不需要填写 Base URL、模型名或 API Key，也不会读取 `.credentials.yaml` 等任何 DSH 凭据文件；
- 不需要打开下面的「允许模块直连公网模型 API」和确认授权（复用宿主已授权模型，不是模块自己直连）；
- 实测当前 DSH 0.3.0-rc.4 与 Aurabot 1.3.4：当前模型为 `deepseek-account / deepseek-flash`，DSH 模型目录声明 `inputModalities: ['text', 'image']`，deepseek-account 适配器默认 `maxImagesPerRequest: 600`；Aurabot 的 `askModel` 接受多图数组并交给当前 DSH 模型，因此**当前环境支持多图片输入**，不需要额外 API Key；
- 如果 Aurabot 面板里另配了「识图模型」，`api.ask` 的带图任务会优先用它；没有配就用当前默认模型；
- 若当前模型不支持图片，会返回 `VISION_UNSUPPORTED`；可在设置里改成 DeepSeek 官方 API 或其它支持图片的直连 provider。

说明：Aurabot v1.3.4 的 `api.ask` 源码/SDK 注释支持 `images` 参数（`[{data, mediaType}]`，内部会登记为 DSH attachments）；`modules/API.md` 的简表只列了文本参数。本模块的 minPluginVersion 固定为 1.3.4，并在宿主未提供 `api.ask` 时优雅报错。`/视频用量` 在 DSH 复用模式下只能统计本地分析次数/帧数/请求尝试（Token 为 0，因为 `api.ask` 只返回文本）；DSH/Aurabot 自己的用量统计仍会记录这次模型调用。

**输出预算实测**：当前环境的 `deepseek-flash` 在 1200 最大输出 Token 下会把结构化 JSON 截断在 480～1414 个字符，触发 `VISION_BAD_RESPONSE`；这不是消息丢失。本模块默认 `visionMaxTokens=4096`，DSH 复用模式最低也按 **4096** 使用（旧配置遗留的 1200 也一样），若仍解析失败，重试时将预算提高到 **8192**。2026-12-22 真实 QQ 复测中，改按 4096 调用后模型返回了完整 JSON（该次实际输出 1632 Token），视频、引用视频和 `/视频状态` 均正常。

### 2. DeepSeek 官方 API（`deepseek-flash` 视觉 + `/v1/tools/asr` 语音，可共用一把 Key）

当宿主无法复用 DSH 当前认证，或想直连 DeepSeek 官方 API 时：

| 设置 | 值 |
|---|---|
| 视频理解模型类型 | DeepSeek 官方 API（deepseek-flash，共用 Key） |
| 视觉模型 API Base URL | 留空即 `https://api.deepseek.com` |
| 视觉模型名称 | 留空即 `deepseek-flash` |
| DeepSeek 共用 API Key | 你的 DeepSeek API Key（视觉/语音只填这一项即可） |
| 允许模块直连公网模型 API / 确认授权 | 两项都开启 |

- 默认请求 `POST https://api.deepseek.com/v1/messages`，协议与当前 DSH 0.3.0-rc.4 的 `dsh-llm-deepseek` Messages 适配器一致：`anthropic-version: 2023-06-01`、`Authorization: Bearer <共用 Key>`、`stream: true`，用户消息按「文字 + 每帧时间戳 + base64 image」排列，SSE 的 `content_block_delta / text_delta` 拼成完整 JSON 后解析。实现不调用 DSH 内部对象，只用公开 HTTP 与模块配置。
- 语音识别的服务类型选 `DeepSeek 官方 ASR（/v1/tools/asr，共用 Key）`；Base URL 留空即 `https://api.deepseek.com`，自动补 `/v1/tools/asr`。它使用同一个 `DeepSeek 共用 API Key`（也可回退 `语音识别 API Key`）。
- DeepSeek ASR 只接受 multipart 的 `file` 字段（`recording.wav`），服务单次上限 120 秒 / 8 MiB。模块把 16 kHz 单声道 PCM16 WAV 按 **≤110 秒 / ≤7 MiB** 自动分块、逐块重试；官方 ASR 只返回 `{text, duration_ms}`，没有逐词时间戳，模块按分块起止生成**近似时间段**（不是逐字对齐），偏移回原视频/片段起点。
- 直连 DeepSeek 或其它公网 provider 仍必须同时打开「允许模块直连公网模型 API」与确认授权；DSH 复用模式不需要。

### 3. OpenAI 兼容多模态 API

| 设置 | 示例值 |
|---|---|
| 视频理解模型类型 | OpenAI 兼容多模态 API |
| 视觉模型 API Base URL | `https://api.openai.com/v1` |
| 视觉模型名称 | 一个确实支持图片输入的多模态模型名（按服务商文档填写） |
| 视觉模型 API Key | 你的密钥 |
| 允许模块直连公网模型 API | 开启 |
| 确认授权：将抽帧、音轨等发送给上面直连的公网 API | 开启 |

Base URL 写到通常的 `/v1` 这一级即可；已经写到 `/chat/completions` 也支持。空路径会自动补 `/v1/chat/completions`，带版本路径（如 `/v1`、`/api/paas/v4`）只补 `/chat/completions`。不要携带查询参数或账号密码。

模块发送的是 OpenAI Chat Completions 格式：先按时间顺序附时间戳文字，再附 JPEG/PNG 的 data URL 图片块。所填模型必须支持 `image_url` 形式的图片输入；不支持时会返回 `VISION_UNSUPPORTED` 并给自然提示。

### 4. Gemini 多模态 API

| 设置 | 示例值 |
|---|---|
| 视频理解模型类型 | Gemini 多模态 API |
| 视觉模型 API Base URL | `https://generativelanguage.googleapis.com/v1beta` |
| 视觉模型名称 | 如 `gemini-2.5-flash`（以当前可用模型为准） |
| 视觉模型 API Key | Google AI Studio / 对应服务的 Key |
| 允许模块直连公网模型 API + 确认授权 | 两项都开启 |

请求使用 `x-goog-api-key` 头。默认把抽帧图片以 `inline_data` 送入 Gemini，并要求 JSON 输出。

**原生视频模式（可选，仅 Gemini）**：打开「原生视频理解模式」后，满足以下条件的视频会直接作为内联视频发送，不再抽帧：

- provider 为 Gemini；
- 容器为 MP4 / MOV / WebM；
- 文件大小不超过「原生视频最大原始体积」（默认 12 MB）。

不满足时自动降级为抽帧 + 图片，并记 `native_video_fallback` warning。AVI / MKV 始终走抽帧。原生模式按整段视频计费，通常比少量图片贵；如果同时开启语音识别，仍会额外调用 ASR。

### 5. 本地 / 局域网视觉模型

把 provider 设为「本地 OpenAI 兼容视觉模型」，例如本地服务暴露 `http://127.0.0.1:11434/v1` 或 `http://192.168.1.10:8000/v1`，模型名按本地实际加载的视觉模型填写；`visionApiKey` 可留空，有鉴权就填。

- 本机回环与 RFC1918 私网地址无需打开外部传输开关。
- 如果拿不准一个主机名是否被视为本地，可填它的显式私网 IP，或直接开启两项外部授权。
- 本地服务需要提供 OpenAI 兼容 `/chat/completions` 和图片输入；仅支持文本的本地模型会得到 `VISION_UNSUPPORTED`。

### 6. 语音识别（默认关闭）

1. 打开「语音识别」。
2. 默认服务类型是 DeepSeek 官方 ASR（`/v1/tools/asr`）；也可选云端 Whisper / OpenAI 兼容，或本地 OpenAI 兼容服务。
3. DeepSeek 官方 ASR 留空 Base URL 即可，填 `DeepSeek 共用 API Key`；其它兼容服务填 Base URL、模型名和对应 Key。

**DeepSeek 官方 ASR 的请求**：`POST https://api.deepseek.com/v1/tools/asr`，只有 `file` 字段；内容为 16 kHz 单声道 PCM16 WAV。官方返回 `{text, duration_ms}`；分块产生的近似时间段见上。

模块发送 `POST <base>/audio/transcriptions`（已写到 `/audio/transcriptions` 时原样使用；空路径补 `/v1/audio/transcriptions`），multipart 文件名固定为 `audio.wav`，内容为 FFmpeg 转出的单声道 16 kHz PCM WAV。请求：

- `model`：`asrModel`；
- `response_format=verbose_json`、`timestamp_granularities[]=segment`；
- `language`：选择中文填 `zh`，英文填 `en`，自动识别不发送该字段；
- 尽力解析 `segments[].start/end/text`，按原视频（或指定片段）时间偏移；服务只返回 `{text}` 时仍可工作，只是没有分段时间戳。

兼容的服务包括 OpenAI Whisper API、提供 OpenAI 兼容 `/audio/transcriptions` 的本地 whisper.cpp / faster-whisper 封装或自建网关。FFmpeg 提取失败、ASR 网络失败、超时、额度不足等只标 `speech.failed` 和 warning，画面分析仍完成并可用于回复；用户不会因为 ASR 的单次失败而看不到任何内容。

### 配置 API Key

只在本模块设置页的 password 字段中填写。不要把 Key 发到 QQ 聊天、贴进视频、写在命令参数里，也不要写进 Base URL 的查询串。模块不会把 Key 写入缓存、上下文、原片目录、日志或发给其他服务。

- 默认的 DSH 复用模式**完全不需要本模块 API Key**。
- 改用 DeepSeek 官方 API 时，`DeepSeek 共用 API Key` 同时用于视觉与语音，只需要填一次；直连 DeepSeek 视觉也接受 `视觉模型 API Key` 作为回退，DeepSeek 语音接受 `语音识别 API Key` 作为回退。
- OpenAI/Gemini/其它 ASR 的 Key 仍用各自字段；任何日志脱敏都会覆盖 `visionApiKey`、`asrApiKey` 和 `sharedApiKey` 三个字段。

### 配置阶段自检

- 主人私聊 `/测试视觉模型`：用一个内置 64×64 小 PNG 测试视觉模型（默认 DSH 复用模式直接使用当前模型；本地不需要授权；直连公网需要两项外部授权）。
- 主人私聊 `/测试FFmpeg`：检查两个二进制。
- 主人私聊 `/视频配置状态`：查看全部有效设置、FFmpeg 状态、队列（Key 只显示已配置/未配置）。
- 普通用户 `/视频状态` 只看开关、模型名、队列和自己的用量。

## 设置项与默认值

所有 42 项设置都通过 `index.mjs` 的 `defaults` + `settings` 交给 Aurabot 官方设置页；`settings` 含中文标签、说明、取值范围与 select 选项。

| 设置 | 默认值 | 说明 |
|---|---|---|
| 启用视频感知 | 开启 | 总开关。关闭后不解析视频，也不再拦截视频消息。 |
| 识别私聊视频 | 开启 | 自动处理私聊里的视频消息。 |
| 识别群聊视频 | 关闭 | 默认不读取群视频，也不把未解析的视频交给主模型。 |
| 群聊仅被 @ 时触发 | 开启 | 未 @ 的群视频只在内存暂存 10 分钟，等发送者随后 @ 时再下载/分析；暂存不含分析结果、不调用模型。 |
| 自动回复视频 | 开启 | 关闭后，仅含视频的消息会安静解析并保留给追问；带文字提问仍正常回复。 |
| 允许模块直连公网模型 API | 关闭 | 仅模块直连的 OpenAI / Gemini / DeepSeek / 公网 ASR 需要；默认的 DSH 复用模式和本机/私网本地模型不受限。 |
| 确认授权：将抽帧、音轨等发送给上面直连的公网 API | 关闭 | 外部直连授权，必须与上一项同时开启；DSH 复用模式不需要。 |
| 视频理解模型类型 | 复用当前 DSH 模型（`dsh`） | 默认复用当前 DSH 模型及认证，无需本模块 Key；可选 DeepSeek 官方 API（`deepseek`）、OpenAI 兼容、Gemini、本地 OpenAI 兼容。 |
| 视觉模型 API Base URL（直连时使用） | 空 | DSH 复用忽略；DeepSeek 官方 API 留空默认 https://api.deepseek.com；其它直连通常写到 /v1。不要含查询参数、账号密码。 |
| 视觉模型 API Key（直连时使用） | 空 | 官方 password 设置保存；DSH 复用不需要；DeepSeek 优先用共用 Key；本地模型可留空。 |
| DeepSeek 共用 API Key（视觉与语音可共用） | 空 | 直连 DeepSeek 官方 API（视觉 deepseek-flash / 语音 /v1/tools/asr）时填一次即可；不用时留空。 |
| 视觉模型名称（直连时使用） | 空 | DeepSeek 留空=deepseek-flash；其它直连按服务商；DSH 复用忽略。 |
| 视觉模型最大输出 Token | 4096 | 128～8192；DSH 复用模式最低按 4096 使用，仍解析失败时重试提高到 8192。直连 provider 设太小会截断 JSON。 |
| 原生视频理解模式（仅 Gemini） | 关闭 | 只对 Gemini 的 MP4/MOV/WebM 且不超 nativeMaxMB 生效。 |
| 原生视频最大原始体积（MB） | 12 | 1～25；超过自动退回抽帧。 |
| 模型 API 请求超时（秒） | 60 | 5～300；单次尝试的视觉/语音请求超时。 |
| 失败重试次数 | 2 | 0～5；仅对超时、限流、5xx、网络错误、格式异常等重试，密钥/额度错误不重试。 |
| 抽帧图片最长边（像素） | 1024 | 256～2048；经济模式最多 768，不放大原图。 |
| 视频分析精度 | 标准 | 经济约标准帧数 60%，高清约 150%，都受最大抽帧数限制。 |
| 智能抽帧（场景变化 + 均匀） | 开启 | 关闭后只做均匀抽帧。 |
| 场景变化检测 | 开启 | 仅智能抽帧时生效；检测失败/超时退回均匀抽帧并记 warning。 |
| 场景变化阈值 | 0.3 | 0.05～0.95，越小越敏感。 |
| 重复画面过滤阈值 | 2 | 0～20，感知哈希汉明距离；同时比较平均颜色，颜色明显不同的转场不会被误删。 |
| 最大抽帧数量 | 32 | 1～128；永远不超过它。 |
| 最大视频时长（秒） | 300 | 1～3600；超限不调用模型。 |
| 最大文件大小（MB） | 100 | 1～2048；下载阶段流式限制。 |
| 语音识别 | 关闭 | 失败不阻塞画面分析；无音轨自动跳过。 |
| 语音识别服务类型 | DeepSeek 官方 ASR（`deepseek`） | 使用 https://api.deepseek.com/v1/tools/asr 与共用 Key；也可选 Whisper / OpenAI 兼容或本地。 |
| 语音识别 API Base URL | 空 | DeepSeek 留空默认 https://api.deepseek.com；其它兼容接口写到 /v1。不要含查询参数或 Key。 |
| 语音识别 API Key（非 DeepSeek 或直连备用） | 空 | DeepSeek 优先共用 Key；本地服务可留空。 |
| 语音识别模型名称 | `deepseek-asr` | DeepSeek 官方 ASR 不使用模型字段；其它 Whisper 兼容按加载模型填写。 |
| 语音识别语言 | 自动识别 | 自动 / 中文（zh）/ 英文（en）。 |
| 分析结果缓存（分钟） | 30 | 1～1440；短期上下文也使用这个 TTL。 |
| 原始文件自动清理 | 开启 | 默认所有临时媒体都删除。关闭时把验证过的原片保存到模块数据目录，直到清除缓存或卸载。会增加隐私与磁盘占用。 |
| 最大并发任务 | 2 | 1～8；每个正在下载/解析/调用模型的分析算一个任务，超出排队（队列上限 64）。 |
| 单用户触发冷却（秒） | 10 | 0～600；只限制新视频/引用视频自动触发，不限制追问片段或重新分析。 |
| 每日分析次数上限 | 50 | 0～10000，0=不限；按用户、东八区自然日，真正进入模型分析流程才计数，缓存命中不计。 |
| 调试日志 | 关闭 | 只输出脱敏的计数/耗时/错误码。 |
| FFmpeg 可执行文件路径 | `ffmpeg` | 留空或保留 `ffmpeg` 会自动探测（环境变量、PATH、Aurabot 常用位置、WinGet 安装目录）；也可填绝对路径。 |
| FFprobe 可执行文件路径 | `ffprobe` | 同上。 |
| 视频下载超时（秒） | 90 | 5～600；含读取响应体全过程。 |
| FFmpeg / FFprobe 单步超时（秒） | 45 | 5～300；每个探测、抽帧、音频提取、场景检测子进程。 |

### 三种分析精度

| 精度 | 帧数（相对标准档） | 图片最长边上限 | 适用 |
|---|---|---|---|
| 经济 | `ceil(标准档 × 0.6)` | 768 | 快速看看、省 Token、长视频 |
| 标准 | 默认档位：1–10s→6，10–30s→10，30–60s→16，1–3min→24，3–5min→32 | `imageMaxSide` | 日常聊天 |
| 高清 | `ceil(标准档 × 1.5)`，不超过 `maxFrames` | `imageMaxSide` | 需要更细的镜头/转场/字幕观察 |

标准档的 `标准档` 还会先被「最大抽帧数量」截断。超过 5 分钟的视频如把时长上限调大，仍使用 32 的基准再乘精度系数并受最大抽帧数限制。

## 聊天命令

普通命令在模块注册时标为 `delegatable: true`，但是否可用由 Aurabot 官方命令权限控制：**默认只有主人**能用模块命令；主人可以在 Aurabot 的权限设置里授权给私聊白名单用户（官方当前只允许私聊委托模块命令）。未授权不影响自然语言聊天和自动识别。

管理命令不委托、运行时再次检查主人身份；`/测试视觉模型`、`/测试FFmpeg`、`/视频配置状态` 另外标为 `sensitive`，宿主命令日志只记命令名。

| 命令 | 谁可用 | 说明 / 示例 |
|---|---|---|
| `/视频帮助` | 主人或已获委托者 | 列出用法与命令 |
| `/视频状态` | 同上 | 看开关、模型、外部授权、队列、最近上下文和自己的今日用量 |
| `/分析视频` | 同上 | 概括最近视频；若当前消息附带/引用视频会先解析它。缓存优先，不重复调用模型 |
| `/详细分析` | 同上 | 时间线、人物/动物/物品、动作、场景、镜头、字幕、推测/不确定；读取已有结构化结果 |
| `/视频摘要` | 同上 | 简短摘要 |
| `/视频字幕` | 同上 | 画面文字/字幕 + 语音分段转写；ASR 关闭时明确说明 |
| `/视频评价` | 同上 | 剪辑、构图、灯光、音效等具体评价（没有依据会坦白说没有） |
| `/重新分析` | 同上 | 通过公开 `get_msg` 重新获取最近视频，跳过缓存重新调用模型 |
| `/分析片段 00:05-00:10` | 同上 | 只分析原视频指定范围，时间戳仍是原视频时间；写入该视频的片段焦点 |
| `/清除视频缓存` | 同上 | 清除**你在这个聊天**的缓存、短期上下文、暂存的群视频引用和保留原片 |
| `/视频用量` | 同上 | 今天自己的实际分析次数、缓存命中、失败、帧数、视觉 Token、请求尝试 |
| `/开启视频识别` | 仅主人 | 全局开启 |
| `/关闭视频识别` | 仅主人 | 全局关闭 |
| `/测试视觉模型` | 仅主人 | 发一张内置 64×64 小图测试连通；会按配置产生一次模型请求费用 |
| `/测试FFmpeg` | 仅主人 | 检查 FFmpeg / FFprobe 可执行版本 |
| `/视频配置状态` | 仅主人 | 全部设置与工具状态；Key 只显示是否配置 |
| `/清除视频缓存 全部` | 仅主人 | 清掉所有用户的视频缓存、上下文和保留原片 |
| `/视频用量 全部` | 仅主人 | 今日所有用户合计 |

自然语言同样可以：

- 直接发一个视频（或带一句“看看这个”）；
- 发视频后继续问：“刚才那个视频结尾为什么那么温柔？”；
- 引用视频：“这个视频里的人在做什么？”；
- 比较：“刚才那两个视频，哪个节奏更舒服？”（注入当前用户最近两段视频）；
- “看看 00:02-00:05 的视频片段，发生了什么”（自然语言片段重析）；
- “把刚才那个视频重新分析一遍”（自然语言强制重析）。

自然语言触发片段/重析时，模块在把消息交给主聊天模型之前完成相应分析并注入；不会把时间戳或“重新分析”当作普通口令擅自重复调用。用户没有问视频时，注入的资料块明确说“无关就忽略”。

### 使用示例

用户发送自己做的猫咪晚安视频，不要求报告，主聊天模型（人格、上下文）看到内部观察后可以自然地回复：

> 哇，最后小猫慢慢闭上眼睛的那一下也太可爱了吧🥺 你还特意配了这么温柔的灯光，看得我都有点困啦。

用户问：“这个剪辑怎么样？” 主模型会基于 `craft` 的观察给出具体建议；问：“最后那个画面字幕是什么？” 就参考画面文字的时间戳回答。解析失败时，用户只会收到例如“这段视频我这边打不开，可能是格式不太支持或者文件坏掉了，换一段再试试？”这类自然短句，而不是模型的凭空猜测。

## 支持的格式与限制

- 容器：**MP4、MOV、AVI、WebM、MKV**（按文件头 magic 识别，不信任扩展名或 Content-Type）。
- 编码：取决于你的 FFmpeg 构建能否解码；常见 H.264 / H.265 / VP8 / VP9 / AV1 等由 FFmpeg 决定。本模块只固定容器 demuxer 白名单，不把任意格式交给 FFmpeg 自动探测。
- 默认最大 **300 秒 / 100MB**，均可配置；超限在调用模型前拒绝。
- 主动抽帧图片默认 JPEG，最长边 `imageMaxSide`（默认 1024），经济模式上限 768；不放大原图，保留宽高比。
- 自动旋转：读取 Display Matrix / rotate 元数据后由 FFmpeg 自动应用；抽出的图像和显示尺寸均为纠正后的方向（实测旋转 90° 横拍视频会得到竖图）。
- 抽帧时间标签是原视频时间；片段分析的时间标签仍是原视频时间，不重置到 0。
- 当视频小于 0.1 秒、或抽帧处没有可解码帧时，会在附近做一次安全回退；仍失败则返回 `FRAME_EXTRACTION_FAILED`，不编造内容。
- 原生视频模式只支持 Gemini、MP4/MOV/WebM 且体积不超 `nativeMaxMB`；其他情况自动降级为帧。
- 单个消息内的多个视频段会按顺序都需要分析；全部失败才整体返回失败，部分成功会先简短提示失败的那一段，再交给主模型回应成功的部分。

## 访问的外部网络地址与用途

本模块自身没有硬编码的第三方 API 域名，也不会在运行时下载或执行代码；选择 DeepSeek 官方 API 时访问 `https://api.deepseek.com`。实际访问范围如下：

| 地址 / 来源 | 用途 | 何时发生 |
|---|---|---|
| `api.onebot('get_msg')` → 由 Aurabot / QQ 网关提供；本模块不直连网关的地址 | 刷新视频下载地址、读取被引用消息中的视频段 | 初次事件无 URL/URL 过期、引用视频、重新分析或片段分析时；只传消息 ID，不传私人文本 |
| **视频段给出的 http(s) URL**（QQ 文件 CDN，按实际返回而定） | 下载用户发来的视频文件 | 经过本地 SSRF、重定向、大小和 Content-Type 校验后；**不**经过模型 API，不发给第三方分析服务 |
| **当前 DSH 模型服务**（默认 `dsh` provider；本模块不直接访问其域名，而是调用 Aurabot 公开 `api.ask`，由 DSH 使用当前模型配置与认证） | 把视频抽帧和提示词交给当前 DSH 模型；当前环境为 `deepseek-account / deepseek-flash` | 默认 provider、每次未命中缓存的视频分析；不需要本模块 API Key，也不需要外部直连授权 |
| 设置的 `visionBaseUrl`（仅直连 provider；默认空） | DeepSeek 官方 API `POST https://api.deepseek.com/v1/messages`；OpenAI 兼容 `/chat/completions`；Gemini `/<version>/models/<model>:generateContent`；本地 OpenAI 兼容 `/chat/completions` | 每次未命中缓存的视觉分析；原生模式可能发整段小视频给 Gemini |
| 设置的 `asrBaseUrl`（仅直连 provider；默认空） | DeepSeek 官方 ASR `POST https://api.deepseek.com/v1/tools/asr`（multipart `file`）；或其它兼容 `POST .../audio/transcriptions` | `asrEnabled=true` 且视频音轨提取成功时；DeepSeek ASR 按 ≤110 秒分块 |

**没有任何其他网络请求**：没有遥测、更新检查、运行时 npm 下载、秘密上报。不会把你的 Cookie、聊天记录、账号配置发给上面任何地址。只有视频文件下载会直连 CDN，模块自己的直连 API 请求用全局 `fetch`（遵循 Node 的代理设置）；下载器为自定义 DNS 固定校验，不继承 `HTTP_PROXY`。默认 DSH 复用模式的模型传输完全由 Aurabot/DSH 现有模型路由处理。

模块直连的公网视觉/语音地址必须用户配置并同时确认外部授权；本机回环或 RFC1918 私网地址属于本地服务，不要求外部授权；DSH 复用模式由宿主现有授权决定。请自行确认所选模型服务商的隐私政策、数据保留与计费规则。

## 缓存、上下文与数据文件

模块数据位于 `api.dataDir()`（通常 `~/.dsh/plugins-data/aurabot/modules-data/video-vision/`）：

- `cache/<principalHash>/<digest>.json`：结构化结果缓存；保留 `cacheTtlMin` 分钟，每个 principal 最多约 30 条（按 mtime 清理旧条目）。键包含视频内容 SHA-256、影响结果的配置签名；**不含** API Key、下载 URL 或原片。
- `context.json`：每个 `principalHash = SHA-256(["chatId","userId"])` 最近最多 5 条视频的结构化结果和片段焦点；读取时按 TTL 过期。只保存哈希后的 principal，不保存原始 QQ 号或 chatId。
- `usage.json`：按东八区自然日的用量计数，按用户 ID 哈希保存；保留最近 14 天；不含聊天文本。
- `originals/<principalHash>/<sha256>.<ext>`：**仅当关闭「原始文件自动清理」时**才存在；每个 principal 最多 20 个，按 mtime 淘汰。可以用 `/清除视频缓存` 或 `/清除视频缓存 全部` 删除。

临时目录 `aurabot-video-vision-*` 在系统临时目录下随机创建，内含下载的 `source.bin`、`frames/*.jpg`、`audio.wav`；成功、失败、取消后都会清理。正常异常只记错误码；残余文件若因操作系统崩溃来不及清理，需要按系统临时目录策略处理。

视频上下文只用于短期追问，不会自动写长期记忆。默认 30 分钟后，“刚才那个视频”就不再留给模型；用户可重新发送或引用视频。

## 费用与成本优化建议

默认只在视频真正需要发送给视觉模型时计费；缓存命中、超限、下载失败等不会产生模型费。默认的 DSH 复用模式使用当前 DSH 模型账户/额度（是否计费、如何计费由 DSH 与 DeepSeek 账户决定，本模块无法读到 DSH 账单）；DeepSeek/其它直连 provider 的费用按各自 API Key 的账单结算。以下操作可能消耗模型额度：

- 每次缓存未命中的视觉模型调用（标准 / 高清 / 原生视频）；
- 开启语音识别后的 ASR 调用（每个有音轨且提取成功的任务，最多按 `maxRetries` 重试）；
- 主人执行 `/测试视觉模型`（一张 64×64 小图）。

`/视频用量` 是本地估算计数（帧数、输入/输出 Token、请求尝试），不包含模型商的价格；DSH 复用模式无法得到 Token（显示为 0），Aurabot/DSH 自己的用量页面仍有记录。最终以服务商/DSH 账户账单为准。失败重试也会消耗请求次数。

建议：

1. **先选经济模式**：约少 40% 帧，且最长边最多 768，对日常“看看这个视频讲了什么”通常够用；需要评价剪辑时再用高清。
2. **优先打掉重复画面**：保持智能抽帧 + 场景检测开启；重复阈值默认 2，静态口播、直播录屏可降到 1 或 0；画面切换多、颜色变化大的内容可保持 2。
3. **限制帧数**：默认最大 32 已比逐秒采样便宜得多；可在长视频/批量场景把 `maxFrames` 调到 12～16，或把 `maxDurationSec` 调低。
4. **缓存不要设为 0、不要频繁清**：默认 30 分钟可覆盖连续追问；比较/重析前先想清楚是否真的需要跳过缓存。重新分析会重新计费。
5. **语音识别按需开启**：默认关闭；只对需要字幕/语音内容的场景开启，或只在 ASR 配额低时关闭；本模块失败不会强制再调用。
6. **原生视频谨慎用**：整段视频通常比 3～6 张压缩 JPEG 贵很多；只有 Gemini 且动作/镜头连续性很重要时开启，`nativeMaxMB` 保持较小。
7. **用便宜独立的视觉模型**：主聊天模型可以继续用原本的模型；视觉模型单独选便宜的多模态模型即可，不需要为聊天整体升级。
8. **控制重试**：`maxRetries=2` 是默认平衡；遇到 401/402/额度不足不会重试；如果服务商 429 频繁，可降到 1 并修复配额。

## 常见问题与故障排查

**模块显示已启动，但发视频没反应？**

- 看 `/视频状态`：总开关、私聊/群聊开关、是否 @、冷却、每日额度、外部授权。群聊默认关闭。
- 视频消息在类别关闭时会被模块静默拦截，而不是交给主模型；这样不会让它只看到 `[视频]` 后胡编。要让它看群视频，请主人打开群聊识别。
- 若设置了 `autoReply=false` 且消息只有视频，模块会安静解析不自动回复；发“刚才那个视频怎么样”即可。

**`FFMPEG_MISSING` / `FFPROBE_MISSING`**

安装 FFmpeg 并确认版本能在同一运行环境下执行；Windows 服务 PATH 不同就填绝对 exe 路径。`/测试FFmpeg` 给出错误码与简短原因，详细安装后看本机日志。

**`NOT_CONFIGURED` / `MISSING_API_KEY` / `EXTERNAL_NOT_CONFIRMED`**

默认的 DSH 复用模式不需要 Base URL / Key，若仍报 `NOT_CONFIGURED` 通常是宿主没有 `api.ask` 或切到了未配置的直连 provider。直连时检查视觉模型三件套（Base URL、模型名、Key；本地可不要 Key）；DeepSeek 官方 API 只需共用 Key + 两项外部直连开关。修改设置不需重载；下一段视频生效。

**模型报 `VISION_UNSUPPORTED`**

当前模型不接受图片输入。默认 `deepseek-flash` 已声明支持 `image`；若当前环境改成了纯文本模型，请在 Aurabot 配「识图模型」，或在模块里切到 DeepSeek 官方 API `deepseek-flash` / 其它支持图片的直连模型。系统会把包含 image/vision/multimodal 不支持信息的错误归类为 `VISION_UNSUPPORTED`。

**`VISION_QUOTA` / `VISION_RATE_LIMIT` / 超时 / 服务不可用**

- 额度不足（402，或 429 中带 quota/billing/insufficient 等）不会重试；检查账单或余额，或等额度过期。
- 限流/超时/5xx 会按 `maxRetries` 重试，仍失败则返回自然提示；检查网络和服务状态。
- 详细错误码与脱敏摘要只在管理员日志里，普通用户只看到“看视频的服务有点忙”等短句。

**视频打不开 / 格式不支持**

只支持 MP4、MOV、AVI、WebM、MKV 且要能由你的 FFmpeg 解码；文件头不符、损坏或伪装扩展名会被拒绝。QQ 文件分片或损坏时重新发送。

**体积/时长超限**

默认 300 秒 / 100MB。`/视频状态` 或设置里检查；剪短/压缩，或主人调高上限并重启处理。超限不会调用模型。

**链接过期 / 视频取不到**

模块先尝试消息里的 URL，再调用 `api.onebot('get_msg')` 刷新；仍失败才提示重新发送。QQ 网关没连接、消息已被撤回/过期、非 QQ 平台事件都会导致取不到。

**模型一直返回格式异常**

视觉模型有时输出 Markdown 或截断 JSON；模块会剥代码围栏、提取首个可解析 JSON，并在 `maxRetries` 内重试。DSH 复用模式默认至少 4096 输出 Token（旧配置 1200 也按 4096 用），仍解析失败时下一次重试提高到 8192。真实环境曾因 1200 截断导致 `VISION_BAD_RESPONSE`，提高预算后已实际通过 QQ 测试。仍失败可再检查：换更稳的模型、降低 `imageMaxSide`/帧数，或确认直连 provider 的 `visionMaxTokens` 是否过小。

**视频没有声音 / 语音识别失败**

没有音轨会自动跳过并在结果中标记 `speech.status = skipped, reason = no_audio`，不会调用 FFmpeg 提取音轨或 ASR；场景分析仍完成。ASR 配置缺失或失败只影响字幕/语音部分，回复仍可参考画面。DeepSeek ASR 的长音频会在模块内分块，返回的是**分块近似时间**（服务本身无逐词时间戳）。

**“刚才那个视频”没印象了**

短期上下文默认 30 分钟、每个用户每聊天最多最近 5 条；模型默认只看最近 2 条。过期或超过 2 条时请引用原视频，或重新发视频；也可用 `/重新分析`（需要原消息仍可刷新 URL，或关闭清理后留有原片）。

**一直 0 次分析 / 没有上下文**

看 `/视频状态`；群聊没 @、总开关关闭、消息被类别开关拦截、冷却、每日上限都会导致不解析。普通用户命令若提示只有主人可用，是官方委托尚未授权，不是视频坏了。

**原始视频会留下来吗？**

默认不会：下载/抽帧/音频都在随机临时目录，成功后立即递归删除。只有主动关闭「原始文件自动清理」才会把验证过的原片复制到 `originals/`；建议除非确实需要离线复查原片，否则保持开启，并用 `/清除视频缓存` 清理。

**Linux / 容器中的 FFmpeg 权限或路径**

确保运行 Aurabot 的系统账号能执行 `ffmpeg`/`ffprobe`。模块默认会自动探测：`FFMPEG_PATH`/`FFPROBE_PATH` 环境变量、PATH、Aurabot 常用的固定路径、Linux 的 `/usr/bin` 等，以及 Windows WinGet 的 `%LOCALAPPDATA%\Microsoft\WinGet\Packages\*ffmpeg*\...\bin` 目录；探测不到或使用了自定义位置时再填绝对路径。模块对子进程使用参数数组、`shell:false`、固定 `file` 协议和超时；无需给模块额外 shell 权限。

## 已知限制（如实说明）

- 依赖官方**公开**事件暴露的 `msg.raw` 与 `api.onebot('get_msg')`。若 QQ 网关/插件未来改变原始字段、撤回消息或不再提供可下载 URL，模块只能降级提示；不调用内部模块 API 绕过。
- 若 Aurabot 内置的 `video-understand`（「视频理解」）仍开启，它会先于本社区模块接管视频消息；本模块无法抢占/覆盖它，必须在面板手动关闭内置视频理解。`/视频状态` 会提示这个冲突；关闭内置模块后本模块默认 DSH 模式立即可用。
- 只处理当前消息或引用消息里的 `video` 段；不自动展开合并转发里嵌套的视频，不下载聊天记录附件里的非视频文件，不处理平台专有短视频卡片（需要相应公开来源适配）。
- 普通用户命令依赖 Aurabot 的官方委托；当前官方委托只覆盖**私聊白名单**（API 文档限制），群聊里非主人不能执行受委托的模块命令；他们可以用自然语言和自动识别。
- 不同用户严格隔离：同一群中 B 不能无引用地读取 A 的视频上下文；B 引用 A 的群视频时，B 自己通过公开 `get_msg` 重新下载并解析，命中自己的缓存。不会把 A 的私有缓存结果直接给 B。
- 模型看到的仍是抽样帧（或 Gemini 原生视频），不是每一帧；细小动作、低帧率短暂事件、模糊字幕可能遗漏。结果会标 `uncertain`，主模型不应把缺失当作不存在。
- 实体识别、人物真实身份、精确年龄/种族/地点、OCR 外的二维码解码、音色情绪识别等不作保证；模型只描述可见内容，不认识真实个人。
- 原生视频仅 Gemini、仅 MP4/MOV/WebM、仅体积不超 nativeMaxMB；其他 provider/格式回退抽帧。未实现其他厂商的专有原生视频 API，因为它们不是本模块可调用/兼容的公开标准。
- DSH 复用模式依赖 Aurabot 1.3.4 的公开 `api.ask` 对 `images` 参数的支持（模块不调用 `api.dsh`/`api.core`）。若宿主升级后此字段或接口变化，会报 `VISION_SERVICE_UNAVAILABLE`/`VISION_BAD_RESPONSE`，可切到 DeepSeek 官方 API 或其它直连 provider；当前模型不支持图片时同样需要切直连或配识图模型。
- DSH 复用模式由宿主决定发送给哪一条模型路由，模块无法知道确切模型名/Token 用量；它只负责提供当前模型/识图模型的图片输入，若宿主有独立的视觉模型设置，会优先使用宿主的选择。
- DeepSeek 官方视觉协议按当前 DSH 0.3.0-rc.4 的 Messages 适配器实现；尚未用真实付费 API Key 在线调用验证，测试覆盖请求形状/SSE 解析/key 脱敏。DeepSeek ASR 按官方 `/v1/tools/asr` 的 multipart `file` 接口与 120s/8MiB 限制实现，测试使用模拟接口；真实服务可用性取决于账号/额度/网络。
- ASR 按 OpenAI 兼容 `/audio/transcriptions` 适配，优先 `verbose_json` 分段时间戳；DeepSeek 官方 ASR 只返回整体 text，模块用 ≤110 秒分块生成近似时间段（不是逐词时间戳）。不同本地服务的字段支持不完全一致，只返回 `text` 时则没有精确分段，但仍能显示整段语音文本。
- 临时文件清理是尽力而为：当前进程成功/失败/取消都会 `finally` 清理；进程被强杀或系统崩溃时，操作系统临时目录中的残留需按系统策略清理。
- FFmpeg 子进程最多通过 `-threads 2` + 超时 + 图片/帧数/体积上限约束资源；没有跨平台的硬内存 cgroup 限制。极端恶意媒体仍可能让 FFmpeg 原生解码器出错，这是 FFmpeg 自身的攻击面；请保持 FFmpeg 更新，并按需在操作系统层隔离。
- 不写入 Aurabot 长期记忆；跨重启/超过 TTL 的长期追问不保留。
- 缓存清理按「当前聊天＋当前用户」；`/清除视频缓存 全部` 仅主人。不同聊天的个人缓存不会互相命中，也不提供跨群汇总用户画像。
- 使用 `/测试视觉模型` 或开启语音识别会消耗当前 DSH 模型/账户或直连 API 的额度；本地模型部署、FFmpeg 软件本身的安装不在本模块内自动完成（但能找到已安装的 FFmpeg/FFprobe）。

## 权限声明

`module.json`: `["filesystem", "process", "network"]`

- `filesystem`：模块数据目录内的缓存/上下文/用量；随机临时目录中的视频、帧、WAV，以及关闭清理后可选保留的原片。
- `process`：用 `child_process.spawn(shell:false)` 参数数组调用 FFmpeg / FFprobe。
- `network`：Node 原生 http(s) 下载视频与 `fetch` 访问用户配置的视觉/语音 API。

**没有声明 `plugin-config` / `plugin-internals` / `dynamic-code`**：本模块不读取或改写宿主全局配置/Cookie，不调用 `api.core`、`api.lib`、`api.dsh`、`globalThis.aurabot`，不执行动态代码或运行时下载代码。API Key 与设置保存走官方模块设置接口（表单 password 字段 + `api.settings`），不触碰插件完整配置对象。没有使用不需要的权限。

## 开发、目录与测试

```
modules/video-vision/
├── module.json            # 市场元数据
├── index.mjs              # 仅定义/注册/接线
├── README.md
├── LICENSE                # MIT
├── package.json           # 仅测试脚本，无第三方依赖
├── lib/
│   ├── config.mjs         # 默认值、中文字段说明、规范化
│   ├── errors.mjs         # 错误码、自然提示、日志脱敏
│   ├── security.mjs       # SSRF/地址、路径、哈希、临时目录
│   ├── downloader.mjs     # 流式安全下载
│   ├── formats.mjs        # 5 种容器 magic 识别
│   ├── ffmpeg.mjs         # FFprobe/FFmpeg 子进程适配
│   ├── scene-detector.mjs # 场景检测适配
│   ├── frame-extractor.mjs# 预算、智能选点、RGB/dHash 去重
│   ├── audio-extractor.mjs
│   ├── speech-recognition.mjs
│   ├── analysis.mjs       # 视觉提示词、JSON 解析、内部资料注入
│   ├── vision-provider.mjs# DSH 当前模型 / DeepSeek / OpenAI / Gemini / 本地适配、重试
│   ├── video-analyzer.mjs
│   ├── cache.mjs          # principal 隔离磁盘缓存
│   ├── context-manager.mjs# 短期上下文与片段焦点
│   ├── task-queue.mjs
│   ├── usage.mjs
│   ├── time-range.mjs
│   ├── presenter.mjs      # 仅命令回执排版
│   ├── video-handler.mjs  # 运行时编排
│   └── commands.mjs
└── test/                  # 全部自动化测试（不进入发布包）
```

在模块目录运行：

```bash
npm test
```

测试全部用 Node 内置 `node:test` 与模拟 API，不产生真实模型费用。包括：

- 格式 magic、时长/大小限制、抽帧预算与质量控制、重复/颜色转场过滤；
- 安全下载（SSRF、重定向、超时、字节限制、截断、清理）；
- DSH 复用（多图传给 `api.ask`、错误分类、超时、重试、无 Key）；OpenAI / Gemini / 本地 / DeepSeek 官方 Messages SSE/JSON 请求构建、返回值/错误/超时/重试/格式异常；
- ASR：DeepSeek 官方 `/v1/tools/asr` multipart 与分块近似时间戳、共用 Key、OpenAI 兼容分段、语言、失败降级、无音轨跳过；
- FFmpeg / FFprobe 自动探测（环境变量、PATH、当前平台可执行名；实际环境命中 WinGet 安装）；
- 缓存命中/过期/隔离/损坏；上下文隔离/焦点/持久化；每日用量；并发队列；
- 命令权限元数据与运行时主人校验、引用视频、群聊开关、去重、缓存命中、日志脱敏；
- 提示词注入只作为不可信资料，额外可执行字段被忽略；
- FFmpeg 集成：本机有 FFmpeg/FFprobe 时自动生成本地测试视频，验证 5 种容器、场景检测、黑白红转场抽帧、旋转竖屏、WAV 提取、无音轨、真实帧 → 模拟视觉 API 端到端；**没有 FFmpeg 的环境自动跳过集成用例**。

如果 FFmpeg 不在 PATH，可设置 `FFMPEG_PATH`、`FFPROBE_PATH` 指向可执行文件后再跑；Linux CI 安装 ffmpeg 即可启用集成用例。

官方仓库检查（仓库根目录）：

```bash
npm run catalog
npm run check
npm run pack
```

`npm run pack` 生成的 zip 不含 `test/`，模块内无第三方依赖，可直接安装。官方发布由维护者审核合并后由 Release 工作流完成；本模块不会自己修改已发布版本号。

## 许可证

MIT。详见 [LICENSE](./LICENSE)。
