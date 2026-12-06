# Paseo iPhone Token Widget

A lightweight **Paseo plugin** that surfaces live AI subscription quotas and local coding-agent token usage directly on your **iPhone home screen via Scriptable widgets**.

Instead of adding another heavy in-app chart dashboard inside Paseo, this plugin focuses on quick glances from iOS: **QR-code pairing, Tailscale/LAN direct HTTP JSON access, and an optional sanitized cloud snapshot push for iPhones without Tailscale**.

[中文文档 (README.md)](README.md) · [Plugin Overview](OVERVIEW.md)

![Paseo iPhone Token Widget Preview](assets/preview.png)

## Key Features

- **100% Native Paseo Quota Collection**: Reads subscription windows and plan status directly from Paseo (`paseo.providers.listUsage()` with automatic `paseo usage ls --json` CLI fallback), stripping email `@domain` suffixes before caching or rendering.
- **Incremental Local Token Aggregation**: Scans local coding-agent transcripts on the Paseo host (Claude Code, Codex CLI, Antigravity, Pi, OMP) with mtime/size digest caching, streaming-chunk deduplication, and cumulative delta tracking for daily totals, rolling 7-day trends, cache hit ratios, and model/provider rankings.
- **Dual-Mode iPhone Connectivity**:
  - **Primary (Direct: Tailscale / LAN / Custom HTTPS)**: Exposes a minimal phone-facing HTTP server (default port `8792`) with one-time 10-minute `/p/<code>` pairing codes, SHA-256 hashed per-device Bearer tokens, and optional lightweight mobile web dashboard (`/`).
  - **Fallback (No-Tailscale Cloud Snapshot Push)**: Paseo's official relay (`relay.paseo.sh`) uses WebSocket + `Noise_NK` encryption handshakes that cannot be executed directly by iOS WidgetKit extensions during background Scriptable refreshes. For iPhones without Tailscale, you can enable optional HTTPS push of a strictly desensitized JSON snapshot to a **GitHub Private Gist** or a **custom HTTPS Webhook/Worker**, allowing Scriptable to refresh cleanly via standard HTTPS `GET`.
- **Focused Paseo UI**: Clean sidebar view built strictly with Paseo cross-platform React Native components (`theme.colors.*`, responsive `layout.compact`), offering mode switching, inline QR SVG pairing, Scriptable script copy buttons, live quota/token preview, connection probe tests, and per-device revocation.

## Installation

Install directly from GitHub:

```bash
paseo plugin add git:liuzq1103/paseo-iphone-token-widget --ref v1.0.0
```

Or install from a local checkout for development:

```bash
paseo plugin install /path/to/paseo-iphone-token-widget
```

## Pairing Your iPhone Widget

### Option A: Direct Mode (Tailscale / LAN / Custom HTTPS)

1. Open **iPhone Token Widget** from the Paseo sidebar footer or Command Center.
2. Select **Tailscale Direct** (recommended) or **LAN Direct**.
3. Scan the pairing QR code with your iPhone Camera to open `/p/<code>`, download `UsageWidget.js`, share it to **Scriptable**, and run it once (or copy `UsageWidget.js` directly from the Paseo plugin screen).
4. Add a Small, Medium, or Large Scriptable widget on your iPhone home screen and choose `UsageWidget`.

### Option B: Cloud Snapshot Mode (Without Tailscale)

1. Open **Plugin Settings** inside the Paseo plugin screen and switch Connection Mode to **Cloud Snapshot**.
2. Choose either:
   - **GitHub Private Gist**: Provide a GitHub PAT with `gist` scope (leave Gist ID blank on first run to create a private Gist automatically).
   - **Custom HTTPS Webhook / Worker**: Provide your HTTPS push URL, optional pull URL, and Bearer tokens.
3. Click **Push Snapshot** and **Test Cloud Pull**, then copy `UsageWidget.js` into Scriptable on your iPhone.

## Scriptable Widget Parameters

| Widget Size | Parameter Example | Behavior |
| --- | --- | --- |
| Small | `claude` / `codex` / `antigravity` | Focus on that provider's primary quota window and today's tokens |
| Small multi-account | `antigravity@work` | Select a specific account under a provider |
| Usage direction | `codex\|used` or `remaining` | Show consumed percentage instead of remaining (or force remaining) |
| Medium / Large pagination | `page=2` or `page=2\|used` | Display page 2 when more than 6 subscriptions exist |

## Security & Data Handling

- One-time pairing codes expire after 10 minutes and rotate immediately upon successful `/api/v1/session` exchange.
- Device Bearer tokens are stored host-side exclusively as SHA-256 hashes under `~/.paseo/plugin-data/iphone-token-widget/state.json` (`0600`) and can be revoked per device from Paseo.
- Direct mode blocks invalid `Host` headers, untrusted cross-origin browser requests, and plaintext `http://` public URLs.
- Cloud Snapshot mode (`sanitizeForCloud`) strips account names, raw hostnames, and error strings before uploading over HTTPS.

## Development & Verification

```bash
npm install
npm run build
```

## License & Attribution

- [MIT License](LICENSE)
- Third-party UI/Scriptable layout attribution is documented in [NOTICE](NOTICE).
