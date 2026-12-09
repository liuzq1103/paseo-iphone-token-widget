# Paseo iPhone Token Widget

A lightweight **Paseo plugin** that surfaces live AI subscription quotas and local coding-agent token usage directly on your **iPhone home screen via Scriptable widgets**.

Instead of adding another heavy in-app chart dashboard inside Paseo, this plugin lets you **control what your iPhone widgets display straight from your desktop Paseo UI**: choose which subscriptions appear on medium/large widgets, drag-to-reorder cards, pick the small widget's default card, rename card labels, switch remaining vs. used percentages, and tune refresh intervals.

[中文文档 (README.md)](README.md) · [Plugin Overview](OVERVIEW.md)

![Paseo iPhone Token Widget Preview](assets/preview.png)

## Key Features

- **Bilingual UI (Follows Paseo Locale) & Remote Widget Controls**:
  - Follows Paseo's configured language (`Auto`) with a quick header toggle (`Auto` / `中文` / `EN`) across the main screen, Plugin Settings, sidebar, and command center.
  - **Medium / Large vs Small Scope**: Check/uncheck and drag-to-reorder cards for **Medium & Large widgets and mobile web** (up to 6 per page); pick a dedicated card (or `Auto`) for the **Small widget** (`1` card).
  - **Live Rename without Re-Scanning**: Edit any card's display name on desktop and save once—no QR re-scan needed (iOS WidgetKit refreshes on its background cadence, or run `UsageWidget` once inside Scriptable to force an immediate redraw).
  - **Multi-Widget Per-Instance Subsets**: Add multiple Scriptable widgets on the same iPhone home screen and pass comma-separated card IDs in Widget Parameter (e.g., `codex,glm`, `codex@account|used`, or `page=2|used`); click the `Param: <id>` chip on any card to copy its ID.
- **Native Paseo Quotas + Multi-Vendor UsageSource Compatibility + Fault Tolerance**:
  - Reads Paseo native usage (`paseo.providers.listUsage()` + `paseo usage ls --refresh --json` for force-refreshes) and strips `@domain` emails.
  - Seamlessly normalizes multi-vendor Paseo UsageSource plugins (such as [`kogekiplay/paseo-magpie`](https://github.com/kogekiplay/paseo-magpie), including Chinese periods `5 小时`/`每周`, per-account cards, and aggregate `总额度` cards), and lets you choose per duplicate card between `Auto`, `Paseo`, `External`, or `Both`.
  - Per-card last-good preservation ensures a transient `fetch failed` error on one provider marks that card stale instead of blanking out existing quota windows.
- **Optional Read-Only External Quota JSON Feeds (Multi-Source, Disabled by Default)**:
  - Add multiple named, individually toggleable external read-only JSON quota feeds (each with its own optional Bearer token and independent test action; local gateways auto-discover same-origin `/quotas`) under **Plugin Settings** to pull forwarded accounts alongside Paseo. This plugin never stores upstream LLM provider API keys.
- **Compact, Telemetry-Rich Desktop Cards**: Each card displays all quota windows as crisp progress tiles (5h, weekly 7d, model windows), real-time "Active now" session status & model, plus per-provider today and 7-day token totals.
- **Incremental Local Token Aggregation**: Scans local coding-agent logs (Claude Code, Codex CLI, Antigravity, Pi, OMP) for today totals, rolling 7-day totals, cache hit ratios, trends, and rankings.
- **Safe Dual-Mode iPhone Connectivity**:
  - **Primary (Direct: Tailscale / LAN / Custom HTTPS)**: Lightweight HTTP JSON server (default port `8792`) with one-time 10-minute `/p/<code>` pairing codes and per-device SHA-256 hashed Bearer tokens. Both Scriptable scripts ship in this repository; `SetupUsageWidget.js` only validates JSON endpoints and writes Keychain configuration (it never downloads or writes executable JavaScript over LAN HTTP).
  - **Fallback (No-Tailscale Cloud Snapshot Push)**: Because Paseo's official relay (`relay.paseo.sh`) uses WebSocket + `Noise_NK` encryption that iOS WidgetKit background refreshes cannot run, opt-in Cloud Snapshot mode pushes sanitized JSON to an **unlisted GitHub secret Gist** (`public: false` — readable by anyone with the link) or an authenticated **custom HTTPS Webhook**.

## Troubleshooting `fetch failed` on Windows Proxies

If you run a local proxy (e.g., `HTTP_PROXY=http://127.0.0.1:7890`) on Windows, Node `fetch()` inside Paseo's daemon only reads proxy environment variables when **`NODE_USE_ENV_PROXY=1`** is set (or TUN mode is enabled in your proxy client). Setting `NODE_USE_ENV_PROXY=1` and restarting Paseo resolves upstream timeouts such as `codex: fetch failed`. Meanwhile, this plugin retries `--refresh` once and preserves the last valid windows.

## Installation

Install directly from GitHub:

```bash
paseo plugin add git:liuzq1103/paseo-iphone-token-widget --ref v1.5.0
```

Or via npm once published:

```bash
paseo plugin add npm:paseo-iphone-token-widget
```

Or install from a local checkout:

```bash
paseo plugin install /path/to/paseo-iphone-token-widget
```

## Pairing & Usage

1. Open **iPhone Token Widget** from Paseo's sidebar footer or Command Center.
2. Select **Tailscale Direct** (recommended), **LAN Direct**, **Custom HTTPS**, or **Cloud Snapshot** on the main plugin page, and configure your LAN interface, reverse proxy URL, or Gist/Webhook targets directly inline (secret tokens live in **Plugin Settings**).
3. Configure visible subscriptions, order, names, and small-widget card on the right panel.
4. Copy the shipped `UsageWidget.js` from the Paseo plugin screen into Scriptable on your iPhone (or scan the Tailscale/HTTPS QR code; LAN mode pairs Keychain credentials only via `SetupUsageWidget.js` without downloading code over plaintext HTTP), then add a Small, Medium, or Large Scriptable widget on your home screen.

## Development & Verification

```bash
npm install
npm run typecheck
npm run lint
npm test
```

## License & Attribution

- [MIT License](LICENSE)
- Third-party UI/Scriptable layout attribution is documented in [NOTICE](NOTICE).
