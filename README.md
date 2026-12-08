# agy-bar

**English** · [简体中文](./README.zh-CN.md) · [Quick start](#quick-start) · [Feature showcase](#feature-showcase) · [Reference](./docs/reference.md)

A two-line status bar for Antigravity CLI (`agy`). See your Git diff, context usage, response time, and remaining quota as you work. When several sessions are open, their tab titles tell you which one needs your attention.

[![CI](https://github.com/xy-tuoren/agy-bar/actions/workflows/ci.yml/badge.svg)](https://github.com/xy-tuoren/agy-bar/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/agy-bar.svg)](https://www.npmjs.com/package/agy-bar)
[![Provenance](https://img.shields.io/badge/npm-provenance-brightgreen.svg)](https://www.npmjs.com/package/agy-bar)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)
[![Zero dependencies](https://img.shields.io/badge/dependencies-0-blue.svg)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

![Status bar in light and dark themes, with examples of normal usage, quota warnings, and the compact layout](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/preview.svg)

## Quick start

You need `agy` and Node.js **20 or newer** on macOS, Linux, or Windows.

```sh
npx -y agy-bar@latest install --yes
agy-bar doctor
```

Once `doctor` passes, restart `agy`. If your shell can’t find `agy-bar`, add the bin directory printed by the installer to your `PATH`. The installer uses AGY’s native `statusLine` and `title` hooks and respects existing custom title settings.

From a checkout, run `node bin/agy-bar.mjs install --yes`. For an AI-assisted install, give your agent the [installation guide](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/AGENTS.md).

## Feature showcase

### Reading the status bar

![Live Ghostty status bar showing a Git diff, cache hit rate, response time, and separate five-hour and weekly quotas](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/live-statusline.png)

- The **first line** identifies the workspace, branch, and model. In this Ghostty session, `+14.3K -803` is the Git diff and `PX 7897` is the proxy port. `DAY`, `WK`, `MO`, and `ALL` track token usage over time.
- The **second line** shows context used (`CTX`), cache hit rate and expiry (`CACHE`), estimated conversation cost, and the `5h` and `7d` quota resets. Here the first token took **9.7 seconds** and subsequent output streamed at **49 tokens/s**. [Metric and alert reference](./docs/reference.md#status-bar-labels)

### Themes and gauge styles

The same readings can use segments, dots, squares, or ASCII. Try `agy-bar preview --theme nord --bar-style squares` in your terminal. To keep that combination, run `agy-bar config theme nord` and `agy-bar config bar-style squares`.

![Eight gauge styles at three levels of usage, followed by theme and color mode comparisons](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/styles-preview.svg)

### Usage history and the 52-week heatmap

`agy-bar stats 7d --52w` puts the last seven days of token usage and estimated API cost alongside a year of daily activity. Full CLI and Desktop history uses local SQLite metadata on Node.js 22.13 or newer. Inside `agy`, `/stats today` opens today’s report through the local hook with zero model tokens.

![Token dashboard with a 52-week activity heatmap, daily totals, streaks, and usage by model](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/stats-preview.svg)

### Tab titles and live sessions

In Ghostty, `●` marks a working session and `✓` an idle one. A tab marked `?` is waiting for input or tool approval. [All six tab states](./docs/reference.md#tab-titles)

![Ghostty tabs displaying conversation titles with working and idle indicators](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/live-tab-titles.png)

Open `agy-bar monitor` in a second pane to see what each session is doing. In this example, `api-svc` is waiting for approval while `web-app` has three subagents running.

![Live monitor showing four workspaces, their states, models, context usage, cache, speed, and cost](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/monitor-preview.svg)

### Local proxy and model pricing

`agy-bar run` launches `agy` through your local proxy without enabling TUN. `agy-bar proxy status` shows which address it found and whether it’s reachable. To use the proxy when you type plain `agy`, enable the shell hook with `agy-bar proxy hook` or pass `--proxy-hook` during installation.

The cost figures use per-model rates. `agy-bar pricing show` displays the rates per million tokens and whether they come from a custom override, the pricing cache, or the built-in defaults.

![Proxy status detecting Clash at 127.0.0.1:7897, with the model pricing cache and token rates below](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/proxy-pricing-preview.svg)

### Switching accounts mid-task

Save the current login as `work`, then sign in to a second account as `backup` from your terminal.

```sh
agy-bar account save work
agy-bar account add backup
```

Inside `agy`, `/swap ls` lists saved accounts and their quotas. In a session started with `agy-bar run` or the shell hook, `/swap backup` stages a switch. Type `/exit` to continue that tab’s task on `backup`, or `/swap cancel` to stay on `work`. [Account switching reference](./docs/reference.md#proxy-and-accounts)

## Common commands

| In your terminal | What it does |
| --- | --- |
| `agy-bar config preset compact` | Switch to a single-line layout on the next refresh. |
| `agy-bar title "Review parser"` | Set the current tab’s topic. Use `agy-bar title --clear` to restore the automatic title. |
| `agy-bar monitor --once --plain` | Print a snapshot of active sessions for a log or script. |
| `agy-bar switch` | Choose a saved account and inspect its remaining quota. |

## Update & uninstall

Rerun the install command above to update. `agy-bar uninstall` restores the previous status bar and removes the managed hooks. Add `--remove-skill` to remove the companion skills too, or `--purge` to delete agy-bar’s local data directory.

[Configuration, privacy and troubleshooting](./docs/reference.md) · [Changelog](./CHANGELOG.md) · [Agent index](./llms.txt) · [MIT license](./LICENSE) · [LINUX DO community](https://linux.do)
