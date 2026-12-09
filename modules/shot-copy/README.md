# 参考图构图复刻（shot-copy）

用户连发几张参考图说「照着这个构图、这个机位画」，她只能拿文字硬猜——这个模块把参考图拆成能用的东西。

## 它做什么

看一张参考图，拆出六样：**画幅、景别、机位高度、等效焦距、主体在画面里的位置、光位与景深**。然后给两样成品：

1. **提示词片段**（英文，只管构图和机位，不管长相和衣服）：
   `medium shot, camera at low, shot on 35mm equivalent lens, the subject occupies about 55% of the frame width, its centre at 48% from the left, top edge at 15% from the top, key light from the right, warm tone, deep focus with a readable background`
2. **出图参数**：`denoise` 建议值，以及 ControlNet 类型和权重（装了才给）

## 怎么用

### 命令（主人）

```
/复刻 https://example.com/a.png          看这张图的构图
/复刻 F:\pics\ref.jpg                   看本机这张
/复刻 设置                              看现在用的接口
```

### 她的工具

`shot_copy({ image })` —— 网址或本机绝对路径。返回构图简报 + 提示词片段 + 参数。

启动时给她加了一条规则：别人说「照这张的构图/机位画」就先 `shot_copy`，把它给的片段并进 `prompt_build` 的场景段，denoise 按建议填。

## 设置页

「首页」分组独立一页：

| 设置 | 默认 | 说明 |
|---|---|---|
| 启用 | 开 | 关掉不挂工具，命令照常可用 |
| 视觉模型地址 | **空** | OpenAI 兼容前缀，如 `https://api.example.com/v1`；留空就不联网，只读本机图片的画幅 |
| API Key | **空** | 请求时放 `Authorization: Bearer …` |
| 模型名 | **空** | 要能看图的模型 |
| 超时 | 30000 毫秒 | 图大或服务慢就调大 |
| 生图链路有 ControlNet | 关 | 打开后建议里带 `ControlNet depth/openpose` 和权重 |

## 出图参数怎么算

```
denoise      浅景深参考 0.45 ｜ 深景深 0.55 ｜ 看不出来 0.5
ControlNet   有双人/抱/躺/趴/蹲这类姿势 → openpose 0.75
             其余 → depth 0.6
```

没有 ControlNet 就明说「只能靠图生图」，不装样子。

## 会访问什么

| 能力 | 为什么 |
|---|---|
| `network` | 把参考图发给**你自己填的那个**视觉模型接口（`POST {endpoint}/chat/completions`） |
| `filesystem` | 读本机图片文件，转成 data URL 再发；只读，不写 |

```json
"capabilities": ["network", "filesystem"]
```

**不会连的地方**：除了面板里填的那一个地址，没有任何内建域名；不调用第三方统计、不上传别处。

**不发出去的东西**：只发参考图本身和一句固定的提问模板。聊天记录、人设、记忆都不带。

**没配地址时**：完全不联网，只读本地图片的文件头拿宽高和画幅，然后告诉用户「看不出机位，请自己说一句」。

## 三个设计取舍

**为什么不自己看图。** 模块没有视觉能力，硬编码规则只能猜；所以要么给一个视觉模型，要么老实说看不出来。默认空着，避免偷偷联网。

**为什么提示词片段最多六段。** 构图信息全塞进去会互相稀释，一段一个意思够了；超了先砍「朝向」和「分层」，光位和景深必须留。

**为什么本地画幅优先于模型判断。** 模型经常把 9:16 说成 2:3；本机能读到真实宽高，那个更可靠。

## 测试

```bash
node --test modules/shot-copy/test/*.test.mjs
```

40 个用例：字段归一化（不认识的景别丢掉、越界数值夹住）、主体位置换算、简报与提示词片段、景深切换、段数预算、denoise 与 ControlNet 建议、JSON 抽取（裸的 / 围栏里的 / 带废话的 / 坏掉的）、图片来源（网址 / data URL / 本机文件 / 不存在 / 扩展名不对 / 光名字不带路径）、PNG 与 WEBP 头解析、接口调用（没配地址、没填模型、正常返回、鉴权头、非 2xx、空内容、网络异常、数组 content）。

## 许可

MIT，见 [LICENSE](LICENSE)。
