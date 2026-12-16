# 节日与纪念日查询（festival-holiday-query）

Aurabot QQ 机器人的「节日与纪念日查询」模块（#7）。农历节日与公历固定节日/纪念日分开维护、分开展示，支持按日期查、按名称查和倒计时。

## 功能

- **按日期查**：`/节日 今天`、`/节日 10-01`、`/节日 12-13`，返回当天节日，农历节日一段、公历固定节日一段。
- **按名称查**：`/节日 中秋`、`/节日 国家公祭日`，返回日期和一句话来历。
- **倒计时**：`/节日 下一个节日`、`/节日 国庆 倒计时`，按配置时区的当天日期计算还剩几天。
- 农历节日每年公历日期不同，查询时经 `lunar-javascript` 做农历↔公历转换。
- 公历固定节日只存月日，跨年复用。
- 展示严格分段：中秋、除夕等归农历段；国家公祭日（12-13）、元旦、国庆节等归公历段。

## 安装与启用

1. 在 Aurabot QQ 机器人的模块面板安装本模块（模块 id：`festival-holiday-query`）；也可把本目录复制到 `modules/festival-holiday-query/`。
2. 模块启用后即可使用命令；无需重载机器人以外的服务。
3. 依赖随模块打包，运行时不需要额外 `npm install`。

## 触发指令清单

| 指令 | 说明 | 示例 |
| --- | --- | --- |
| `/节日 今天` | 查今天的节日，农历段与公历段分开列 | `/节日 今天` |
| `/节日 MM-DD` | 查指定公历日期，未写年份时自动取下一次该日期 | `/节日 10-01`、`/节日 12-13` |
| `/节日 名称` | 按名称查日期与一句话来历 | `/节日 中秋`、`/节日 圣诞节` |
| `/节日 下一个节日` | 查从今天起下一个节日及剩余天数 | `/节日 下一个节日` |
| `/节日 名称 倒计时` | 查指定节日还有几天 | `/节日 国庆 倒计时` |
| `/节日 帮助` | 查看命令帮助 | `/节日 帮助` |

别名：`/节日历`、`/festival`、`/holiday`。群聊与私聊均可触发；命令由机器人现有命令框架分发。

## 配置项

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `timezone` | 文本 | `Asia/Shanghai` | 判断“今天”和倒计时基准日的时区；支持 IANA 名称（如 `Asia/Shanghai`）或 `UTC+8` 写法。 |
| `enableCountdown` | 开关 | `true` | 是否开启倒计时。关闭后 `/节日 下一个节日` 与 `/节日 名称 倒计时` 不返回结果。 |
| `dataSources` | 下拉 | `lunar-javascript + builtin-catalog` | 数据来源：`lunar-javascript + builtin-catalog`（推荐，含农历换算）或 `builtin-catalog`（仅内置节日表）。 |

农历节日数据位于 `lib/lunar-data.js`，公历节日数据位于 `lib/solar-data.js`，两组数据独立维护。节日来历为内置简短说明，不依赖网络。

## 内置数据

- 农历节日：春节、元宵、端午、七夕、中元、中秋、重阳、腊八、除夕（除夕按农历腊月最后一天计算，可能是廿九或三十）。
- 公历固定节日/纪念日：元旦、情人节、妇女节、植树节、劳动节、儿童节、建党节、建军节、教师节、国庆节、双十节（10-10）、国家公祭日（12-13）、平安夜、圣诞节。

## 外部依赖与选型

- **lunar-javascript**（npm 包，版本 `1.7.9`，MIT 许可证）：用于农历↔公历转换及农历日期显示。选型理由：纯 JS、无原生依赖、API 稳定（`Solar.fromYmd` / `Lunar.fromDate`），适合打包进模块离线运行。文档：<https://github.com/6tail/lunar-javascript>。
- **esbuild**（devDependency，MIT 许可证）：仅用于构建，把依赖打进 `.build/index.js`。文档：<https://esbuild.github.io/>。
- 本模块不发起网络请求；`module.json` 的 `capabilities` 仅声明 `filesystem`，用于读取打包后的节日表与农历库资源。

## 外部链接

- 农历库文档与源码：<https://github.com/6tail/lunar-javascript>
- 国务院办公厅年度节假日安排（按年份查阅）：<https://www.gov.cn/zhengce/content/>
- esbuild 文档：<https://esbuild.github.io/>

## 开发

```bash
cd modules/festival-holiday-query
npm install
npm run check
npm run build
```

`npm run build` 会生成 `.build/`，由仓库根目录的 `npm pack` 流程打包发布。

## 许可证

MIT © 2026 Aurora (wansanmu)。详见 [LICENSE](LICENSE)。
