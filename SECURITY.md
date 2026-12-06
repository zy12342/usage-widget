# Security Notes — usage-widget

This document describes what the plugin can and cannot access, and how to report security issues.

## Scope

`@mark.zy/usage-widget` has a display-only Web client and a small host half. The client reads data DSH already exposes and renders the sidebar badge/popover; the host fetches only public price/holiday pages for the pricing-period badge, and stores the local balance ledger (see Storage). It spawns no processes and modifies no DSH behavior.

## Data access

| Data | How it is read |
| --- | --- |
| Session usage (tokens, context pressure, timing) | Not read — the Harness-owned composer UI shows those |
| Account balance / bonus credit | DSH's built-in `remote.account` client service |
| Platform usage URL | DSH account state (`links.usageUrl`) |
| Balance samples for the local ledger | Same `remote.account.getBalance()` result; posted to the bundle-local host route and stored as a local JSONL |

The plugin does **not** read API keys, tokens, passwords, cookies, local storage or user files.

## Network

- The **client** makes no external network requests (no `fetch`, `XMLHttpRequest`, WebSocket, image beacons or telemetry); it calls only the bundle-local `/usage-widget/api/pricing`, `/usage-widget/api/balance-sample` and `/usage-widget/api/balance-history` routes.
- The **host** fetches `https://api-docs.deepseek.com/.../pricing/` and `https://timor.tech/api/holiday/year/<year>` (public pages, no credentials, no account data). Responses are parsed in memory only.
- Balance data is fetched by DSH's own client services, not by this plugin.
- The only outbound navigation is the "Platform usage" link. It is rendered only when it is a plain `http:`/`https:` URL, and it opens with `rel="noopener noreferrer"`.

## Web routes

- `/usage-widget/api/*` is served by DSH's local web server. The handler rejects cross-site browser requests with `Sec-Fetch-Site` / `Origin` checks (HTTP 403), so a page open in the browser cannot append fake balance samples or start/end the local session tracker.

## Storage

- **No** `localStorage`, `sessionStorage`, cookies, IndexedDB or browser files.
- The host appends balance samples to a local JSONL file: `$DSH_HOME/usage-widget/balance-history.jsonl` (default `~/.dsh/usage-widget/balance-history.jsonl`). Each line holds a timestamp plus per-currency total/bonus amounts — no account identifiers, no tokens, no request content. It never leaves the machine and is bounded to the last 400 days / 20,000 samples.
- The manual session markers (start/end timestamps) live next to it in `$DSH_HOME/usage-widget/session.json`; no balance data beyond what is already in the JSONL.
- Deleting those files resets the local ledger; they are recreated on the next sample.

## Failure isolation

- Initialization, locale registration, balance refresh and every slot registration are wrapped in error handling.
- The plugin does not set `immediately: true` and treats the account service as optional, so a missing/updated DSH service degrades to "no balance" instead of breaking the Web UI boot.

## Reporting

If you find a security issue, please open a private report via GitHub Security Advisories on the repository. Please do not open a public issue for a vulnerability before it is fixed.

## Supported versions

Security fixes target the latest published version of the plugin and DeepSeek Harness versions the package declares in `engines`.
