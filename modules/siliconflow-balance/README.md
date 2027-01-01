# 多平台余额助手

Aurabot QQ 用户模块。在 QQ 里查询多家 AI 平台账户余额；任意已配置平台低于阈值时，自动向指定群或私聊发送收款码和求充值文案；被要求充值时发收款码；到账后自动道谢。每个聊天每天最多主动触发 3 次。

## 支持平台

| 平台 | 查询凭据 | 余额币种 | 查询地址 |
| --- | --- | --- | --- |
| 硅基流动（国内站） | 控制台 Cookie，至少包含 `__SF_auth.session-token` | CNY | `cloud.siliconflow.cn` 控制台页面 + 钱包接口 |
| 硅基流动（国际站） | 国际站控制台 Cookie | USD | `cloud.siliconflow.com` 控制台页面 + 钱包接口 |
| DeepSeek | API Key | CNY | `https://api.deepseek.com/user/balance` |
| Kimi / Moonshot | API Key | CNY | `https://api.moonshot.cn/v1/users/me/balance` |
| OpenRouter | API Key | USD | `https://openrouter.ai/api/v1/credits`，剩余额度 = `total_credits - total_usage` |
| 自定义平台 | 可选 API Key / 自定义请求头 | 可配置 | 任意 http(s) JSON 接口 |

硅基流动的旧版 `/v1/user/info` 余额接口已下线（返回 410），本模块统一使用控制台 Cookie 查询；`apiKey` 字段只为兼容旧配置保留，不参与查询。

## 功能

- 在群里或私聊说“查余额”，一次查询所有已配置平台，合并成一条余额概览回复。
- 也可以点名平台，例如“查DeepSeek余额”“查一下硅基流动和Kimi的余额”“OpenRouter 还有多少钱”。
- 任意已配置平台低于阈值（默认折合 3 元人民币）时，自动向“自动预警发送对象”里的每个群或私聊发送收款码图片和低余额文案。每个目标、每个平台在同一轮低余额期间只发一次；余额回到阈值以上后重新计数。
- 有人说“给你充值”“给大肥鱼充值”“给DeepSeek充值”“给你充值20元”等，向当前聊天发送收款码图片和请求充值文案。点名多个平台时，每个平台各发一份。
- 发出充值请求或低余额预警后，后续任一次余额检查发现该平台余额高于当时基线，就向对应聊天发送道谢文案。
- **每个聊天每天主动触发最多 3 次**：查余额和请求充值都算一次；自动预警和道谢不占次数；一次查多个平台也只算一次。
- 本模块使用静态收款码图片，不包含动态收款码、浏览器自动化或验证码识别。

## 安装

在 Aurabot 的模块市场安装，或把本目录复制到 Aurabot 的用户模块目录，等待热加载后在模块列表启用“多平台余额助手”。模块没有第三方 npm 运行时依赖，不需要执行 `npm install`。

## 配置

