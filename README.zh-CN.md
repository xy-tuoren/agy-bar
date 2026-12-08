# agy-bar

[English](./README.md) · **简体中文** · [快速安装](#快速安装) · [功能展示](#核心功能展示) · [使用参考](./docs/reference.zh-CN.md)

Antigravity CLI（`agy`）的双行状态栏。工作时可以看到 Git 改动、上下文占用、响应耗时和剩余额度。开了多个终端，看标签页标题就知道哪个会话在等你确认。

[![CI](https://github.com/xy-tuoren/agy-bar/actions/workflows/ci.yml/badge.svg)](https://github.com/xy-tuoren/agy-bar/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/agy-bar.svg)](https://www.npmjs.com/package/agy-bar)
[![Provenance](https://img.shields.io/badge/npm-provenance-brightgreen.svg)](https://www.npmjs.com/package/agy-bar)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)
[![零依赖](https://img.shields.io/badge/dependencies-0-blue.svg)](./package.json)
[![MIT 许可证](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

![状态栏在深浅主题下的正常、预警和高占用状态，以及单行紧凑布局](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/preview.svg)

## 快速安装

支持 macOS、Linux 和 Windows。需要先安装 `agy` 和 **Node.js 20 或更高版本**。

```sh
npx -y agy-bar@latest install --yes
agy-bar doctor
```

`doctor` 检查通过后，重启 `agy`。如果终端找不到 `agy-bar`，把安装时提示的命令目录加入 `PATH`。安装器使用 AGY 原生的 `statusLine` 和 `title` 接口，并保留已有的自定义标题设置。

从源码安装时，在仓库目录运行 `node bin/agy-bar.mjs install --yes`。也可以让 AI 代装，把安装指南发给它即可。[AI 安装指南](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/AGENTS.md)

## 核心功能展示

### 怎么看状态栏

![Ghostty 状态栏实拍，显示 Git 改动、缓存命中率、响应耗时，以及五小时和每周的剩余额度](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/live-statusline.png)

- **第一行**显示工作目录、Git 分支和模型。图中的 `+14.3K -803` 是增删行数，`PX 7897` 是代理端口。右侧 `DAY`、`WK`、`MO`、`ALL` 分别统计今天、近七天、本月和全部历史的 token 用量。
- **第二行**显示上下文占用（`CTX`）、缓存命中率与剩余时间（`CACHE`）、会话预估费用，以及 `5h` / `7d` 额度的重置时间。图中等首个 token 用了 **9.7 秒**，之后每秒输出 **49 个 token**。[指标与告警阈值](./docs/reference.zh-CN.md#状态栏指标)

### 主题与进度条样式

同样的占用率可以用分段条、圆点、方块或 ASCII 字符表示。运行 `agy-bar preview --theme nord --bar-style squares` 就能在自己的终端试色。喜欢这套搭配，可以用 `agy-bar config theme nord` 和 `agy-bar config bar-style squares` 保存。

![八种进度条在三种占用率下的对比，以及不同主题和配色模式的效果](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/styles-preview.svg)

### 历史用量与 52 周热力图

`agy-bar stats 7d --52w` 把近七天的 token 用量和预估 API 费用放在一张面板里，热力图可以回看过去一年的每日活动。Node.js 22.13 及以上版本可从本地 SQLite 库读取 CLI 和桌面端的完整用量记录。在 `agy` 对话框里输入 `/stats today` 就能看今天的统计，由本地钩子处理，模型用量为零。

![Token 统计面板，包含 52 周热力图、每日用量、连续活跃天数和各模型的用量](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/stats-preview.svg)

### 标签页与多会话监控

图里的 Ghostty 标签页用 `●` 表示正在工作，`✓` 表示空闲。如果标题前出现 `?`，说明会话在等你输入或批准工具调用。[全部六种标签页状态](./docs/reference.zh-CN.md#标签页标题)

![Ghostty 标签页实拍，多个对话标题前分别带有运行和空闲标记](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/live-tab-titles.png)

想同时查看各个会话时，在旁边的分屏运行 `agy-bar monitor`。下图里，`api-svc` 在等批准，`web-app` 还有三个子代理在跑。

![多会话监控面板，四个工作区各占一行，列出状态、模型、上下文、缓存、速度和费用](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/monitor-preview.svg)

### 免 TUN 本地代理与模型定价

用 `agy-bar run` 启动，会话就能走本地代理，无需开启 TUN。`agy-bar proxy status` 会列出检测到的地址和连通情况。如果希望直接输入 `agy` 也走代理，运行 `agy-bar proxy hook`，或在安装时传入 `--proxy-hook`。

状态栏按模型单价估算费用。`agy-bar pricing show` 会列出每百万 token 的价格，以及采用的是自定义单价、缓存单价还是内置单价。

![代理状态检测到 127.0.0.1:7897 上的 Clash，下方列出模型价格缓存和 token 单价](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/proxy-pricing-preview.svg)

### 中途换账号，接着做当前任务

在终端里把当前登录保存为 `work`，再登录另一个账号，取名 `backup`。

```sh
agy-bar account save work
agy-bar account add backup
```

在 `agy` 里输入 `/swap ls` 可以查看已保存的账号和额度。如果是用 `agy-bar run` 或 shell 钩子启动的会话，先用 `/swap backup` 选好账号，再输入 `/exit`，就能在 `backup` 下继续当前标签页的任务。退出前可用 `/swap cancel` 取消切换。[账号切换说明](./docs/reference.zh-CN.md#代理与多账号)

## 常用命令

| 在终端运行 | 用途 |
| --- | --- |
| `agy-bar config preset compact` | 切换到单行布局，下次刷新即生效。 |
| `agy-bar title "检查解析器"` | 设置当前标签页的标题。用 `agy-bar title --clear` 恢复自动命名。 |
| `agy-bar monitor --once --plain` | 输出一次会话快照，方便写日志或在脚本里使用。 |
| `agy-bar switch` | 查看各账号的剩余额度，选择要使用的账号。 |

## 更新与卸载

再次运行上面的安装命令即可更新。`agy-bar uninstall` 会恢复原有状态栏并移除托管钩子。`--remove-skill` 会一并移除配套技能，`--purge` 会删除 agy-bar 的本地数据目录。

[配置、隐私与故障排查](./docs/reference.zh-CN.md) · [更新日志](./CHANGELOG.md) · [Agent 索引](./llms.txt) · [MIT 许可证](./LICENSE) · [LINUX DO 社区](https://linux.do)
