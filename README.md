# agy-bar

**English** · [简体中文](./README.zh-CN.md)

A two-line status bar for Antigravity CLI (`agy`). See which project and model you’re using, how much context you’ve used, and when your quota resets. Tab titles show which session needs your attention.

[![CI](https://github.com/xy-tuoren/agy-bar/actions/workflows/ci.yml/badge.svg)](https://github.com/xy-tuoren/agy-bar/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/agy-bar.svg)](https://www.npmjs.com/package/agy-bar)

![agy-bar in Ghostty showing a Git diff, context usage, response time and remaining quota](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/assets/live-statusline.png)

## Quick start

You need `agy` and Node.js **20 or newer** on macOS, Linux, or Windows. The package has zero runtime dependencies.

```sh
npx -y agy-bar@latest install --yes
agy-bar doctor
```

Once `doctor` passes, restart `agy`. If your shell can’t find `agy-bar`, add the bin directory printed by the installer to your `PATH`.

From a checkout, run `node bin/agy-bar.mjs install --yes`. For an AI-assisted install, give your agent the [installation guide](https://raw.githubusercontent.com/xy-tuoren/agy-bar/main/AGENTS.md).

The installer uses AGY’s native `statusLine` and `title` hooks and respects custom tab titles. To launch through a local proxy without TUN, run `agy-bar run`. To make plain `agy` use the proxy too, explicitly enable the shell hook with `agy-bar proxy hook` or pass `--proxy-hook` during installation.

## Reading the status bar

- The **first line** shows the workspace, Git branch and diff, model, and token totals for today, the last seven days, this month, and all time. `USAGE scanning…` appears during the first history scan.
- The **second line** shows context used (`CTX`), cache hit rate and expiry (`CACHE`), time to first token (`TTFT`), streaming speed, estimated conversation cost, and remaining `5h` / `7d` quotas.
- In **tab titles**, `●` means working, `?` means the session needs input or approval, and `✓` means idle. [All six tab states](./docs/reference.md#tab-titles)

## Common commands

| In your terminal | What it does |
| --- | --- |
| `agy-bar stats 7d` | Show token usage and estimated API cost for the last week. Add `--52w` for a 52-week activity heatmap. |
| `agy-bar monitor` | Watch active `agy` sessions together in a second terminal pane. |
| `agy-bar config preset compact` | Switch to a single-line layout on the next refresh. |
| `agy-bar account save work` | Save your current login as `work`. Use `agy-bar account add` to sign in to another account. |
| `agy-bar switch` | Choose a saved account and inspect its remaining quota. |

Inside `agy`, `/stats today` shows today’s usage and `/swap ls` lists saved accounts. The installed hook handles both commands locally with zero model tokens. In a session started with `agy-bar run` or the shell hook, `/swap work` stages a switch. Type `/exit` to continue that tab’s task on `work`.

## Update & uninstall

Rerun the install command above to update. `agy-bar uninstall` restores the previous status bar and removes the managed hooks. Add `--remove-skill` to remove the companion skills too, or `--purge` to delete agy-bar’s local data directory.

[Configuration, privacy and troubleshooting](./docs/reference.md) · [Changelog](./CHANGELOG.md) · [Agent index](./llms.txt) · [MIT license](./LICENSE) · [LINUX DO community](https://linux.do)