在 Aurabot 的模块面板里编辑：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `defaultProvider` | `siliconflow` | 未点名平台时说“给你充值”默认给哪个平台发码；可选 `siliconflow`、`deepseek`、`moonshot`、`openrouter` |
| `useInternational` | 关 | 关：硅基流动国内站 `cloud.siliconflow.cn`（CNY）；开：国际站 `cloud.siliconflow.com`（USD）。两个站不是同一个账号，切换后要填对应站点的 Cookie |
| `consoleCookie` | 空 | 硅基流动控制台 Cookie。登录控制台后打开 `/me/expensebill`，复制请求头里的整段 Cookie，至少包含 `__SF_auth.session-token` |
| `apiKey` | 空 | 旧版硅基流动 API Key 字段，仅兼容保留，不用于查询 |
| `subjectId` | 空 | 硅基流动账号标识，可留空；模块会从 `/me/expensebill` 的 `x-subject-id` 响应头自动读取 |
| `deepseekApiKey` | 空 | DeepSeek API Key；留空则不查询该平台 |
| `moonshotApiKey` | 空 | Kimi / Moonshot API Key；留空则不查询该平台 |
| `openrouterApiKey` | 空 | OpenRouter API Key；留空则不查询该平台 |
| `customProviders` | 空 | 自定义平台 JSON 数组，见下文 |
| `paymentQr` | 空 | 收款码图片：本地图片绝对路径、图片所在文件夹，或 http(s) 链接。留空时自动在模块数据目录里找 `payment-qr.png` / `.jpg` / `.jpeg` / `.webp` / `.gif` |
| `alertTargets` | 空 | 自动预警发送对象，例如 `group:123456789, private:987654321`；一行一个或用逗号隔开；也支持 `群:群号`、`私聊:QQ号`；Aurabot 允许的群可以直接写群号。留空默认发给主人私聊 |
| `threshold` | 3 | 低余额阈值（人民币元）。CNY 平台直接比较；USD 平台按 `threshold ÷ usdCnyRate` 换算成美元阈值 |
| `usdCnyRate` | 7.2 | USD→CNY 汇率，只用于低余额阈值比较，不参与余额换算 |
| `intervalMin` | 5 | 自动检查间隔（分钟），最小 1 |
| `dailyTriggerLimit` | 3 | 每个聊天每天主动触发上限；代码固定封顶 3，即使配置写得更大也只生效 3 |
| `lowMessage` | 见模块默认值 | 低余额求充值文案，可用 `{provider}` `{balance}` `{threshold}` `{threshold_money}` `{balance_note}` |
| `requestMessage` | 见模块默认值 | 被要求充值时的文案，可用占位符同上 |
| `thanksMessage` | 见模块默认值 | 到账道谢文案，可用占位符同上 |

配置保存在 Aurabot 的 `config.json` 的 `ext["siliconflow-balance"]` 下。模块每次读取配置时会同时读取模块目录上两级的 `config.json`，手工编辑后无需重启。`consoleCookie` 和各 API Key 是密码字段，面板不回显原文；模块在自身数据目录保存一份 `console-cookie.txt`，当配置里的 Cookie 被清空但模块重载时可自动恢复。

### 自定义平台

`customProviders` 填 JSON 数组，例如：

```json
[
  {
    "id": "my-router",
    "name": "我的中转站",
    "aliases": ["我的中转"],
    "url": "https://api.example.com/user/balance",
    "apiKey": "sk-xxxx",
    "headers": { "x-custom-header": "value" },
    "currency": "CNY",
    "jsonPath": "data.balance",
    "scale": 1,
    "enabled": true
  }
]
```

- `id`：小写字母开头，2–40 位，只含小写字母、数字和 `-`，不能与内置平台重名。
- `name`：显示名；`aliases`：额外别名，用于识别“查我的中转余额”这类点名说法。
- `url`：GET 请求返回 JSON 的 http(s) 地址。
- `apiKey`：可选，会以 `Authorization: Bearer <key>` 发送；`headers`：额外的请求头键值对。
- `jsonPath`：余额字段的点分路径，例如 `data.balance`；不填会尝试常见字段名。
- `scale`：余额乘数，例如接口返回“分”时填 `0.01`。
- `currency`：`CNY`、`USD` 或其他币种代码；`enabled: false` 可临时停用。

自定义平台配置解析失败或 `id` 重复时，模块会在日志和聊天回复里给出原因，不会把错误配置当成 0 元。

## 收款码怎么填

- 填本地图片绝对路径，例如 `D:\pictures\alipay-qr.png`。
- 填文件夹：优先找文件名含 `qr`、`pay`、`收款`、`付款`、`二维码` 的图片；没有时，仅当文件夹里只有一张图片才使用它。
- 也可以填 `https://...` 或 `data:image/...` 链接。
- 没填时自动在模块数据目录找 `payment-qr.png`。
- 所有平台共用一个收款码；某平台需要独立收款码时，请为它单独部署一个模块实例并填写不同图片。

