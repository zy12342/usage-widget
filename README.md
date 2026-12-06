# Balance & Usage Widget for DeepSeek Harness (sidebar balance + recharge / spend tracker)

A quick balance viewer for DeepSeek Harness — good news for the balance-anxious. The sidebar badge also shows the current official pricing period (peak / off-peak) and how long until the next switch, without opening anything; click it for balance, bonus credit, a local recharge/spend session tracker and the platform usage shortcut. Low balances are highlighted.

## Quick answer

A **DeepSeek Harness sidebar widget** for **account balance, usage and spending**: it shows your balance and bonus credit, the official **peak / off-peak pricing period** with a countdown, and a **local recharge / spend tracker** — press **Start**, use DSH for a while, press **End**, and the popover shows how much you recharged and spent in that period. It uses DSH's own account service, so no API key or platform login token is needed.

## When to use it

- You keep opening the DeepSeek platform to check your **balance** and want it on the DSH sidebar instead.
- You want to **record how much you spend over a period** (a day, a week, a session) without keeping a spreadsheet.
- You want to know whether you are in **peak or off-peak pricing** (and how long remains) before starting a long task.
- You want a **usage widget** that stays out of the way and never blocks DSH if the account service is unavailable.

中文：想要 DSH 侧边栏直接显示**余额**；想记录一段时间的**充值 / 消费**；想随时知道当前是**高峰还是空闲**、还剩多久切换；想要一个不挡路、失败也不影响 DSH 的**余额 / 用量小组件**。

> Formerly a context-usage widget. The Harness now renders its own context meter
> below the composer and token-usage pills in the composer dock, so this widget
> focuses on account information instead of repeating those readings.

> **Personal share.** Built for my own use and released as-is — if something is
> off, please be patient; issues and suggestions are welcome. The gemstone tiers
> are there so checking the balance feels a little more VIP.

