# 额度提醒（quota-alert）

定时看一眼 DeepSeek 账户余额，快见底了主动私聊提醒主人充值 —— 免得「没额度了 你怎么不说呐」。

## 做什么

- 每隔 `checkEveryMin` 分钟（默认 60）查一次 `https://api.deepseek.com/user/balance`。
- 余额 ≤ `thresholdYuan`（默认 5 元）时，给主人私聊发一句：`爹 余额只剩 ¥3.20 了（警戒线 ¥5） 记得充一下`。
- 提醒过一次后冷却 `cooldownHours` 小时（默认 12），不重复刷屏；充值上来就不再提。
- 命令 `/额度`：马上查一次余额（也会触发判断）。
- 设置项全部关掉（`enabled` 关）就什么都不做。

## 设置项

| 键 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `enabled` | switch | `true` | 关掉就不查也不提醒 |
| `key` | password | 空 | DeepSeek API Key；留空自动找（环境变量 `DEEPSEEK_API_KEY` / 余额模块里填的 key / `~/.dsh/.credentials.yaml`） |
| `thresholdYuan` | number | `5` | 警戒线（元），余额 ≤ 它就提醒 |
| `checkEveryMin` | number | `60` | 多久查一次（分钟，5~1440） |
| `cooldownHours` | number | `12` | 提醒间隔（小时，1~168） |

上次查的时间、余额、上次提醒时间记在 `api.dataDir()/state.json`。

## 会访问哪些网址

- `https://api.deepseek.com/user/balance`（只读，拿余额）

## 用到哪些能力

- `network`：查余额。
- `plugin-config`：读主人 QQ（`api.config().ownerQQ`）和总开关。
- `filesystem`：读写 `api.dataDir()/state.json`（上次查的时间、余额、上次提醒时间）。

## 许可

MIT
