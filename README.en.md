<div align="center">
  <img src="screenshots/demo.png" alt="dsh-ui-usage-billing — See every cent of your model spend" width="100%">

  <p><strong>Real usage · Historical ledger · Peak/off-peak pricing · Subscription quotas</strong></p>

  <p>
    <a href="https://github.com/kenz1117/dsh-ui-usage-billing/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/kenz1117/dsh-ui-usage-billing/actions/workflows/ci.yml/badge.svg"></a>
    <a href="https://www.npmjs.com/package/@kenz1117/dsh-ui-usage-billing"><img alt="npm version" src="https://img.shields.io/npm/v/@kenz1117/dsh-ui-usage-billing?logo=npm"></a>
    <a href="https://www.npmjs.com/package/@kenz1117/dsh-ui-usage-billing"><img alt="npm downloads" src="https://img.shields.io/npm/dm/@kenz1117/dsh-ui-usage-billing?logo=npm"></a>
    <a href="https://github.com/kenz1117/dsh-ui-usage-billing/blob/main/COMPATIBILITY.md"><img alt="DSH compat" src="https://img.shields.io/badge/DSH-0.1.2_%7E_0.2.2--rc.5-blue"></a>
    <a href="https://github.com/kenz1117/dsh-ui-usage-billing/blob/main/LICENSE"><img alt="License MIT" src="https://img.shields.io/github/license/kenz1117/dsh-ui-usage-billing"></a>
  </p>

  [English](README.en.md) · [中文](README.md) · [Quick start](#-quick-start) · [Compatibility](COMPATIBILITY.md)
</div>

---

### Demo GIF

The eight dashboard tabs in turn (Overview / Queue / Billing / Usage / Trends / Agents / Rates / Settings):

![Demo](screenshots/demo.gif)

## ✨ Why this plugin

Most billing plugins stop at "token count × unit price". dsh-ui-usage-billing turns billing into a **reconcilable ledger pipeline** — real usage, live prices, and peak/off-peak awareness that follows the model.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Real usage you can reconcile</h3>
      <p>Usage is aggregated live from persisted session logs — never fabricated (an empty snapshot shows until real data arrives); daily official-balance deltas are cross-checked against the local ledger, and deviations beyond the threshold prompt a review — a bill that survives scrutiny.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Live prices, history never rewritten</h3>
      <p>A live models.dev catalog + a built-in catalog of 247 models across 25 vendors + user-defined prices in the settings panel (bindable per relay origin) mean new models never wait for a release; DeepSeek time-of-day prices are <strong>segmented by official change boundaries</strong> (base price before 08-17, weekend peak hours 08-17~08-23, weekend all-day off-peak from 08-23) and later price changes never rewrite old bills.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Peak/off-peak aware, alerts follow the model</h3>
      <p>The billing channel is detected from the current session's model: DeepSeek metered uses time-of-day prices (weekday 9-12 / 14-18 peak ×2, weekend all-day off-peak), Zhipu Coding Plan uses credit windows (weekday 14-18 peak at full rate, off-peak at <strong>50% of base credits</strong>) — the channel layer is extensible for more providers; a popover / system notification fires automatically before each switch, and only sessions whose current model actually involves peak/off-peak get alerted or show the tier section — no watching the clock.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Subscriptions, balances and quotas on one screen</h3>
      <p>7 official provider balances (DeepSeek / Kimi / Zhipu GLM / Tencent Cloud TokenHub / …), Coding Plan quotas, relay-station rolling quota windows, self-declared endpoints, plus balance-delta reconciliation — what the plan deducted and what the balance deducted, verifiable side by side.</p>
    </td>
  </tr>
</table>

### More capability, one place

| Cost attribution | Automation & entry points |
| --- | --- |
| Drill down through cache hits, official / third-party spend, workspaces, Sessions and relays; agent chains, TTFT, generation speed and cost spikes stay traceable. | Queue composer drafts or JSON batches for off-peak hours; jump from a Session row to the host, or open the dashboard with `/usage`. |
| **Pricing & models** | **Experience & privacy** |
| Uncatalogued models are explicit, with aliases and custom prices to fill the gaps; the optional read-only `usage_stats` tool is off by default. | Independent Chinese / English and ¥ / $ / € controls; no chart library or external CDN, and no system-prompt injection by default. |

## 📊 Dashboard

### Sidebar and live feedback

- **Trigger card**: today / week / month headline, 7-day trend and daily gauge; choose a full card, compact icon or hidden entry, with a quick look on hover. The hover card ranks pay-as-you-go and subscription models over the selected period, which defaults to today (previously fixed to the current month). Metered models rank by dashboard cost, including custom prices. Subscription models rank by call count. Multiple channels or usage of unknown origin leave the wallet balance unconfirmed. If only one subscription channel can be identified, the card shows its quota and flags any remaining usage of unknown origin.
- **Cost bar and alerts**: live turn / Session cost, model-aware peak and quota warnings, plus optional system notifications for tier switches and Session completion.
- **Shortcut**: bind "Open usage billing dashboard" in the host's Settings → Shortcuts — `⌘⇧D` by default (`Ctrl+Shift+D` on Windows / Linux), rebindable or clearable — so the dashboard stays one keystroke away even with the sidebar entry hidden.

![Sidebar trigger card: today's spend, delta badge and mini-trend](screenshots/sidebar.png)

### Eight sections, one consistent ledger

Overview / Queue / Billing / Usage / Trends / Agents / Rates / Settings. The hero and KPIs cover today, 7 days, week, month, all time and custom dates; trends, heatmaps, budgets, rates and searchable settings all read the same real ledger. The 7-day cost preview in the overview does not follow the selected range and opens the 7-day cost trend; day-based ranges are cut in the aggregation host’s time zone (shown in the panel title), so the figures still line up when the host is reached remotely from a browser in another time zone.

![Overview: range-based hero, year/today/month projection, KPIs and usage heatmap](screenshots/overview.png)

<details>
<summary><strong>Queue, agent and settings details</strong></summary>

- **Queue**: price-band countdown and queued / running / needs-review / completed tasks; up to 50 JSON items per batch, validated atomically. Locks and leases prevent duplicate submission across instances sharing one `DSH_HOME`. With “Continue tasks in the source Session” enabled, a task queued from a Session continues inside that Session at the next off-peak window (keeping its context and workspace grouping); the card shows “Will continue in Session X” **before** the run and links to it. A deleted, busy or archived source falls back to a new Session with the reason on the card. New Sessions land in their workspace instead of being orphaned in the sidebar.
- **Agents**: a parent conversation → sub-agent tree with own cost and chain total including every descendant.
- **Settings**: full-text search, global and per-model budgets, peak alerts, custom prices, native host settings and plugin information; a hidden sidebar entry can be restored from host Settings.

</details>

### Independent peak schedules

In Settings, choose a configured source and DeepSeek time-priced model. Set peak windows, a fixed UTC offset, weekend treatment or off-peak dates. The start of a window is inclusive and its end is exclusive. Empty windows mean all-day off-peak. Both relays and official sources inherit the 09:00–12:00 and 14:00–18:00 weekday windows in UTC+8 with weekends off-peak. Only official sources inherit the built-in holiday calendar. DeepSeek Account and its aliases keep native pricing even on an origin shared with an API key. The task queue uses the official calendar.

Changes and clears apply from the effective time shown in the editor. Replay looks up the revision active at each call. A batch save reports each rule separately and keeps rejected drafts for retry. New revisions identify the local API as their source. The caller's identity is unknown. Only consecutive identical settings for a key can be compacted. Reversions and clears keep their historical intervals.

When a session log is gone, billed amounts are preserved. For newly catalogued models, the ledger weights each source's own tokens at two Beijing-time probes (10:00 and 20:00 within the ledger's local day), looking up each probe's schedule revision independently. New records distinguish API-key, protected-account and exempt usage. Older records use an override only where historical routing data rules out shared account traffic. A missing source breakdown uses the native estimate. Known subscriptions, unknown channels and inseparable subscription mixtures incur no backfill charge. The daily blend remains an estimate.

Settings are stored in `DSH_HOME/.dsh-usage-peak-schedule.json`, configurable via `peakSchedulePath`. Untimed legacy rules do not affect billing. Invalid revisions or rules are skipped individually. On replacement, the original legacy or damaged file is preserved alongside the settings as `.recovery-<SHA-256>`. The `.bak` file holds the previous saved contents and can be restored while the plugin is stopped.

## 💰 Billing engine

- **Channel attribution**: official, direct, relay and unknown routes stay separate; route and model aliases repair historical attribution.
- **Time-based pricing**: live models.dev data, 247 built-in models across 25 vendors, segmented peak pricing and live FX; later changes never rewrite history.
- **Real-cost overrides**: set relay-specific prices for the same model and fill gaps for uncatalogued models. For each day and model, an existing site grid (even an empty one) leaves unattributed usage and mixed paid/subscription buckets at the host cost. A missing grid uses the model default or, if absent, the sole source price. The dashboard labels these source estimates because the source is unknown. The picker includes configured, used and catalog models. Save applies complete, unique rows and keeps the last saved price for rows with invalid drafts. Enter `0` explicitly for a free rate.
- **Budget controls**: global and per-model budgets, 50 / 80 / 100% alerts, balance warnings and last-40-turn spike attribution.

![Rates: model rate table (peak/off-peak split and live rate)](screenshots/pricing.png)

## 🔌 Subscriptions & balance

- **Subscription quotas**: detect Kimi, Z.ai, OpenCode Go, MiniMax, Claude, CommandCode, Volcengine Ark Agent Plan and more, with remaining quota and reset times; subscription-channel model cost is 0.
- **Subscription API benchmark (default off)**: enable **Show benchmark** in Settings to preview what subscription usage would cost at pay-as-you-go rates without altering real spend, the Bills "Actual" column, day-over-day deltas, heatmap intensity, or per-turn anomaly detection. Equivalents appear strictly in parallel alongside real figures (parenthesized and FX-converted on the sidebar card, on Overview secondary lines and Heatmap hovers, and as separate companion bars on Trend and Per-Turn charts). When enabled, the client requests `/api/billing/usage-stats?plan=1`; when disabled, the server strips `planTierTokens` / `planSite` on output. Four benchmarks are selectable: Official API (default, using DeepSeek peak/off-peak windows), OpenCode Go, OpenCode Console (PAYG), and Alibaba Bailian. Bailian uses built-in official CNY catalog rates for listed Qwen models; other hosted models plus OpenCode Go / OpenCode Console load strictly from server-fetched live `models.dev` USD rates converted via live FX (never hardcoded in the client bundle; showing “Rates unavailable” when offline; flat daily rates without Chinese holiday windows; entries without declared `cache_read` estimate cache hits at 10% of input and are labeled in Settings). Three peak/off-peak precision levels (`exact`, `session-ratio`, `approx`) are propagated and labeled; per-turn estimates classify a whole turn by `startedAt` with `cacheWrite: 0` and skip mixed cash+subscription turns (priced at cell level only).
- **Official balances** cover DeepSeek, Kimi, StepFun, SiliconFlow, xAI, Zhipu GLM and Tencent Cloud TokenHub. The dashboard estimates days remaining from the last seven days of spending for single-currency balances.
- **DeepSeek wallets** appear on separate rows. The Platform wallet uses the API key. The sign-in wallet requires the optional `deepseekAccount` host service and the UI’s host version, language and time zone. If the service or metadata is missing (for example, the host omits its optional `release` field), the sign-in row explains why. The sign-in integration has been tested with a simulated service; host `0.2.3-alpha.3` now provides that service — a signed-out account shows the reason on that row instead of 0. Reading the balance of a really signed-in account is still pending on-device verification.
- **DeepSeek reconciliation** compares the CNY Platform wallet’s balance change with spending attributable to that wallet since the same baseline. When both wallets are active, the plugin can still reconcile traffic to the official API site if the API-key route owns that site exclusively and there are no ambiguous direct calls. A source change, an unavailable wallet or ambiguous spending resets the baseline. The host’s built-in DeepSeek channel (`deepseek-official`) is reconciled against the Platform API-key wallet, and distinct API-key wallets keep separate baselines.
- **Relays and reconciliation**: merge keys by site, read New API / Sub2API rolling quotas, and cross-check custom endpoints or official balance deltas against the ledger.

![Billing: provider billing & subscriptions (balance, plan quota, model usage) and session detail](screenshots/billing.png)

> Detection, endpoints, credentials and troubleshooting for every channel live in the [adapter matrix](docs/adapters.md).

## 📈 Usage visualizations

- **Drill down**: inspect Sessions, projects, workspaces and sites; month / half-year / year heatmaps show cost or token intensity.
- **Analyze**: daily tokens by structure or model, tool-call ranking, TTFT / P50 / P90, generation speed and cost composition.
- **Trend**: 7 / 30-day cost and calls, the last 40 turns, peak/off-peak share and off-peak savings.
- **Export**: daily / Session / site CSV, daily-token CSV and full JSON; no chart library or external CDN.

![Trends: daily cost trend, per-turn costs and peak/off-peak share](screenshots/trends.png)

## 🛡️ Robustness & privacy

- **Real aggregation**: incremental Session-log reads, per-session corruption tolerance, snapshots and a durable ledger; uncatalogued and estimated prices stay explicit.
- **A failed read is never shown as 0**: usage, balances, subscription quotas and relay quotas are read separately; when one source fails to refresh, the last good reading stays with its timestamp and a retry button, the card shows “—” until the first reading arrives, and a malformed response is treated as a failed read instead of rendering as zeros or breaking the panel.
- **Read-only by default**: no system-prompt injection, Session creation or Prompt submission; only explicit enqueueing writes a new Session, still under host permissions.
- **Loopback security**: peer-socket and Host checks on HTTP, plus Origin, Content-Type and body limits on writes; CSV formula-injection protection.
- **Complete experience**: independent language and three-currency preferences, keyboard focus, and provider health expressed through shape, color and text.

## 🚀 Quick start

The `main` branch supports DSH `0.1.2-alpha.1` through `0.4.1-alpha.1`. Stable and preview releases share the same compatibility matrix: stable releases use npm `latest`, while previews use `alpha`. npm `latest` currently points to stable `1.8.19` (everything in `1.8.18`, plus the verified `1.8.18-alpha.2`, `1.8.18-alpha.3` and `1.8.18-alpha.4` previews — issue #172 session-list cleanup, issue #174 newer stale snapshots accepted under slow aggregation, issue #175 host `0.4.0-rc.2` / `0.4.1-alpha.1` compatibility declarations; 54 per-version declarations); `alpha` still points at `1.8.18-alpha.4` (its content is covered by `1.8.19`; the next preview starts at `1.8.19-alpha.1`).

`dsh plugin add` requires an explicit `--profile`. Pinning an exact version is recommended so a package manager's release cooldown cannot resolve a different version. Install the current stable release with:

```sh
dsh plugin --profile web add npm:@kenz1117/dsh-ui-usage-billing@1.8.19
```

Default installations can also use `@latest`. Check the host with `dsh --version` or `npm ls -g @deepseek-ai/dsh`.

Alternatively, add it to the host `cordis.patch.yml` by hand:

```yaml
- insert:
    - id: ui-usage-billing
      name: '@kenz1117/dsh-ui-usage-billing'
```

After the host starts, the billing entry appears above the sidebar Settings. No extra configuration is needed; when `sessionPersistence` is available it aggregates real usage automatically.

### 🛒 Install from the DSH Community Market

This plugin also publishes a catalog entry using the Market's **Path A standard source**. Paste the manifest URL below into *Settings → Plugins → Plugin Store → Source management → Add source*, then browse and install with one click:

```
https://kenz1117.github.io/dsh-ui-usage-billing/catalog-source.json
```

Market-hosted installs resolve an exact registry release from npm (the Host resolves the install target from npm `latest`; the version listed in the catalog is display-only). The catalog files live in `catalog/` in this repository and are validated in CI before being published by GitHub Pages.

## 📚 Advanced reference

<details>
<summary><strong>Architecture, billing details, model catalog, HTTP API, configuration, development, releases, permissions and limitations</strong></summary>

## ⚙️ How it works

The plugin has a server side and a browser side:

```
Browser                                   Server (Node)
  │                                        │
  ├─ GET /api/billing/usage-stats ────────▶ ├─ sessionPersistence walks persisted session logs
  │                                        ├─ attributes a call to its preceding request/header model
  │                                        ├─ buckets tokens by cache hit / miss
  │                                        └─ estimates cost (CNY) from the live rate table
  ├─ GET /api/billing/pricing ────────────▶ ├─ models.dev model prices + Tencent Finance FX (tiered fallback)
  ├─ GET /api/billing/balance ────────────▶ ├─ DeepSeek official balance API (credentials seam)
  ├─ llm.models health probe ─────────────▶ └─ returns aggregated stats JSON
  └─ renders the dashboard
```

- **Server** (`src/index.ts`): injects `webServer`, `sessionPersistence` and `credentials`, and registers loopback endpoints for usage, pricing, balances, subscriptions, relays, notification claims, the tool switch and `GET/POST /api/billing/task-queue`. The aggregator incrementally folds Session logs into a durable usage ledger. The queue probes optional `sessionController` / `workspaceRegistry` capabilities through `ctx.get()` rather than startup injection, so missing capabilities never block the host or dashboard.
- **Browser** (`src/client/`): requests the endpoints above to render the dashboard and probes each provider connection via `llm.models`. Until real data arrives it shows an all-zero empty snapshot, never fabricated samples.

## 💡 Billing details

The rate table (`src/client/pricing.ts`) stores each model in its **native currency**: domestic providers enter CNY directly, overseas providers enter USD. Cost is computed and displayed in CNY uniformly — USD models convert via the **live rate**, domestic models never pass through a rate. At startup the server fetches the live rate and model prices (`src/pricing-fetch.ts`): USD→CNY prefers the Tencent Finance quote (keyless, reachable in China), falling back to open.er-api, then the keyless AllRatesToday endpoint (ECB reference rates, [Exchange rates by AllRatesToday](https://allratestoday.com)), then the built-in default; it then refreshes every 6 hours, and the rate-table modal shows a "today's rate" marker plus live / built-in badge. The **display currency follows the user**: switching ¥ / $ converts each per-1M-token unit price via `convertUnitPrice` at the live rate (falling back to the native currency when the rate is unavailable).

```
cost (CNY) = (missInput × p_input + cacheHit × p_cacheHit + output × p_output) / 10⁶
           —— prices in native currency; USD models convert at the live USD → CNY rate
```

`input` in the stats is total input (cacheHit + cacheMiss); estimation splits it into hit / miss to avoid double counting. Models with two-band billing are mixed by `DEFAULT_PEAK_SHARE` (default 0.5); weekends (Beijing Sat/Sun) are charged at the off-peak rate all day.

**Month-to-date forecast**: month-to-date spend + last-7-calendar-day pace × the days still left in the month. Only the days that have not happened yet are extrapolated, so a quiet recent week never inflates the number — earlier versions averaged over the month's *recorded* days and multiplied by the whole month length, which inflated sparsely used months several times over.

**Pricing candidates and history.** The custom-price picker shows configuration status separately from call history. Turn off *Include price catalog models* to hide catalog-only entries. A registered channel with an empty model list leaves that model's configuration status pending. The Usage tab retains historical calls, tokens and recorded costs. A malformed endpoint has its own diagnostic. DeepSeek search counts are request estimates. On older records that combine search and token fees without evidence for the split, a token-price override preserves the stored amount for that cell.

**Relay groups and recharge cost (Settings).** For each origin, model and effective day, enter the group multiplier, base site-USD token rates before that multiplier, and CNY paid per site dollar. For example, ¥60 for a $100 credit gives `0.6`. Rules are stored in the current browser. The card shows its own covered subtotal and counts calls lacking sufficient information. Exclude a switch day when the day's usage cannot be split between groups.

### Supported models (2026-11 lineup, OpenAI-compatible series, 247 models)

The full catalog lives in the Rates tab and in `BUILTIN_MODEL_CATALOG` of `src/builtin-catalog.ts` (246 active + 1 retired model kept for historical repricing); representative models per vendor below.

| Provider  | Representatives                                        |
| -------- | -------------------------------------------- |
| DeepSeek | V4.1 Flash, V4 Pro (3 models; priced per official change boundary: base tier → peak/off-peak v1 → weekend off-peak) |
| Zhipu AI  | GLM-5.3, GLM-5.2 (17 models)                     |
| Aliyun    | Qwen3.8 Max, Qwen3-Coder 480B (27 models)        |
| Doubao    | Doubao Seed-2.1 Pro, Doubao Seed-2.0 Pro (13 models) |
| Moonshot  | Kimi K3.1 Pro, Kimi K3.1 Pro Highspeed, Kimi K3, Kimi K2.7 Code (18 models) |
| Xiaomi    | MiMo V2.6 Pro (6 models)                         |
| MiniMax   | MiniMax-M3, MiniMax-M2.7 (8 models)              |
| Unisound  | U2 Flash, Unisound U2 (3 models)                 |
| Baidu     | ERNIE-5.1, ERNIE-4.5 300B (2 models)             |
| Tencent   | Hunyuan Hy4 (limited 50% promo), Hunyuan Hy4 Preview, Hunyuan Hy3 (9 models) |
| Anthropic | Claude Opus 5, Claude Sonnet 5 (14 models)    |
| Mistral AI | Mistral Large 3, Mistral Small 4 (30 models)     |
| Cohere    | Command A, Command R (7 models)                 |
| OpenAI    | GPT-6 Astra, GPT-5.6 Sol / Terra / Luna (39 models) |
| Google    | Gemini 3.1 Pro, Gemini 3.6 Flash (25 models)      |
| xAI       | Grok 4.7, Grok 4.20 (8 models)                     |
| Meta      | Llama 4 Maverick, Muse Spark 1.3 (8 models)                     |
| Meituan   | LongCat 2.0 (estimated)                             |
| ModelBest | MiniCPM-V 4.5 (estimated)                           |
| Xiaohongshu | Dots3-Note Preview (estimated)                      |
| 01.AI     | Yi-Lightning                                  |
| StepFun   | Step 3.7 Flash, Step 5 Preview (3 models)                                |
| iFlytek   | Spark 4.0 Ultra (plan-based)¹                       |
| SenseTime | SenseNova 6.5 (beta)¹                         |
| Baichuan  | Baichuan M3-Plus                              |
| Other     | Unified fallback pricing for uncatalogued models (cost 0)                      |

> ¹ iFlytek and SenseTime have not published per-token prices — the table shows estimates; cost is 0 when these models go through a subscription channel (coding / token plan / opencode), and recalibrates automatically when official pricing is published. Subscription channels align with pi-ai built-in providers (kimi-coding, zai-coding-cn, opencode, opencode-go, dsh-opencode-go, qwen/xiaomi token-plan regional variants), overridable via `subscriptionProviders`.

To add a model: append an entry to `BUILTIN_MODEL_CATALOG` in `src/builtin-catalog.ts` (key aliases live in `BUILTIN_MODEL_KEY_ALIASES` in the same file; the catalog is built only into the node half and served to the client from the host via `/api/billing/pricing`).

## 🔌 HTTP API

`GET /api/billing/peak-schedule` returns available source/model pairs, current rules, the latest revision's effective time and notices. `POST /api/billing/peak-schedule` accepts `{ "version": 3, "changes": { … } }`. Each key is a JSON-stringified source/model pair. Its value is a rule or `null` to clear it. The response includes `results` with `accepted`, `invalidRule` or `unavailableModel` per key. A malformed envelope returns 400 and a clock conflict returns 409. Both methods require a local request.

The public HTTP endpoints and field definitions are documented in source, including usage, pricing, balances, subscriptions, relay quotas, `GET/POST /api/billing/task-queue` and `GET /api/billing/task-queue-summary` (see `src/index.ts`, `src/aggregate.ts`, `src/relay.ts`, `src/routes/task-queue.ts`). The queue returns host capability, workspaces, official models and durable tasks; mutations are `enqueue` / `enqueueMany`, remove-not-started and clear-finished. The summary returns only the price-band state and queued count, never Prompts. All endpoints accept loopback requests only; queue writes additionally require a loopback Origin, JSON Content-Type and a body no larger than 10 MiB.

`GET /api/billing/session-usage?session=<session id>` returns, for one session, its own usage (`own`) plus the total of all descendant subagent sessions (`family`, absent when there are none). The buckets (`total` / `byModel` / `byDay` / `byDayModels` / `byDayModelsSite`) share the `usage-stats` shape so the live cost bar beside the input box can re-cost them with **custom prices**. Aggregation runs in the host process at catalog prices, while custom prices live only in the browser — `bySession` / `byTurn` in `usage-stats` carry catalog costs only, and `bySession` is capped at the top 100 rows by cost (sessions whose catalog cost is 0 sort last and drop out easily), so session-level re-costing fetches by id (issue #157). Status codes: 200 with a slice; 400 for a missing or malformed `session`; 404 when the session has no counted calls; 503 when the aggregator throws. Read-only, loopback only.

`GET/POST /api/billing/session-cleanup` reads or changes the session cleanup state (issue #172): `GET` returns `{ count, excludeFromTotals }`; `POST` accepts `{ action: 'hide', ids }` (remove session rows; the client submits a whole family together), `{ action: 'clearAll' }` (hide every known session), `{ action: 'restore' }` (restore cleaned sessions), and `{ action: 'setExcludeFromTotals', excludeFromTotals }` (toggle whether cleaned sessions are deducted from totals; **off by default**). While off, cleanup only hides rows under Bills → Sessions and totals / Trends / model usage stay unchanged (matching official billing); while on, cleaned sessions' cost and tokens are deducted from those totals (may differ from official billing). Writes accept loopback JSON requests only. The list persists in its own file (`hiddenSessionsPath`).

## ⚙️ Configuration

| Field                    | Default                                  | Description                                                                                                           |
| ----------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `statsPath`             | unset                                   | Absolute path to a fallback `.dsh-usage-stats.json` (used when `sessionPersistence` is unavailable)                    |
| `ledgerPath`            | `<harness home>/.dsh-usage-ledger.json` | Independent durable ledger path; stores folded metrics only (no message bodies or session titles), so deletion does not erase recorded usage. The default root follows the host harness home (`DSH_HOME` env first, falling back to `~/.dsh`), so isolated environments never share ledger data (issue #52) |
| `hiddenSessionsPath`    | `<harness home>/.dsh-usage-hidden-sessions.json` | Persistence path for the session cleanup list and the "deduct cleaned sessions from totals" switch (issue #172); kept separate from the usage ledger so cleanup can be restored (restore clears the list only, not the switch) |
| `taskQueuePath`         | `<harness home>/.dsh-usage-task-queue.json` | Absolute off-peak queue path; stores explicitly submitted Prompts, workspaces, models and execution state. Writes are atomic with mode 0600 and a `.bak` backup; separate `DSH_HOME` environments never share a queue |
| `balanceApiKeyEnv`      | `DEEPSEEK_API_KEY`                      | Credential ref for the DeepSeek balance query; only used as a fallback when llm-pi-ai has no `apiKeyEnv` for deepseek |
| `subscriptionProviders` | built-in channel list (incl. `tencent-token-plan`) | Subscription (coding / token plan) provider id list — tokens counted, cost 0; aligned with the subscription-card recognition. Note it **replaces** the built-in list rather than appending to it — when customizing, list the built-in entries too, otherwise removed subscription channels fall back to pay-as-you-go |
| `routeAliases`          | not set                                | Historical route aliases (old provider route name -> current route): renamed/deleted routes relocate into their channel instead of the "unknown" bucket. Example: `{ "deepseek-official": "tencent" }` |
| `modelKeyAliases`       | not set                                | User model aliases (log model id -> billing catalog key, value must be an existing `MODEL_CATALOG` key): bind uncatalogued ids without waiting for a release. Example: `{ "hy4-preview": "hunyuan" }` |
| `monthlyBudget`         | unset                                   | Default monthly budget (CNY); sent with usage-stats as the budget bar's initial amount (user UI settings take precedence and persist locally) |
| `lowBalanceThreshold`   | `50`                                    | Low-balance alert threshold (CNY); sent with usage-stats, alerts once a day when any provider's CNY balance is below it; that **system notification** can be switched off under dashboard *Settings → Alerts → Low-balance alert* (issue #155 — only the notification is turned off, balances and days left still show under Bills) |
| `trustedHosts`          | unset                                   | Extra host names allowed through the Host-header check when DSH runs behind a reverse proxy (e.g. `['llm.example.com']`); **empty by default = behaviour identical to previous releases**. Consulted only after the peer-socket loopback check has passed, so it widens only the second, defence-in-depth layer; exact host match, case- and port-insensitive, with no suffix or wildcard semantics |
| `subscriptionPlans`     | auto-detect                             | Subscription quota adapter whitelist (`{ provider, baseUrl?, region? }`); when unset, auto-detects all subscription providers from `llm-pi-ai` (queries those with a quota API, marks the rest) |
| `declaredEndpoints`     | unset                                   | Declared endpoints (`{ displayName, origin, path, fields?, windows?, raw? }`): self-declare balance/quota interfaces for providers absent from the built-in table, writing only dot-paths ("where the number is") with no expressions; the request URL is built from the matched same-origin provider's `origin` and safety bounds (single-slash absolute path, GET only, reject cross-origin redirects, response-size/timeout caps, credentials only from the matched provider's own `apiKeyEnv`) are enforced by `src/declarative.ts` |
| `reconcilePath`         | `<harness home>/.dsh-usage-reconcile.json` | Balance-delta reconcile baseline path (default root also follows `DSH_HOME` / `~/.dsh`); cross-checks the official (DeepSeek-direct only) balance change against the local ledger's official-channel cost for the day, and flags a drift above the threshold (0.3 CNY and >15%); top-ups / grants / currency changes reset the baseline instead of alerting |
| `searchCallEstimateCny` | `0.02`                                  | Per-call cost estimate for web-search requests (`web/deepseek-search-llm-request`, which log no usage events) in CNY; set to 0 to disable the estimate (calls still counted, not billed) |
| `relayQuotaExclusions`  | not set                                 | Exclusions from relay-quota probing (issue #152): each entry is a **route name** (e.g. `nas`) or an **origin** (e.g. `http://192.168.1.10:8080`); matched routes are **never probed** and get no row in the relay-quota panel. Meant for self-hosted gateways that implement only the OpenAI-compatible API and have no balance/quota endpoint, where probing just yields 404s that pollute gateway logs and error-rate alerts. Addresses are normalized the same way as the route's `baseURL`, so pasting what the panel shows (`http://192.168.1.10:8080/v1`) verbatim also matches; **exact match** (case- and path-insensitive), no wildcards or suffixes, and a different port or scheme is a different origin. **Empty by default = behaviour identical to previous releases**. Once set, **Settings → Advanced → Sites excluded from balance probes** lists each exclusion with the number of routes it matches (read-only) |
| `volcArkCredentialRef` | not set                                 | Name of the credential that holds the Volcengine Ark Agent Plan credential (issue #165); its value is the Volcengine access-key pair `<AK>:<SK>` (`<AK>:<SK>:<SessionToken>` for STS temporary credentials). The Agent Plan quota API (OpenAPI `GetAFPUsage`) only accepts access keys — **not** the Ark inference API key — so the route's own key cannot be reused. Queried only when a `volcengine-agent-plan` / `ark-agent-plan` / `arkcli-agent-plan` route is identified and this is set; otherwise the row stays "not configured" and no request is sent. Requests always go to the official Volcengine OpenAPI endpoint, never to the route's `baseURL` |

## 🛠 Development

Requirements: Node.js ^22.19 || >=24, pnpm.

```sh
pnpm install
pnpm test          # unit + API-contract mock + UI component tests (vitest + jsdom)
pnpm lint          # discipline guards: types / logging / empty catch / CSS↔TSX class parity
pnpm run build     # tsc -b && tsdown, produces lib/index.js and lib/client.js
```

For on-machine debugging: `dsh plugin --profile web add "link:<absolute path to this repo>"` points the host at this working tree — afterwards edit code → `pnpm run build` → restart the host, no npm publish needed (see [docs/DEV-MODE.md](docs/DEV-MODE.md) for the loading chain). HTTP-contract e2e: `pnpm test:e2e` (needs a local dev host running). Engineering conventions (two-line release strategy, host-upgrade SOP, acceptance checklists) live in [AGENTS.md](AGENTS.md).

## 📦 Release

This standalone npm package maintains one `main` codebase. Stable releases use non-prerelease versions and npm `latest`; previews use prerelease versions and npm `alpha`. npm `latest` currently points to stable `1.8.19`, while `alpha` still points at `1.8.18-alpha.4` (its content is covered by `1.8.19`); see [COMPATIBILITY.md](COMPATIBILITY.md).

```sh
pnpm test && pnpm run build   # full tests + build before release
npm publish --access public
npm dist-tag add @kenz1117/dsh-ui-usage-billing@<version> alpha   # preview
npm dist-tag add @kenz1117/dsh-ui-usage-billing@<version> latest  # stable
```

The host discovers the browser side automatically via the `dsh.client` declaration (`platform: web`) and the `exports["./client"]` bundle in `package.json` — no registry registration needed. The compatibility matrix is declared per version from actual verification (`dsh.compatibility.dshReleases`); run `node scripts/check-compat.mjs` before and after publishing to re-verify.

## 🔐 Permissions & Compatibility (DSH STORE)

- **Permission level: high**: reads durable Session logs, calls vendor / subscription / balance / pricing APIs, reads `apiKeyEnv` through the credentials seam, and writes the ledger, snapshots and task queue under the harness home. The plugin itself has **no** command-execution / shell capability; only explicit enqueueing creates a host Session and submits a Prompt, while Agent tools remain governed by the host's existing permissions and approvals.
- **Update channel: `user-reviewed`**: with file / network / credential capabilities, DSH STORE requires local manual confirmation on every install; review the repo, pinned commit, lifecycle scripts, and impact scope before installing.
- **Compatibility**: stable and preview releases from the current `main` share one matrix covering DSH `0.1.2-alpha.1` through `0.4.1-alpha.1`, with 54 per-version declarations. The current stable release is `1.8.19` (npm `latest`; `1.8.18` plus the verified `1.8.18-alpha.2`, `1.8.18-alpha.3` and `1.8.18-alpha.4` previews — issue #172 session-list cleanup, issue #174 newer stale snapshots accepted under slow aggregation, issue #175 host `0.4.0-rc.2` / `0.4.1-alpha.1` compatibility declarations); the preview channel is still `1.8.18-alpha.4` (npm `alpha`, its content covered by `1.8.19`). Release channels and monitoring are documented in [COMPATIBILITY.md](COMPATIBILITY.md). Node.js `^22.19.0 || >=24.0.0`.
- **Lifecycle**: no `preinstall` / `install` / `postinstall` / `prepare` (ready on install).
- **No impersonation**: adds only its own entry id `ui-usage-billing`; `@deepseek-ai/dsh-*` packages are `peerDependencies` only (no reinstall / replace / shadowing of official components); the package uses the third-party namespace `@kenz1117/*`.
- **Build artifacts**: runtime files `lib/*` and `cordis.patch.yml` are committed at the pinned commit and declared in `files`.
- **Source anchor**: sources are locked to a pinned commit on the GitHub default branch and traceable. DSH STORE automation re-reads the default-branch HEAD roughly every 8 hours as the new pinned commit and decides re-review by SemVer change.

## 🤖 Model Experience

**None by default.** The plugin exposes no tool to the model out of the box: the "inject usage query" setting is off by default, and while it is off the model can neither see a tool nor read any data from this plugin.

After the user explicitly enables that setting, exactly **one** read-only tool is registered:

| Tool | Parameters | Behaviour |
| --- | --- | --- |
| `usage_stats` | `range`: `today` / `month` / `session` / `all` / `bySite` / `relay` | Queries the usage and estimated cost this plugin already aggregated (CNY, estimated from the official price catalog — not a bill); `session` requires an agent session context |

Boundaries: the tool reads only this plugin's own aggregates — never Session bodies or Prompts — and never writes back to the log or touches Session KV cache. The plugin injects no system prompt. The off-peak queue is not a model tool: it is a separate, explicitly authorized action whose Prompt becomes a user message in a host Session (its own new Session by default, or the source Session when “Continue tasks in the source Session” is on), so it must not be confused with this read-only tool boundary. The tool consumes context on every request, which is why it stays off by default.

## ⚠️ Known Limitations and Deferred Work

- **The off-peak queue is still a preview**: it accepts only time-of-day models on the host's built-in `deepseek-official` route; relays and custom routes are excluded. There is no automatic pause, cancellation or retry. With source-Session reuse on, the task keeps the source Session's **current** model (the plugin never switches it — that would change your global default model) and only continues there while the Session is idle; otherwise it falls back to a new Session with the reason recorded. After host shutdown, a dropped result stream or lease expiry, the task becomes "Needs review"; open its Session and decide manually whether to enqueue a new task.
- **An empty candidate list is explained by cause (issue #143)**: the dashboard queue tab and the composer entry share one verdict — "the host has no built-in official route (`deepseek-official`)", "the official route exposes no time-of-day model", "the host registered no workspace", and "the current Session model is not an official time-of-day model" each get their own next step; nothing collapses into a generic "model unsupported". The host's built-in sign-in route (`deepseek-account`) is not a queue candidate either: it is billed at the official time-of-day price, but enqueuing means spending the sign-in wallet unattended.
- **Balance queries cover DeepSeek / Moonshot (Kimi) / StepFun / SiliconFlow / xAI / Zhipu GLM (Z.ai CN region) / Tencent Cloud TokenHub (token-plan quota)**: the first six use a standard Bearer API key; Tencent Cloud uses the cloud-API key pair (`<SecretId>:<SecretKey>`, TC3-signed management API). Other providers expose no public balance API or need non-Bearer auth (Xiaomi MiMo via console Cookie, SenseTime via AccessKey signing, MiniMax/Doubao via quota or AK/SK), so they currently show "not configured"; the extension point is `src/balance.ts` (add a querier per provider balance API).
- **Relay quota depends on upstream private schemas**: New API / Sub2API interface fields are not public, so an unreadable station is labeled "no quota" rather than fabricating an amount; if a station's response fields differ, extend the parsers in `src/relay.ts`. An "unknown route" means that route exists neither in the current provider config nor in the host llm registry (deleted config, logs older than the install, …); historical call data is not lost — re-adding the same-named route restores attribution automatically. Cost in the unknown-route bucket is always 0 (issue #82): the spending party cannot be verified — same posture as uncatalogued models and subscription channels — while tokens are still counted, and the panel shows "—" for the group cost with an explanatory note. Channels registered by another plugin through `ctx.llm.registerAdapter` (e.g. CommandCode) are **not** unknown routes: the plugin discovers them from the host llm registry and bills them in the `direct:<provider>` bucket at the model's official catalog price (issue #91); the registry is read through `ctx.get('llm')` (no `inject` requirement), and an unreadable or empty registry warns once (panel numbers and the unknown policy are unchanged) so this class of failure is never silent again.
- **Overspend notifications rely on the browser Notification API**: when permission is denied or the platform lacks support, only the in-UI red-pulse fallback remains — no host-level notification channel; notifications are capped at once per day.
- **Session-row navigation depends on a host channel**: clicking a session title in the panel opens that conversation in the host (both generations of the host's session-selection channel are probed); on very old hosts, or when the session was deleted / is not in the current session list, the UI shows a readable notice instead of silently doing nothing. The panel shows the top 20 by default and the "view all" full-screen viewer is capped at 100 rows.
- **Cost is a catalog estimate**: models without published per-token pricing (iFlytek, SenseTime, Xiaomi) use estimates (feature-list footnote ¹); official billing is authoritative.
- **The ledger starts at its first successful aggregation**: sessions permanently deleted before the upgrade and absent from the old snapshot cannot be recovered. Manually deleting `.dsh-usage-ledger.json` and its `.bak` clears independently retained history. Only calls successfully observed by this plugin are retained.

</details>

## ❤️ Contributors

<p align="center">
  <a href="https://github.com/kenz1117/dsh-ui-usage-billing/graphs/contributors">
    <img src="https://contrib.rocks/image?repo=kenz1117/dsh-ui-usage-billing" alt="DSH Usage Billing contributors" />
  </a>
</p>

<details>
<summary>View contribution notes</summary>

- [@lucagiftzek](https://github.com/lucagiftzek) — rate-table CSS polish (PR #59), `trustedHosts` reverse-proxy support (PR #60), currency preference persistence (PR #58), rate-table search (PR #67), peak/off-peak indicator dots with pin-to-composer (PR #68), the EUR display currency with language decoupling (PR #70), the first pricing fetch moved ahead of the warmup replay (PR #55), evidence-based models.dev listings (PR #56), and hardcoded UI strings routed through locale dictionaries (PR #61)
- [@hwangjunjie](https://github.com/hwangjunjie) — Tencent Cloud TokenHub / Token Plan subscription quota adaptation (`src/tc3.ts`), provider-first channel grouping with gateway badges, the `routeAliases` / `modelKeyAliases` config (PR #35), and subscription badges decided per channel on the day × model × site cells (PR #83)
- [@ciphoo](https://github.com/ciphoo) — MiniMax CN Token Plan quota support (PR #5), `minimax-cn` subscription key wiring (PR #12), a concurrent-ledger-write `MoveFileExW EPERM` fix on Windows (PR #11)
- [@fabulousyuann-tech](https://github.com/fabulousyuann-tech) — durable ledger that retains usage after session deletion (PR #8)
- [@hi-fangj](https://github.com/hi-fangj) — hover tooltip with the exact per-day token breakdown on the token daily chart (PR #21), the live-cost capsule toggle (PR #22), the per-model view and legend focus for the token daily chart (PR #23), and the per-model comparison curve in the perf panel (PR #24)
- [@aizhimoran](https://github.com/aizhimoran) — peak/off-peak tiering for Chinese statutory holidays and shifted workdays: DeepSeek usage-based pricing bills holidays entirely at the off-peak rate (official 2026-09-19), with a 10-day countdown scan window (issue #73, PR #74)
- [@kidbird](https://github.com/kidbird) — wired up the international Z.ai Coding Plan (`zai-coding`) subscription quota, pinning each route to its own region with split key fields (PR #79)
- [@yuxu4468-hash](https://github.com/yuxu4468-hash) — cataloging for bare relay-exposed model ids: Grok 4.5/4.6, GPT-5.5, GPT-6.1 Sol, Claude Opus 4.7/4.8 and Fable 5 (PR #87), plus the GPT image models `gpt-image-2` / `gpt-image-2.5-sunburst` (PR #88)
- [@JinruiWang](https://github.com/JinruiWang) — workbuddy adapter channel pricing and the fold-before-live-catalog dual-caliber fix: the known-channel list, three lazy-reprice gates (ledger, cache hit, incremental cursor) and the stable-stamp reproduction test (issue #90)
- [@gitfangj](https://github.com/gitfangj) — `sync.sh` brace-variable compatibility under the macOS default bash 3.2
- [@Calorios](https://github.com/Calorios) — per-source peak/valley schedules, pricing-picker candidates and source prices, attributable floating-card balances, the sign-in wallet row and sticky settings navigation (PR #134 ~ #138), plus the settings-navigation surface and scroll-container fixes (PR #142)
- [@python-rust](https://github.com/python-rust) — the cascade fix for the dashboard modal being narrowed by the host Modal's default styles (issue #146, PR #147)

</details>

## 📄 License

[MIT](LICENSE) © 2026 KenZ (kenz1117)
