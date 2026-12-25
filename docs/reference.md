# agy-bar reference

[Quick start](../README.md) · [简体中文](./reference.zh-CN.md)

## Status bar labels

The default `dashboard` layout uses two lines. On narrow panes it drops fields to keep the remaining values readable. [Light and dark layout examples](https://github.com/xy-tuoren/agy-bar/blob/main/assets/preview.svg)

| Workspace and activity | How to read it |
| --- | --- |
| `~/code/agy-bar (main* +142 -38)` | The current directory and branch. `*` marks a dirty working tree. `+` and `-` count added and removed lines. |
| `PX 7897` · `@work` | The active proxy port and the account for this window. The account badge appears when you have multiple saved accounts. |
| `DAY` · `WK` · `MO` · `ALL` | Tokens used today, in the last seven days, this calendar month, and across all history. The dollar amount next to `DAY` is today’s estimated cost. |
| `[NORMAL]` · `PLAN` · `SANDBOX` | The active Vim or execution mode. `CONFIRM` and `INPUT` indicate that the agent is waiting for you. |
| `● 34s` · `SUB 2` · `TASK 1` | Elapsed time for the current turn, running subagents, and background tasks such as a dev server. |

| Session metric | Meaning and default thresholds |
| --- | --- |
| `CTX 50.5% (529K/1.0M)` | Current input tokens as a percentage of the full context window, followed by the used and total token counts. The gauge turns amber at 70% and red at 88% by default. |
| `⚠ /compact` | Appears when AGY reports at least 88% usage by default. AGY can measure against a smaller compaction budget, so the hint can appear when the full window is only half used. |
| `CACHE 88%·3m42s` | Cache hit rate and estimated time left in the five-minute cache window. The timer turns amber at 90 seconds and red at 30. |
| `TTFT 1.9s·158t/s` | Time to first token, then streaming tokens per second. The speed excludes the initial wait. TTFT warns at 8 seconds and turns red at 15. |
| `~$0.18` | Estimated API cost for the conversation, including nested subagents. Use `agy-bar pricing show` to see the rates. |
| `5h` · `7d` | Remaining quota and reset time for the current model pool. The gauge warns at 25% remaining and turns red at 10%. |
| `(ready)` · `(due)` | The five-hour reset time has passed. `(ready)` indicates weekly quota is available. `(due)` can appear when the weekly limit still blocks use. |

When AGY omits the input count or the window size, `CTX` falls back to a reported percentage between 0% and 100%. An out-of-range reading displays as `--` and can still trigger the compaction hint.

Windows using the same account share quota readings. When AGY reports a balance increase in a session, the status bar reflects it even if the reset time stays the same. Reaching the end of a countdown alone does not set the balance to 100%.

On macOS and Linux, a refill or `/swap refresh` requests a redraw in idle windows whose account, process and terminal agy-bar can verify. Other windows sync the next time AGY calls the status bar. When all windows are idle, the bar does not poll the network. Run `agy usage` to check the current balance or enter `/swap refresh work` to refresh a saved account named `work`.

During a history refresh, the status bar keeps the last complete totals on screen. Full CLI and Desktop history and database-backed timings use Node.js 22.13 or newer. On Node.js 20, `stats` can use the local usage ledger.

## Tab titles

| Prefix | Session state |
| --- | --- |
| `●` | The main agent is working. |
| `● [N]` | The main agent is idle and `N` subagents are running. |
| `?` | The session needs approval or input. |
| `✗` | The session reported an error. |
| `…` | The session is starting or authenticating. |
| `✓` | The agent and subagents are idle. A dev server may still be running. |

With `tabTitleSource auto`, the title uses a custom topic if set, then the conversation title, then the project and branch. Set a topic with `agy-bar title "Review parser"` or restore the automatic title with `agy-bar title --clear`. [Tab titles in Ghostty](https://github.com/xy-tuoren/agy-bar/blob/main/assets/live-tab-titles.png)

## Configuration

Choose `dashboard`, `compact`, or `minimal` with `agy-bar config preset`. Changes take effect on the next status bar refresh. [Theme and gauge previews](https://github.com/xy-tuoren/agy-bar/blob/main/assets/styles-preview.svg)

```sh
agy-bar config show
agy-bar config theme ocean
agy-bar config bar-style squares
agy-bar config enable session contextDelta
agy-bar config disable gitDiff
agy-bar config set modelThreshold.claude.warn 65 modelThreshold.claude.danger 85
```

`agy-bar --help` lists themes, bar styles, and commands. `agy-bar config reset` restores the defaults.

## Stats and monitoring

`agy-bar stats 30d --source cli` shows the last 30 days of CLI usage. Choose `desktop` for Desktop history or `ledger` for agy-bar’s own records. Add `--52w` for the full heatmap or `--json` for machine-readable totals. For a snapshot of active sessions, use `agy-bar monitor --once --plain`. [Heatmap](https://github.com/xy-tuoren/agy-bar/blob/main/assets/stats-preview.svg) · [Monitor](https://github.com/xy-tuoren/agy-bar/blob/main/assets/monitor-preview.svg)

## Proxy and accounts

`agy-bar run -c` launches `agy -c` with the detected local proxy. Check the connection with `agy-bar proxy status` or set an address with `agy-bar proxy set http://127.0.0.1:7897`. `agy-bar proxy unhook` removes the optional shell hook. [Proxy and pricing preview](https://github.com/xy-tuoren/agy-bar/blob/main/assets/proxy-pricing-preview.svg)

`agy-bar account save work` saves your current login. `agy-bar account add` opens a separate sign-in and keeps the active account selected. The vault uses the OS keyring when available, with a local file fallback. For import, encrypted backup, and restore options, run `agy-bar account --help`.

Inside `agy`, `/swap ls` lists the accounts and `/swap refresh` fetches their live quotas. Select an account by number, alias, or unique prefix. With `agy-bar run` or the shell hook, `/swap work` stages the switch until `/exit`. Use `/swap cancel` to discard it. With plain, unwrapped `agy`, the switch takes effect in the keyring immediately. Open a new session to use it. [All `/swap` commands](../skills/swap/SKILL.md)

## Privacy and troubleshooting

- Usage statistics read token counts and timing metadata from local conversation databases in read-only mode. To turn off database lookups in the status bar, run `agy-bar config set dbTiming off`. An account handoff can also include excerpts from the recent transcript and workspace artifacts. Preview the handoff with `agy-bar handoff --print`.
- Cost estimates use custom rates, cached public rates, or built-in rates, in that order. To turn off automatic price updates, run `agy-bar config set pricingAutoSync off`.
- If the status bar is missing, run `agy-bar doctor`. If `/stats` reaches the model, check `agy-bar hook status`. The `--no-tui-hook` install flag skips the local slash-command hook, and `--no-title` skips tab-title setup.
- If your terminal font can’t display the gauge, try `agy-bar config bar-style ascii`. To preview the layouts from a checkout, run `npm run preview`. Run the test suite with `npm test`.