## 触发与配额

- 查余额：`查余额`、`查询余额`、`查询你在硅基流动上的余额`、`硅基流动余额`、`DeepSeek 余额`、`查DeepSeek和Kimi的余额`、`你还有多少钱`、`余额还有多少`、`还有余额吗`、`看余额`，可带 `aurabot` 或 `大肥鱼` 前缀。
- 求充值：`给你充值`、`给我充值`、`帮我充值`、`能给你充值吗`、`可以给你充值吗`、`给大肥鱼充点钱`、`给DeepSeek充值`、`给硅基流动和Kimi充值`、`充值`、`续费`、`求充值` 等，可带金额，例如 `给你充值20元` 或 `给Kimi充值50元`。
- 不触发：`今天吃什么`、`支付宝余额`、`我的余额`、`充值成功了吗`、`给你充值了`、`今天余额不足怎么办`、`给阿狸充值` 等。
- 配额按 `chatId`（群聊为 `group:群号`，私聊为 `private:QQ号`）和北京时间自然日计算。当天第 1、2 次回复附 `1/3`、`2/3`，第 3 次附 `3/3，已用完`，第 4 次起只回“已经主动触发 3 次了”，不再查询也不再发码。
- 没有配置任何查询凭据或收款码时，只回配置提示，不扣次数；查询网络失败会回错误说明并扣掉本次次数。

## 自动检查与道谢

- 模块启动 8 秒后检查一次，之后每 60 秒 tick 一次，按“自动检查间隔”节流。Aurabot `debug` 模式下不自动检查。
- 余额低于阈值时，向每个未在本轮发送过的目标发送收款码和低余额文案，并记录当时余额作为待道谢基线。
- 之后任意一次检查（主动查余额、收到充值请求、自动检查）发现余额高于基线，立即向对应聊天发送道谢并清除待道谢记录；发送失败会保留记录，下次检查重试。
- 同一平台低余额期间不会重复预警；余额回到阈值以上后清空本轮预警标记，再次跌破时会重新发送。
- 余额上涨只说明“比基线高”，不区分充值、赠送、退款或汇率变化。

## 数据与网络访问

本模块只访问以下主机，且只用于查询余额、读取用户配置的收款码或生成发送给聊天用户的收款内容：

- `cloud.siliconflow.cn`（国内站控制台和钱包接口）
- `cloud.siliconflow.com`（国际站控制台和钱包接口）
- `api.deepseek.com`
- `api.moonshot.cn`
- `openrouter.ai`
- `customProviders` 中用户自己填写的 http(s) 地址

模块读取本机配置文件、保存 `state.json`（每日次数、低余额预警标记、待道谢基线）和 `console-cookie.txt`，读取用户配置的收款码图片，并通过 Aurabot 的 `api.sendImage` / `api.reply` / `api.sendText` 发给当前聊天或“自动预警发送对象”中配置的目标。不会向其他地址发送 Cookie、API Key、余额或聊天内容。

## 测试

```powershell
npm test
```

测试使用模拟的 `fetch` 和 Aurabot API，不连接 QQ 和真实平台。覆盖多平台余额解析与请求头、Cookie 整理、配置校验、自定义平台、单平台和多平台意图识别、合并查询、每日 3 次硬上限、自动预警去重与恢复、请求充值、到账道谢、失败重试和旧版状态迁移。

## 已知边界

- 余额依赖各平台接口和登录态；Cookie 或 API Key 过期会提示重新配置。
- 硅基流动控制台接口不是公开 API，平台改版可能导致余额读取失败，需要更新模块适配。
- 本模块的市场版本只发送静态收款码图片，不会动态申请官方充值码。
- 收款码图片按“自动预警发送对象”配置发送；留空默认发主人私聊。
- Cookie 和 API Key 明文保存在本机 Aurabot 的 `config.json` 中。

## 许可

MIT
