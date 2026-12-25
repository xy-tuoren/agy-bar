# agy-bar 使用参考

[快速安装](../README.zh-CN.md) · [English](./reference.md)

## 状态栏指标

默认的 `dashboard` 布局分两行。在较窄的终端分屏里，状态栏会隐藏部分字段，给其余指标留出空间。[深浅色布局预览](https://github.com/xy-tuoren/agy-bar/blob/main/assets/preview.svg)

| 工作区和活动 | 怎么看 |
| --- | --- |
| `~/code/agy-bar (main* +142 -38)` | 当前目录和 Git 分支。`*` 表示工作区有改动，`+` 和 `-` 分别是增删的行数。 |
| `PX 7897` · `@work` | 当前代理端口和本窗口使用的账号。保存多个账号后才会显示账号名。 |
| `DAY` · `WK` · `MO` · `ALL` | 今天、近七天、本月和全部历史的 token 用量。`DAY` 后的金额是今日预估费用。 |
| `[NORMAL]` · `PLAN` · `SANDBOX` | 当前 Vim 模式或执行模式。`CONFIRM` 表示等待批准，`INPUT` 表示等待输入。 |
| `● 34s` · `SUB 2` · `TASK 1` | 当前轮次的耗时、正在运行的子代理数和后台任务数。后台任务包括开发服务器。 |

| 会话指标 | 含义和默认阈值 |
| --- | --- |
| `CTX 50.5% (529K/1.0M)` | 当前输入 token 数占完整上下文窗口的比例，括号内是已用量和总容量。进度条默认在 70% 时变黄，88% 时变红。 |
| `⚠ /compact` | AGY 上报的使用率达到 88% 时提醒压缩。AGY 可能按较小的压缩阈值计算，所以完整窗口只用了一半时也可能出现提醒。 |
| `CACHE 88%·3m42s` | 缓存命中率，以及五分钟缓存窗口的预计剩余时间。倒计时到 90 秒变黄，30 秒变红。 |
| `TTFT 1.9s·158t/s` | 等待首个 token 花了 1.9 秒，之后每秒输出 158 个 token。输出速度单独计算。首个 token 等待达到 8 秒时提醒，15 秒时变红。 |
| `~$0.18` | 当前会话的预估 API 费用，包含嵌套子代理。用 `agy-bar pricing show` 查看单价。 |
| `5h` · `7d` | 当前模型额度池的剩余额度和重置时间。余额降到 25% 时提醒，10% 时变红。 |
| `(ready)` · `(due)` | 五小时额度已到重置时间。`(ready)` 表示周额度还有余额。若周额度已耗尽，可能会显示 `(due)`。 |

当 AGY 未提供输入 token 数或窗口大小时，`CTX` 会沿用 0–100% 范围内的上报值，超出范围则显示 `--`。压缩提醒仍可正常显示。

同一账号的窗口共享额度。即使重置时间没变，只要 AGY 在同一会话里报告余额回升，状态栏也会更新。倒计时到点本身不会把余额改成 100%。

在 macOS 和 Linux 上，收到补额或执行 `/swap refresh` 后，agy-bar 会尝试通知同账号、已核实进程和终端的空闲窗口重绘。其他窗口会在 AGY 下次调用状态栏时同步。如果所有窗口都在空闲，状态栏不会主动联网轮询。可用 `agy usage` 核对当前余额，或在对话框里用 `/swap refresh work` 刷新已保存的 `work` 账号。

后台重新统计时，状态栏继续显示上一次完整结果。读取 CLI 和桌面端的完整历史、从数据库获取精确耗时，需要 Node.js 22.13 或更高版本。Node.js 20 下，`stats` 可以使用 agy-bar 自己记录的用量。

## 标签页标题

| 符号 | 会话状态 |
| --- | --- |
| `●` | 主代理正在运行。 |
| `● [N]` | 主代理空闲，还有 `N` 个子代理在运行。 |
| `?` | 等待批准或输入。 |
| `✗` | 会话报错。 |
| `…` | 正在启动或登录。 |
| `✓` | 主代理和子代理都已空闲，开发服务器等后台任务可能还在运行。 |

默认的 `tabTitleSource auto` 优先显示自定义标题，其次是会话标题，最后是项目和分支名。用 `agy-bar title "检查解析器"` 设置当前标签页的标题，用 `agy-bar title --clear` 恢复自动命名。[Ghostty 标签页实拍](https://github.com/xy-tuoren/agy-bar/blob/main/assets/live-tab-titles.png)

## 个性化配置

用 `agy-bar config preset` 选择 `dashboard`、`compact` 或 `minimal` 布局。修改会在状态栏下次刷新时生效。[主题与进度条预览](https://github.com/xy-tuoren/agy-bar/blob/main/assets/styles-preview.svg)

```sh
agy-bar config show
agy-bar config theme ocean
agy-bar config bar-style squares
agy-bar config enable session contextDelta
agy-bar config disable gitDiff
agy-bar config set modelThreshold.claude.warn 65 modelThreshold.claude.danger 85
```

`agy-bar --help` 列出可选主题、进度条样式和命令。`agy-bar config reset` 恢复默认设置。

## 用量统计与多会话监控

`agy-bar stats 30d --source cli` 查看近 30 天的 CLI 用量。`--source desktop` 筛选桌面端历史，`--source ledger` 使用 agy-bar 自己的记录。加 `--52w` 查看完整热力图，或加 `--json` 导出统计。要查看各个活跃会话的当前状态，运行 `agy-bar monitor --once --plain`。[热力图](https://github.com/xy-tuoren/agy-bar/blob/main/assets/stats-preview.svg) · [监控面板](https://github.com/xy-tuoren/agy-bar/blob/main/assets/monitor-preview.svg)

## 代理与多账号

`agy-bar run -c` 会用检测到的本地代理启动 `agy -c`。用 `agy-bar proxy status` 检查连接，或用 `agy-bar proxy set http://127.0.0.1:7897` 指定地址。`agy-bar proxy unhook` 可移除之前启用的 shell 钩子。[代理与定价预览](https://github.com/xy-tuoren/agy-bar/blob/main/assets/proxy-pricing-preview.svg)

`agy-bar account save work` 会把当前登录保存为 `work`。运行 `agy-bar account add` 可另外登录一个账号，当前账号会保持选中。凭据优先保存在系统钥匙串中，钥匙串不可用时使用本地文件。导入、加密备份和恢复的选项见 `agy-bar account --help`。

在 `agy` 中，`/swap ls` 列出账号，`/swap refresh` 获取实时额度。可按列表序号、别名或唯一前缀选号。通过 `agy-bar run` 或 shell 钩子启动时，`/swap work` 会在输入 `/exit` 后才切换，退出前可用 `/swap cancel` 取消。直接启动原生 `agy` 时会立即切换钥匙串中的账号，新开的会话会使用该账号。[全部 `/swap` 命令](../skills/swap/SKILL.md)

## 隐私与故障排查

- 用量统计以只读方式从本地会话库获取 token 计数和耗时等元数据。用 `agy-bar config set dbTiming off` 可关闭状态栏的数据库查询。切换账号并接续任务时，交接内容还可能包含近期对话片段和工作区文件摘要。用 `agy-bar handoff --print` 可先查看交接内容。
- 预估费用依次采用自定义单价、本地缓存的公开单价、内置单价。运行 `agy-bar config set pricingAutoSync off` 可关闭价格自动更新。
- 状态栏没有出现时，运行 `agy-bar doctor`。如果输入 `/stats` 后仍调用模型，用 `agy-bar hook status` 检查钩子。安装时可用 `--no-tui-hook` 跳过本地斜杠命令钩子，用 `--no-title` 跳过标签页标题设置。
- 终端字体无法显示进度条时，试试 `agy-bar config bar-style ascii`。在源码目录中，用 `npm run preview` 预览布局，用 `npm test` 运行测试。
