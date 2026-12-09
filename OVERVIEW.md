# iPhone Token Widget

iPhone Token Widget pairs iOS [Scriptable](https://scriptable.app/) home screen widgets with your Paseo host so you can inspect subscription quotas and local coding-agent token totals directly on your iPhone.

## How it works

1. Quota collection reads Paseo native provider usage data (via Paseo's daemon API with `--refresh` CLI fallback), including multi-vendor Paseo UsageSource plugins configured on the host. You can also opt in to multiple named, toggleable read-only external JSON quota feeds in Plugin Settings (local gateways or HTTPS endpoints exporting quota lists, each with its own optional Bearer token) for forwarded subscriptions that Paseo does not query directly. When the same subscription appears in both Paseo native data and an external feed, you can choose per card whether to keep Auto (Paseo primary with external fallback), Paseo only, External only, or Both. This plugin never stores upstream LLM provider API keys. If a single provider fails temporarily (`fetch failed`), the card keeps its previous valid quota windows marked stale.
2. Token aggregation reads local session logs on the Paseo host across Claude Code, Codex CLI, Antigravity, Pi, and OMP to compute today totals, rolling 7-day totals, daily trends, and top model/provider rankings. Only token counts, model names, timestamps, and error flags are aggregated; prompt and message contents are never uploaded or stored. Email domains are stripped from account labels before writing caches or sending snapshots.
3. Desktop remote widget controls on the main plugin page follow Paseo's configured locale (with a header switcher for Auto, Chinese, and English) and let you manage connection modes (Tailscale, LAN interface selection, Custom HTTPS URL, or Cloud Snapshot destinations), customize refresh cadence (`smart`, `1m`, `2m`, `5m`), switch remaining vs. used percent across all sizes, pick the default small-widget card, toggle visibility per subscription (Medium/Large widgets and mobile web, up to 6 cards per page), drag or move cards to set display order, and assign custom card names without re-scanning QR codes. Plugin Settings stays minimal and holds only the direct HTTP listen port, reset action, local-only secret tokens (`0600`), and the optional external quota JSON feed URL.
4. Both Scriptable scripts (`scriptable/UsageWidget.js` and `scriptable/SetupUsageWidget.js`) are shipped inside this plugin package:
   - `UsageWidget.js` is copied from the Paseo plugin UI (or downloaded over encrypted Tailscale WireGuard or custom HTTPS during QR pairing) into iOS Scriptable.
   - `SetupUsageWidget.js` only validates JSON endpoints (`GET /api/v1/overview`, `POST /api/v1/session`, or cloud snapshot JSON) and stores connection credentials in iOS Keychain; it never downloads or writes executable JavaScript over the network.
5. Two iPhone connectivity paths are supported:
   - Direct mode (recommended): binds a lightweight local HTTP server (default port `8792`) to your Tailscale IP, a private LAN IP, or `127.0.0.1` for a custom HTTPS reverse proxy. Scanning the QR code opens a pairing page (`/p/<code>`): Tailscale/HTTPS mode offers the shipped `UsageWidget.js` or one-tap Keychain pairing via `SetupUsageWidget`, while plaintext LAN mode provides one-tap Keychain pairing only (`SetupUsageWidget`) with instructions to copy the shipped `UsageWidget.js` from Paseo so executable scripts are never downloaded over unencrypted LAN HTTP.
   - Cloud snapshot fallback (no Tailscale needed): Paseo's official relay (`relay.paseo.sh`) uses WebSocket with a Noise_NK encrypted handshake, which iOS WidgetKit background refreshes in Scriptable cannot execute directly. When opt-in Cloud Snapshot mode is enabled, the plugin pushes a desensitized JSON snapshot over HTTPS to either an **unlisted GitHub secret Gist** (`public: false`) or a user-configured **HTTPS Webhook**. Note that GitHub secret Gists are **unlisted, not strictly private**: anyone who has the Gist URL can read the desensitized snapshot JSON. Use an HTTPS Webhook with a Pull Bearer token if you require authenticated snapshot reads.

## Setup

- Requirements: Paseo `>=0.19.1`, the free iOS Scriptable app, and either Tailscale on host and iPhone, shared private Wi-Fi, an HTTPS reverse proxy, or a GitHub Personal Access Token (`gist` scope) / HTTPS webhook endpoint for Cloud Snapshot mode.
- Supported host platforms: Windows, macOS, and Linux running Paseo.
- Open **iPhone Token Widget** from Paseo's sidebar footer or command center (`Ctrl+K` / `Cmd+K`), arrange visible subscriptions and order, copy `UsageWidget.js` (and `SetupUsageWidget.js` for Keychain-only pairing) into Scriptable on your iPhone, complete pairing, and add a Small, Medium, or Large Scriptable widget on your home screen.
- For installation commands, Windows proxy troubleshooting (`NODE_USE_ENV_PROXY=1`), supplemental feed formats, and Scriptable parameter overrides, see the [README](https://github.com/liuzq1103/paseo-iphone-token-widget/blob/main/README.md).

## Capabilities, data access, and limitations

- Local filesystem reads and writes:
  - Read-only session log scan: `~/.claude/projects`, `~/.claude.*/projects`, `~/.codex/sessions`, `~/.gemini/antigravity-cli/conversations`, `~/.antigravity/conversations`, `~/.pi/agent/sessions`, and `~/.omp/agent/sessions` (whichever exist).
  - Read-only Paseo listen-address hint: `~/.paseo/config.json`.
  - Plugin persistence (`0600`): `~/.paseo/plugin-data/iphone-token-widget/` (`state.json` containing pairing code, SHA-256 device token hashes, and optional user tokens; `snapshot.json`; `token-cache.json`).
- Network exposure and outbound requests:
  - Direct mode listens on TCP port `8792` (configurable `1024-65535`) on your selected Tailscale or LAN interface, or `127.0.0.1` for custom HTTPS. Plaintext HTTP on public addresses is rejected; per-device Bearer tokens are hashed with SHA-256 and revocable individually in the UI.
  - Cloud Snapshot mode and the optional external quota JSON feed are disabled by default. When enabled, outbound requests go only to `api.github.com` (unlisted secret Gist) or the HTTPS / trusted local URL you configure. Cloud uploads strip account labels, hostnames, and error strings (`cloudMode: true`).
- Never downloads or installs third-party software automatically and never alters running Paseo agents.
- iOS widget background refresh timing is controlled by iOS WidgetKit (typically every few minutes).