![badge](https://raw.githubusercontent.com/zy12342/usage-widget/main/icon.svg)

## What's new in 1.1.0

- **Session tracker** — press **Start**, use DSH, press **End**, and read **recharge** and **spend** totals for that period. The ledger is computed locally from balance samples (every 60 s while DSH is open); there is no consumption API, so history before the first sample cannot be backfilled.
- **Peak / off-peak countdown** — the badge now shows how long remains until the next switch (`空闲 · 剩2:30`).
- **More compact panel** — about 8 rows instead of 13; the current-model row and the sync-time line are gone, and the usage / Models & pricing links moved to the footer.
- **No API key or login token** — balance comes from DSH's own account service; the ledger stays on this machine.

中文一句话版：**新增「本次统计」（开始 / 结束，记累计充值 + 累计消费）**；**高峰 / 空闲徽章旁显示剩余时间**；**弹窗更紧凑（约 13 行 → 8 行，去掉模型行和同步时间行）**；**不需要 API key / 登录 token，数据只存本机**。

## Screenshots

![Screenshot: sidebar balance badge](https://raw.githubusercontent.com/zy12342/usage-widget/main/assets/screenshots/badge.png)

![Screenshot: balance card with session tracker](https://raw.githubusercontent.com/zy12342/usage-widget/main/assets/screenshots/card.png)

> The icon uses the DeepSeek Harness brand whale mark (a Harness plugin borrowing the Harness brand artwork).

## What it shows

- **Sidebar badge** — the whale mark plus the current balance next to the settings button (in the narrow rail only the whale). The whale and amount are rendered with balance-tier textures: ruby (<10), amber (10–29.99), jade (30–99.99), metallic gold (>=100).
- **Popover** — a compact one-screen card: balance (20px) with bonus credit below it, the session tracker (recharge / spend side by side), the peak/off-peak badge in the header (countdown + next switch in its tooltip), and a footer with the platform usage link on the left and the Models & pricing link on the right.
- **Live** — balance is refreshed when the popover opens and every 60 seconds.
- **Local sampling** — every balance refresh is also sampled into a local JSONL file (this machine only, never uploaded) so the session tracker can diff recharge / spend / bonus changes. Sampling starts with the first refresh after install; DeepSeek has no consumption API, so nothing historical can be backfilled, and no platform login token is needed.
- **Session tracking** — press **Start** to clear the previous record and begin accumulating two totals from the current balance baseline: **recharge** and **spend**. Press **End** to stop and keep the result; pressing **Start** again clears it. The block shows the session start time only (no "now" clock); a brief glow on the button confirms a successful Start/End, and balance refreshes never animate.
- **Pricing period** — the sidebar badge shows `高峰` (peak) or `空闲` (off-peak) in Beijing time plus the **remaining time until the next switch**: `空闲 · 剩2:30` / `高峰 · 剩0:45` (the `剩` prefix marks it as a countdown, not a clock time), following the official Models & Pricing rules. The host syncs the official page **daily by default** (hourly retry on failure) and falls back to built-in rules; the panel no longer shows the sync time. Peak hours are Mon–Fri 09:00–12:00 / 14:00–18:00 Beijing time, excluding Chinese public holidays; weekends and holidays are off-peak. Hovering shows the exact switch time and target period.
- **Theme-aware** — colors follow the active DSH theme; readable in light and dark modes.
- **Safe by design** — every optional service is error-isolated; a failure shows a dash instead of blocking DSH. The host routes also reject cross-site browser requests (`Sec-Fetch-Site` / `Origin`), so other web pages cannot change the local session or ledger.

## Balance textures

The whale icon, the sidebar amount and the popover balance use gemstone/metal textures by primary wallet amount (CNY, then USD, then the first wallet):

| Amount | Texture |
| --- | --- |
| below 10 | ruby (dark rim, jewel red, light window) |
| 10 – 29.99 | amber / citrine |
| 30 – 99.99 | jade |
| 100 and above | metallic gold (multi-band reflections, subtle 5 s sheen) |

Below 10 the panel also shows a `Low balance` warning. Thresholds are hardcoded in `client.js` (`balanceTier`).

## Requirements

- DeepSeek Harness `>= 0.2.0` (Web client).
- Sign in to a DeepSeek account to see balance and bonus credit. Without an account the badge shows a dash.

## Install

From the plugin manager: **Settings → Plugins**, install the package `@mark.zy/usage-widget`.

For a local source checkout, install the bundle with the plugin manager and point it at this directory (`install_bundle`, target = this folder's absolute path).

After installing or updating, **quit DSH completely and reopen it** — client plugins load at startup, a page refresh is not enough.

## Usage

1. The badge sits at the bottom of the sidebar, next to the settings button.
2. Click it to open the account panel; click anywhere outside to close it.
3. The platform usage link opens the DeepSeek platform usage page in a new tab.

## Data sources & privacy

| Data | Source | Notes |
| --- | --- | --- |
| Balance / bonus credit | DSH's built-in account service (`remote.account.getBalance`) | The same service DSH itself uses; the widget only formats the numbers |
| Recharge / spend samples (session tracking) | Local balance samples, stored by the host as JSONL | `$DSH_HOME/usage-widget/balance-history.jsonl`; sampled every 60s while DSH is open; diffed into recharge/spend/bonus for the session tracker; never uploaded |
| Pricing period | Host route `/usage-widget/api/pricing` | Host fetches the public DeepSeek Models & Pricing page daily; a public holiday calendar is best-effort |
| Platform usage URL | DSH account state (`links.usageUrl`) | Only `http:` / `https:` URLs are rendered; opens with `noopener noreferrer` |

- The client makes **no external network requests** and stores nothing in the browser (no localStorage, cookies, files or credentials). It only talks to the bundle-local host routes.
- The host appends balance samples to `$DSH_HOME/usage-widget/balance-history.jsonl` (timestamp + per-currency balance, no account identifiers) so the recharge/spend ledger survives restarts; the file never leaves the machine and is capped to 400 days / 20,000 samples. Delete it to reset the ledger.
- The host module fetches only `api-docs.deepseek.com` (pricing page) and `timor.tech` (Chinese holiday calendar) to build the pricing-period badge; no account data is sent.
- It reads **no API keys or account credentials**; profile fields (email, phone) are never requested or displayed.

See [SECURITY.md](SECURITY.md) for the full security notes.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Badge missing after install/update | Fully quit DSH and reopen (not just refresh). Check Settings → Plugins that `@mark.zy/usage-widget` is enabled. |
| Badge shows a dash | Not signed in, or the account service is unavailable. |
| Balance is stale | The panel refreshes on open and every 60 seconds; the platform may lag behind real spending. |
| Session totals show `…` / `—` | The tracker needs two balance samples after Start; samples are only taken while DSH is open, and nothing is backfilled. |
| Session totals look off | Local 60s sampling can only see net changes: a top-up and a spend between two samples may cancel out; refunds / bonus expiry can appear as spend. Use the platform usage export for official numbers. |
| Text is amber | The balance is below the low-balance threshold (see above). |

## FAQ

**How can I see my DeepSeek balance inside DSH?**
Install this widget and look at the sidebar footer: the badge shows the current balance; click it for balance, bonus credit and the pricing period.

**Can it track how much I spend over a period?**
Yes. It samples the account balance locally and turns the differences into **recharge** and **spend** totals. Press **Start** before the period you want to measure and **End** after it; the result stays visible until the next Start. Only time after the first sample is covered — DeepSeek exposes no consumption API, so history cannot be backfilled.

**Does it need an API key or the platform login token?**
No. Balance comes from DSH's built-in account service (`remote.account.getBalance`); the widget never reads credentials or API keys.

**How does the peak / off-peak badge work?**
It follows the official DeepSeek Models & Pricing windows in Beijing time, synced daily by the host; hovering shows the next switch time, and the badge shows the remaining time (for example `空闲 · 剩2:30`).

**Why do recharge / spend totals sometimes look slightly off?**
Sampling happens every 60 seconds while DSH is open: a top-up and a spend between two samples can cancel out, and refunds or bonus expiry may appear as spend. For official numbers, export the platform usage data.

## Design notes

- Appends to `sidebar.footer.action` and `shell.overlay`; it never replaces the account button or the composer controls.
- Context pressure and token usage stay in the Harness-owned composer UI; this plugin deliberately does not duplicate them.
- Initialization and every slot registration are error-isolated, and the plugin does not use `immediately: true`.

## Uninstall

```bash
dsh plugin --profile desktop remove @mark.zy/usage-widget
```

Or disable/remove it in Settings → Plugins.

## 中文说明

- **功能**：侧边栏底部显示账户余额；点开可看余额、赠送额度和平台用量入口；余额按档位呈现质感：<10 红宝石（并显示余额偏低警告）、10–30 琥珀、30–100 翡翠、≥100 黄金。弹窗另有「本次统计」：点「开始」清空上次记录、从当前余额基线累计「累计充值 / 累计消费」，标出开始时间；点「结束」停止并保留结果，再点「开始」会清空重记。
- **说明**：上下文占用和 token 用量由 DSH 自带的输入框下方指标显示，本插件不再重复。计费时段规则由 Host **默认每天自动同步**官方价格页（失败每小时重试、失败用内置规则），面板不再显示同步时间；底部只留「平台用量」和「模型 & 价格」两个入口。
- **数据**：全部来自 DSH 自带的账户服务；充值/消费由本机每 60 秒采样余额后做差值得到（只存本机 `~/.dsh/usage-widget/balance-history.jsonl`，不上传、不读密钥、不联网）。DeepSeek 没有消费接口，所以只能从开始采样之后记录，历史补不回来。
- **安装**：插件管理器安装 `@mark.zy/usage-widget`，装完**完全退出 DSH 再打开**。
- **常见问题**
  - **怎么在 DSH 里看 DeepSeek 余额？** 安装后看侧栏底部徽章；点开可看余额、赠送额度和计费时段。
  - **能统计一段时间的充值 / 消费吗？** 能：本机采样余额做差值，点「开始」开始记账、点「结束」停止并保留结果；只覆盖开始采样之后的数据。
  - **需要 API key 或平台登录 token 吗？** 不需要，余额来自 DSH 自带的账户服务。
  - **高峰 / 空闲准吗？** 按官方价格页规则每天自动同步（北京时间），徽章上直接显示剩余时间，悬停可看下次切换时刻。

## License

MIT — see [LICENSE](LICENSE).
