# DeepSeek 平台账单导出一日脚本

一次性导出「**充值/赠金订单 + 消费明细**」的命令行工具，按时间段汇总成 CSV/JSON 留档或对账。

- 无第三方依赖，单文件，Node 20+。
- 只读：不写浏览器、不写平台、不上传任何东西；token 仅在进程内存里用。
- 数据来源是 **DeepSeek 平台的登录态私有接口**（不是官方 API key 接口），平台改版或 token 过期就会失效。

## 为什么不能用 API key

DeepSeek 官方 API 只有 `GET https://api.deepseek.com/user/balance`（余额），**没有任何消费/账单接口**；平台网页的用量页/账单页背后是一组 `/api/v0/*` 私有接口，需要平台**登录态 token**（API key 会被拒，返回 `40003`）。

## 数据来源（实测）

| 数据 | 接口 | 说明 |
| --- | --- | --- |
| 充值订单 / 赠金订单 | `GET /auth-api/v0/users/get_all_invoice` | `invoices.payment_orders[]`、`invoices.bonus_orders[]`；按 `paid_at` 过滤时间段 |
| 消费明细 | `GET /api/v0/usage/export?start=&end=&tz=` | 返回 ZIP（`cost-*.csv` 每日每模型费用 + `amount-*.csv` 分 Key 用量）；**单次上限 31 天**，脚本自动按 30 天切片 |
| 账户摘要 | `GET /api/v0/users/get_user_summary` | 用于校验登录态，摘要写入 `汇总.json` |

请求头按平台网页的格式带 `Authorization: Bearer <userToken>` + `x-client-platform: web` 等。这些是私有接口，非官方公开 API。

## 拿 token（重点）

平台**不一定**把登录态放 Local Storage。实测这台机器：Edge 的 Local Storage 里只有 `chat.deepseek.com` 的 `userToken`，`platform.deepseek.com` 的登录态在 **cookie** 里 —— 所以自动读 Local Storage 拿不到平台 token。

优先顺序（脚本自动按这个顺序找）：

1. `--token <值>`
2. 环境变量 `DEEPSEEK_PLATFORM_TOKEN`
3. `--token-file <文件>`
4. `--token-clipboard`：先复制 token，再跑脚本
5. 自动扫描 Chrome/Edge/Brave/Chromium 的 Local Storage（只认 `platform.deepseek.com`；也可 `--any-origin` 放宽）

**拿平台 token 的两种办法**（约 30 秒）：

- **Cookie**：登录 <https://platform.deepseek.com/> → F12 → Application → Cookies → `https://platform.deepseek.com` → 复制 `userToken` 的值 → 跑
  `node deepseek-ledger.mjs --token-clipboard --from 2026-10-01 --to 2026-11-29`
- **请求头**：F12 → Network → 随便点一个 `/api/v0/` 请求 → Request Headers → 复制 `Authorization: Bearer ` 后面那串 → `--token <值>`。

token 有效期通常是几天到几周；平台报 `40003` 就是过期了，重新登录复制一次即可。

## 用法

```powershell
# 先看看本机能不能自动读到
node .\deepseek-ledger.mjs --scan

# 校验登录态 + 看账户摘要
node .\deepseek-ledger.mjs --check

# 导出一段区间（默认最近 30 天）
node .\deepseek-ledger.mjs --from 2026-10-01 --to 2026-11-29

# 指定输出目录
node .\deepseek-ledger.mjs --from 2026-01-01 --to 2026-11-29 --out .\out\2026

# 离线自测（不联网）
node .\deepseek-ledger.mjs --selftest
```

> 脚本要在**能访问 `platform.deepseek.com` 的终端**里跑（DSH 的 shell 沙箱是断网的）。

## 输出

默认 `./out/<from>_<to>/`：

| 文件 | 内容 |
| --- | --- |
| `充值订单.csv` | 订单号 / 支付时间 / 金额 / 币种 / 状态 / 渠道 |
| `赠金订单.csv` | 时间 / 金额 / 币种 / 说明 / 原始 JSON |
| `消费明细.csv` | 日期 / 模型 / 钱包类型（Paid 充值余额 / Granted 赠金）/ 币种 / 费用 |
| `用量明细.csv` | 日期 / 模型 / API Key / 用量类别（缓存命中/未命中/输出/请求数/工具调用）/ 折合金额 / 数量 |
| `按日汇总.csv` | 日期 / 币种 / 充值 / 赠金 / Paid 消费 / Granted 消费 |
| `按模型汇总.csv` | 模型 / 钱包类型 / 币种 / 费用 |
| `汇总.json` | 区间、各类合计、按币种拆分、账户摘要原文 |

## 对账口径

- **充值**：`payment_orders` 里 `paid_at` 落在区间内的订单金额之和。退款/失败订单也在列表里（看「状态」「渠道」列自行筛）。
- **消费**：平台用量导出（`cost-*.csv`）按天求和，分 `Paid`（充值余额扣费）和 `Granted`（赠金扣费）。
- 「充值合计 − Paid 消费合计」不一定等于当前余额：退款、赠金过期、跨区间消费都会造成差异；要做全量对账就把 `--from` 拉到账号开通那天（脚本按 30 天切片，窗口多了会慢）。
- 平台用量导出包含 **`function_call`（联网搜索按次计费）**，它不在 token 用量里；脚本已单独保留在「用量明细」的「用量类别」中。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| `40002 Missing Token` | token 没带或为空 |
| `40003 Authorization Failed` | token 过期/无效，重新登录平台复制 |
| `网络请求失败` | 终端网络不通；DSH 沙箱里跑不了，换本机 PowerShell/CMD |
| 扫不到 token | 平台登录态在 cookie 里，用 `--token-clipboard` 或 `--token` |
| 导出区间被拒（INVALID_PARAM） | 单窗口超 31 天；脚本已按 30 天切，若仍报错请缩小 `--from/--to` |

## 安全

- token 相当于平台登录态，**不要发给别人、不要提交进仓库**；本工具不会把 token 写盘。
- 输出 CSV 可能含订单号、金额、API Key 名称等账号信息，注意存放位置。
- 私有接口不是官方支持的能力，平台改版可能随时失效；仅建议个人对账使用。
