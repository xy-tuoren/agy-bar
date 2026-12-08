# agy-bar

[English](./README.md) · **简体中文**

Antigravity CLI（`agy`）的双行状态栏。看一眼就知道当前项目用的是哪个模型、上下文用了多少、额度何时重置。开了多个终端时，标签页标题会标出哪个会话在等你确认。

[![CI](https://github.com/xy-tuoren/agy-bar/actions/workflows/ci.yml/badge.svg)](https://github.com/xy-tuoren/agy-bar/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/agy-bar.svg)](https://www.npmjs.com/package/agy-bar)

![Ghostty 中的 agy-bar，显示 Git 改动、上下文占用、响应耗时和剩余额度](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/live-statusline.png)

## 快速安装

支持 macOS、Linux 和 Windows。需要已安装 `agy` 和 **Node.js 20 或更高版本**，没有第三方运行时依赖。

```sh
npx -y agy-bar@latest install --yes
agy-bar doctor
```

`doctor` 检查通过后，重启 `agy`。如果终端找不到 `agy-bar`，把安装时提示的命令目录加入 `PATH`。

从源码安装时，在仓库目录运行 `node bin/agy-bar.mjs install --yes`。如果想让 AI 代装，把这份[安装指南](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/AGENTS.md)发给它即可。

安装器使用 AGY 原生的 `statusLine` 和 `title` 接口，并保留已有的自定义标签页标题。需要本地代理时，用 `agy-bar run` 启动即可，无需开启 TUN。如果希望直接输入 `agy` 也走代理，运行 `agy-bar proxy hook`，或在安装时传入 `--proxy-hook`。

## 怎么看状态栏

- **第一行**显示工作目录、Git 分支与改动、模型，以及今天、近七天、本月和全部历史的 token 用量。首次统计时会显示 `USAGE scanning…`。
- **第二行**显示上下文占用（`CTX`）、缓存命中率和剩余时间（`CACHE`）、首个 token 的等待时间（`TTFT`）、输出速度、会话预估费用，以及 `5h` / `7d` 剩余额度。
- **标签页标题**里，`●` 表示正在运行，`?` 表示等待输入或批准，`✓` 表示空闲。[查看六种标签页状态](./docs/reference.zh-CN.md#标签页标题)

## 常用命令

| 在终端运行 | 用途 |
| --- | --- |
| `agy-bar stats 7d` | 查看近七天的 token 用量和预估 API 费用。加 `--52w` 可看 52 周活动热力图。 |
| `agy-bar monitor` | 在另一个终端分屏查看所有活跃的 `agy` 会话。 |
| `agy-bar config preset compact` | 切换到单行布局，下次刷新即生效。 |
| `agy-bar account save work` | 将当前登录保存为 `work`。要添加另一个账号，运行 `agy-bar account add`。 |
| `agy-bar switch` | 查看各账号的剩余额度，选择要使用的账号。 |

在 `agy` 对话框里，输入 `/stats today` 看今天的用量，或用 `/swap ls` 列出已保存的账号。这两条命令由本地钩子处理，不消耗模型 token。如果是通过 `agy-bar run` 或 shell 钩子启动的会话，可以先用 `/swap work` 选好账号，再输入 `/exit`，当前标签页的任务就会在 `work` 下继续。

## 更新与卸载

再次运行上面的安装命令即可更新。`agy-bar uninstall` 会恢复原有状态栏并移除托管钩子。`--remove-skill` 会一并移除配套技能，`--purge` 会删除 agy-bar 的本地数据目录。

[配置、隐私与故障排查](./docs/reference.zh-CN.md) · [更新日志](./CHANGELOG.md) · [Agent 索引](./llms.txt) · [MIT 许可证](./LICENSE) · [LINUX DO 社区](https://linux.do)
