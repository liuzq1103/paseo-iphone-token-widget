# iPhone Token Widget

iPhone Token Widget pairs iOS [Scriptable](https://scriptable.app/) home screen widgets with your Paseo host so you can check subscription quotas and local coding-agent token totals directly on your iPhone.

## How it works

1. Quota collection uses Paseo native provider usage data (through Paseo's daemon API with automatic fallback to `paseo usage ls --json`). Email domains are stripped from account labels before caching or display.
2. Token aggregation reads recent local session logs on the Paseo host across Claude Code, Codex CLI, Antigravity, Pi, and OMP to compute today totals, rolling 7-day totals, daily trends, and top model/provider rankings. Cached file digests avoid re-parsing unchanged logs.
3. Two iPhone connectivity paths are supported:
   - Direct mode (recommended): binds a lightweight local HTTP JSON server (default port `8792`) to your Tailscale IP, a private LAN IP, or `127.0.0.1` for a custom HTTPS reverse proxy. Scanning the QR code exchanges a one-time 10-minute pairing code for a per-device Bearer token stored as a SHA-256 hash on the host.
   - Cloud snapshot fallback (no Tailscale needed): Paseo's official relay (`relay.paseo.sh`) tunnels traffic over WebSocket with a Noise_NK encrypted handshake, which iOS WidgetKit background refreshes in Scriptable cannot execute directly. When you cannot install Tailscale on your iPhone, enable Cloud Snapshot mode to push a desensitized JSON snapshot over HTTPS on a configurable interval (default 180 seconds, skipped when unchanged within 10 minutes) to a GitHub Private Gist or a custom HTTPS Webhook, which Scriptable fetches using standard HTTPS GET requests.

## Setup

- Requirements: Paseo `>=0.19.1`, iOS Scriptable app, and either Tailscale on both host and iPhone, shared private Wi-Fi, an HTTPS reverse proxy, or a GitHub Personal Access Token (`gist` scope) / HTTPS webhook endpoint for Cloud Snapshot mode.
- Supported host platforms: Windows, macOS, and Linux running Paseo.
- Open the iPhone Token Widget screen from the Paseo sidebar footer or command center (`Ctrl+K` / `Cmd+K`), select your connection mode, scan the QR code or copy `UsageWidget.js` / `SetupUsageWidget.js` into Scriptable, and add the Scriptable widget to your iPhone home screen.
- For installation commands, Scriptable widget parameters (`small` card selectors, `used` / `remaining`, `page=N`), and detailed examples, see the [README](https://github.com/liuzq1103/paseo-iphone-token-widget/blob/main/README.md).

## Capabilities, data access, and limitations

- Local filesystem reads: reads local coding-agent session logs under `~/.claude`, `~/.codex`, `~/.gemini/antigravity-cli`, `~/.antigravity`, `~/.pi`, and `~/.omp` (when present) and stores plugin state under `~/.paseo/plugin-data/iphone-token-widget`.
- Network exposure and egress:
  - Direct mode listens on TCP port `8792` (configurable between `1024` and `65535`) on your selected Tailscale or LAN interface, or `127.0.0.1` for custom HTTPS. Plaintext HTTP URLs on public addresses are rejected; device tokens are hashed with SHA-256 and revocable per device from the Paseo UI.
  - Cloud Snapshot mode is disabled by default. When enabled, it sends sanitized quota and token summaries (`cloudMode: true`, raw account emails, hostnames, and error strings stripped) only to `api.github.com` (private Gist) or the HTTPS URL you configure.
- Does not modify Paseo agent runs or download any external software automatically.
- All quota numbers depend on providers currently configured in Paseo, and iOS widget refresh cadence is scheduled by iOS WidgetKit (typically every few minutes).
