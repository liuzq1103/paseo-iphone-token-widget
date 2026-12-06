import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { WidgetSettings } from "../shared/settings";
import type { DirectStatus, OverviewPayload } from "../shared/types";
import { checkExternalURL, isTrustedAddress, plainHost } from "./network";
import {
  addDevice,
  deleteDevice,
  deviceOfToken,
  hashToken,
  newToken,
  noteDeviceAccess,
  notePairing,
  pairingExpiresInSec,
  pairingUsable,
  rotatePairing,
  verifyDeviceToken,
  type PluginPersistedState,
} from "./state";
import { lanCandidates, type TailscaleDetection } from "./tailnet";
import { MOBILE_CSS, MOBILE_HTML, MOBILE_JS } from "./templates/mobilePage";
import { renderSetupUsageWidgetScript } from "./templates/setupUsageWidget";
import { renderUsageWidgetScript } from "./templates/usageWidget";

export const SERVICE_NAME = "paseo-iphone-token-widget";
export const SERVICE_HEADER = "x-token-widget-service";
export const TOKEN_HEADER = "x-token-widget-token";

const PAIR_ATTEMPTS = 10;
const PAIR_PAGE_ATTEMPTS = 30;
const PAIR_LOCK_MS = 5 * 60_000;
const ATTEMPT_IDLE_MS = 15 * 60_000;
const SESSION_CAP = 200;
const PAIR_BUDGET = 100;
const PAIR_BUDGET_MS = 5 * 60_000;
const FORGET_BUDGET = 60;
const FORGET_BUDGET_MS = 5 * 60_000;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

const PAIR_PAGE = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Paseo · iPhone 额度组件</title>
    <style>
      :root { color-scheme: light dark; --bg:#f4f6f2; --card:#fff; --fg:#232523; --muted:#8a8f85; --line:#e4e8e1; --soft:#f0f3ee; --accent:#4c544a; }
      @media (prefers-color-scheme: dark) { :root { --bg:#1f221e; --card:#232722; --fg:#ebeee7; --muted:#92998d; --line:#2f342d; --soft:#262b24; --accent:#b9c8b0; } }
      * { box-sizing: border-box; }
      body { margin:0; padding:24px 18px 48px; background:var(--bg); color:var(--fg); font:15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; }
      .card { max-width:460px; margin:0 auto; background:var(--card); border:1px solid var(--line); border-radius:14px; padding:22px 20px; }
      h1 { font-size:19px; font-weight:600; margin:0 0 8px; }
      .lead { margin:0 0 16px; color:var(--muted); font-size:13px; }
      .button { display:block; text-align:center; padding:13px 16px; border-radius:11px; background:var(--accent); color:var(--card); text-decoration:none; font-weight:500; }
      .note { margin:14px 0 0; color:var(--muted); font-size:12px; }
      ol { margin:14px 0 0; padding-left:20px; color:var(--muted); font-size:13px; }
      li { margin:4px 0; }
    </style>
  </head>
  <body>
    <div class="card">
<!--CONTENT-->
    </div>
  </body>
</html>`;

interface AttemptRecord {
  count: number;
  until: number;
  last: number;
}

export interface DirectHttpControllerDeps {
  getSettings: () => WidgetSettings;
  getState: () => PluginPersistedState;
  saveState: () => Promise<void>;
  getTailnet: () => TailscaleDetection;
  ensureOverview: () => Promise<OverviewPayload>;
  clock?: () => number;
}

function writeJson(res: ServerResponse, status: number, value: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  });
  res.end(JSON.stringify(value));
}

function writeText(
  res: ServerResponse,
  status: number,
  body: string,
  contentType = "text/plain; charset=utf-8",
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  });
  res.end(body);
}

function parseHostHeader(req: IncomingMessage): { raw: string; name: string; port: number } {
  const raw = String(req.headers.host || "").trim().toLowerCase();
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end > 0) {
      return { raw, name: raw.slice(1, end), port: Number(raw.slice(end + 2)) || 0 };
    }
  }
  const idx = raw.lastIndexOf(":");
  if (idx === -1) return { raw, name: raw, port: 0 };
  return { raw, name: raw.slice(0, idx), port: Number(raw.slice(idx + 1)) || 0 };
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 64 * 1024) return null;
    chunks.push(buf);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readBearerToken(req: IncomingMessage): string {
  const headerToken = req.headers[TOKEN_HEADER];
  if (typeof headerToken === "string" && headerToken.trim()) return headerToken.trim();
  const auth = String(req.headers.authorization || "");
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return "";
}

export class DirectHttpController {
  private server: Server | null = null;
  private boundHost = "";
  private boundPort = 0;
  private listenError = "";
  private readonly sessions = new Map<string, AttemptRecord>();
  private readonly budget = { count: 0, until: 0 };
  private readonly forgetBudget = { count: 0, until: 0 };
  private readonly clock: () => number;

  constructor(private readonly deps: DirectHttpControllerDeps) {
    this.clock = deps.clock ?? Date.now;
  }

  resetPairingBudget(): void {
    this.budget.count = 0;
    this.budget.until = 0;
  }

  resolveDesiredBinding(): { shouldRun: boolean; listenHost: string; port: number; serviceUrl: string; error: string } {
    const settings = this.deps.getSettings();
    const port = settings.directPort;
    const tailnet = this.deps.getTailnet();

    if (settings.connectionMode === "cloud") {
      return { shouldRun: false, listenHost: "", port, serviceUrl: "", error: "" };
    }
    if (settings.connectionMode === "custom") {
      const checked = checkExternalURL(settings.customExternalUrl);
      if (!checked.ok) {
        return { shouldRun: true, listenHost: "127.0.0.1", port, serviceUrl: "", error: checked.error };
      }
      if (checked.empty) {
        return {
          shouldRun: true,
          listenHost: "127.0.0.1",
          port,
          serviceUrl: "",
          error: "Set a Custom External HTTPS/Tailnet URL in Settings.",
        };
      }
      return { shouldRun: true, listenHost: "127.0.0.1", port, serviceUrl: checked.url, error: "" };
    }
    if (settings.connectionMode === "lan") {
      const candidates = lanCandidates();
      const validAddresses = new Set(candidates.flatMap((c) => c.addresses));
      const chosen = settings.lanAddress.trim();
      const target = chosen && validAddresses.has(chosen) ? chosen : candidates[0]?.addresses[0] || "";
      if (!target) {
        return {
          shouldRun: true,
          listenHost: "127.0.0.1",
          port,
          serviceUrl: "",
          error: "No private LAN IPv4/ULA interface detected.",
        };
      }
      const hostLiteral = target.includes(":") ? `[${target}]` : target;
      return { shouldRun: true, listenHost: target, port, serviceUrl: `http://${hostLiteral}:${port}`, error: "" };
    }
    // tailscale mode
    if (tailnet.ip) {
      return {
        shouldRun: true,
        listenHost: tailnet.ip,
        port,
        serviceUrl: `http://${tailnet.ip}:${port}`,
        error: tailnet.error,
      };
    }
    return {
      shouldRun: true,
      listenHost: "127.0.0.1",
      port,
      serviceUrl: "",
      error: tailnet.error || "Tailscale IP not detected; listening on 127.0.0.1 only.",
    };
  }

  async syncBinding(): Promise<void> {
    const desired = this.resolveDesiredBinding();
    if (!desired.shouldRun) {
      await this.stop();
      this.listenError = "";
      return;
    }
    if (this.server && this.boundHost === desired.listenHost && this.boundPort === desired.port) {
      return;
    }
    await this.stop();
    const srv = createServer((req, res) => {
      void this.handleRequest(req, res).catch((error) => {
        if (!res.headersSent) {
          writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        } else {
          res.end();
        }
      });
    });

    try {
      await new Promise<void>((resolve, reject) => {
        srv.once("error", reject);
        srv.listen(desired.port, desired.listenHost, () => {
          srv.removeListener("error", reject);
          resolve();
        });
      });
      this.server = srv;
      const addr = srv.address();
      this.boundPort = typeof addr === "object" && addr ? addr.port : desired.port;
      this.boundHost = desired.listenHost;
      this.listenError = "";
    } catch (error) {
      srv.close(() => {});
      this.server = null;
      this.boundHost = "";
      this.boundPort = 0;
      this.listenError = `Failed to bind ${desired.listenHost}:${desired.port}: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }
  }

  async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.boundHost = "";
    this.boundPort = 0;
    if (!srv) return;
    if (typeof srv.closeAllConnections === "function") srv.closeAllConnections();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  status(): DirectStatus {
    const desired = this.resolveDesiredBinding();
    const tailnet = this.deps.getTailnet();
    const state = this.deps.getState();
    const port = this.boundPort || desired.port;
    const serviceUrl = desired.serviceUrl
      ? desired.serviceUrl.replace(/:\d+$/, (m) => (this.boundPort ? `:${this.boundPort}` : m))
      : "";
    const pairingUrl = serviceUrl && state.pairing.code ? `${serviceUrl}/p/${state.pairing.code}` : "";

    return {
      running: Boolean(this.server),
      listenHost: this.boundHost || desired.listenHost,
      port,
      serviceUrl,
      pairingUrl,
      pairingCodeExpiresInSec: pairingExpiresInSec(state, this.clock()),
      tailscale: {
        installed: tailnet.installed,
        connected: tailnet.connected,
        ip: tailnet.ip,
        dnsName: tailnet.dnsName,
        iosPeers: tailnet.iosPeers,
        error: tailnet.error,
      },
      lanCandidates: lanCandidates(),
      error: this.listenError || desired.error,
    };
  }

  private allowedHost(host: { name: string; port: number }): boolean {
    const settings = this.deps.getSettings();
    const external = checkExternalURL(settings.customExternalUrl);
    if (external.ok && !external.empty && host.name === external.name) {
      return true;
    }
    const listen = plainHost(this.boundHost);
    if (listen && host.name === listen && (!host.port || host.port === this.boundPort)) {
      return true;
    }
    if (LOCAL_HOSTS.has(host.name) && (!host.port || host.port === this.boundPort)) {
      return true;
    }
    // Allow MagicDNS .ts.net or trusted address matching bound port if direct
    if (isTrustedAddress(host.name) && host.port === this.boundPort) {
      return true;
    }
    return false;
  }

  private originAllowed(origin: string | undefined, host: { raw: string; name: string }): boolean {
    if (!origin) return true;
    if (origin === "null") return false;
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return parsed.host.toLowerCase() === host.raw || plainHost(parsed.hostname) === host.name;
  }

  private cleanSessions(): void {
    const now = this.clock();
    if (this.budget.until && this.budget.until <= now) {
      this.budget.until = 0;
      this.budget.count = 0;
    }
    for (const [key, val] of this.sessions) {
      const idle = !val.until && val.last && now - val.last > ATTEMPT_IDLE_MS;
      if ((val.until && val.until <= now) || idle) this.sessions.delete(key);
    }
    while (this.sessions.size > SESSION_CAP) {
      const first = this.sessions.keys().next();
      if (first.done) break;
      this.sessions.delete(first.value);
    }
  }

  private pairingGuard(
    req: IncomingMessage,
    code: string,
    limit = PAIR_ATTEMPTS,
    kind = "session",
  ): { ok: true; address: string } | { ok: false; status: number; error: string } {
    const now = this.clock();
    if (this.budget.until > now) {
      return { ok: false, status: 429, error: "Too many attempts. Try again later." };
    }
    const key = `${kind}|${hashToken(code)}`;
    const record = this.sessions.get(key) || { count: 0, until: 0, last: 0 };
    if (record.until > now) {
      return { ok: false, status: 429, error: "Too many attempts. Try again later." };
    }
    const state = this.deps.getState();
    if (pairingUsable(state, code, now)) {
      this.sessions.delete(key);
      return { ok: true, address: req.socket?.remoteAddress || "unknown" };
    }
    record.count += 1;
    record.last = now;
    if (record.count >= limit) {
      record.until = now + PAIR_LOCK_MS;
      record.count = 0;
    }
    this.sessions.set(key, record);
    this.budget.count += 1;
    if (this.budget.count >= PAIR_BUDGET) {
      this.budget.count = 0;
      this.budget.until = now + PAIR_BUDGET_MS;
    }
    this.cleanSessions();
    return { ok: false, status: 403, error: "That pairing code is not valid or has expired." };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = parseHostHeader(req);
    if (!this.allowedHost(host)) {
      return writeJson(res, 403, { error: "Invalid host." });
    }
    const origin = req.headers.origin;
    if (!this.originAllowed(origin, host)) {
      return writeJson(res, 403, { error: "Invalid origin." });
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = url.pathname;
    const method = req.method || "GET";
    const allowOrigin: Record<string, string> = origin
      ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" }
      : {};

    if (method === "OPTIONS") {
      res.writeHead(204, {
        ...allowOrigin,
        "Access-Control-Allow-Headers": `Content-Type, ${TOKEN_HEADER}, Authorization`,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Max-Age": "600",
      });
      res.end();
      return;
    }

    if (pathname === "/health" && method === "GET") {
      return writeJson(
        res,
        200,
        {
          ok: true,
          service: SERVICE_NAME,
          version: "1.4.0",
          port: this.boundPort,
          listenHost: this.boundHost,
          tailscaleConnected: this.deps.getTailnet().connected,
        },
        allowOrigin,
      );
    }

    const state = this.deps.getState();

    if (pathname === "/api/v1/overview" && method === "GET") {
      const token = readBearerToken(req);
      const device = verifyDeviceToken(state, token);
      if (!device) {
        return writeJson(res, 401, { error: "Unauthorized" }, { [SERVICE_HEADER]: SERVICE_NAME });
      }
      if (noteDeviceAccess(device, this.clock())) {
        await this.deps.saveState().catch(() => {});
      }
      const overview = await this.deps.ensureOverview();
      return writeJson(res, 200, overview, allowOrigin);
    }

    if (pathname === "/api/v1/device/forget" && method === "POST") {
      const now = this.clock();
      if (this.forgetBudget.until > now) {
        return writeJson(res, 429, { error: "Too many attempts. Try again later." });
      }
      this.forgetBudget.count += 1;
      if (this.forgetBudget.count >= FORGET_BUDGET) {
        this.forgetBudget.count = 0;
        this.forgetBudget.until = now + FORGET_BUDGET_MS;
      }
      const device = deviceOfToken(state, readBearerToken(req));
      if (!device) return writeJson(res, 200, { forgotten: false });
      deleteDevice(state, device.id);
      await this.deps.saveState().catch(() => {});
      return writeJson(res, 200, { forgotten: true });
    }

    if (pathname === "/api/v1/session" && method === "POST") {
      const body = await readJsonBody(req);
      if (!body || typeof body.code !== "string") {
        return writeJson(res, 400, { error: "Bad request." });
      }
      const guard = this.pairingGuard(req, body.code, PAIR_ATTEMPTS, "session");
      if (!guard.ok) return writeJson(res, guard.status, { error: guard.error });
      rotatePairing(state, this.clock());
      const token = newToken();
      const device = addDevice(state, { name: body.name, token, now: this.clock() });
      notePairing(state, guard.address, device.name);
      await this.deps.saveState();
      return writeJson(res, 200, {
        token,
        device: { id: device.id, name: device.name },
        baseURL: this.status().serviceUrl,
      });
    }

    if (pathname === "/scriptable/UsageWidget.js" && method === "GET") {
      const code = url.searchParams.get("code") || "";
      const token = readBearerToken(req);
      if (code) {
        const guard = this.pairingGuard(req, code, PAIR_PAGE_ATTEMPTS, "script");
        if (!guard.ok) return writeText(res, guard.status, guard.error);
        const baseURL = this.status().serviceUrl;
        const body = renderUsageWidgetScript(baseURL ? { mode: "direct", baseURL, code } : null);
        return writeText(res, 200, body, "text/javascript; charset=utf-8", {
          "Content-Disposition": 'attachment; filename="UsageWidget.js"',
        });
      }
      if (!verifyDeviceToken(state, token)) {
        return writeJson(res, 401, { error: "Unauthorized" }, { [SERVICE_HEADER]: SERVICE_NAME });
      }
      return writeText(res, 200, renderUsageWidgetScript(null), "text/javascript; charset=utf-8", {
        "Content-Disposition": 'attachment; filename="UsageWidget.js"',
      });
    }

    if (pathname === "/scriptable/SetupUsageWidget.js" && method === "GET") {
      const port = this.boundPort || this.deps.getSettings().directPort;
      return writeText(res, 200, renderSetupUsageWidgetScript(port), "text/javascript; charset=utf-8", {
        "Content-Disposition": 'attachment; filename="SetupUsageWidget.js"',
      });
    }

    if (pathname.startsWith("/p/") && method === "GET") {
      let code = "";
      try {
        code = decodeURIComponent(pathname.slice("/p/".length));
      } catch {
        return writeJson(res, 400, { error: "Bad request." });
      }
      const guard = this.pairingGuard(req, code, PAIR_PAGE_ATTEMPTS, "page");
      if (!guard.ok) {
        const html = PAIR_PAGE.replace(
          "<!--CONTENT-->",
          `<h1>配对码已过期或无效</h1><p class="lead">${guard.error}</p><p class="note">请在 Paseo 客户端的 iPhone Token Widget 页面刷新二维码后再扫描。</p>`,
        );
        return writeText(res, guard.status, html, "text/html; charset=utf-8");
      }
      const serviceUrl = this.status().serviceUrl;
      const pairCfg = serviceUrl
        ? Buffer.from(JSON.stringify({ mode: "direct", baseURL: serviceUrl, code }), "utf8").toString("base64url")
        : "";
      const setupHref = pairCfg ? `scriptable:///run?scriptName=SetupUsageWidget&amp;pair=${pairCfg}` : "";
      const isLanPlaintext = this.deps.getSettings().connectionMode === "lan";

      if (isLanPlaintext) {
        const html = PAIR_PAGE.replace(
          "<!--CONTENT-->",
          `<h1>完成局域网配对</h1>
          <p class="lead">此页面包含一次性 10 分钟配对码。为避免经局域网明文 HTTP 传输可执行脚本，本模式不提供远程 JS 下载，仅写入 Keychain 连接令牌。</p>
          ${setupHref ? `<a class="button" href="${setupHref}">打开 SetupUsageWidget 完成配对</a>` : ""}
          <ol>
            <li>请先从电脑端 <strong>Paseo 插件页面</strong>复制内置的 <strong>UsageWidget.js</strong> 与 <strong>SetupUsageWidget.js</strong> 到 iPhone 的 <strong>Scriptable</strong>。</li>
            <li>点击上方按钮（或直接运行 <strong>SetupUsageWidget</strong>）兑换一次性配对码并保存只读令牌至 Keychain。</li>
            <li>回到 iPhone 桌面添加 Scriptable 小组件并选择 <strong>UsageWidget</strong>。</li>
          </ol>
          <p class="note">配对完成后可在 Paseo 中随时撤销这台设备。</p>`,
        );
        return writeText(res, 200, html, "text/html; charset=utf-8");
      }

      const downloadHref = `/scriptable/UsageWidget.js?code=${encodeURIComponent(code)}`;
      const html = PAIR_PAGE.replace(
        "<!--CONTENT-->",
        `<h1>安装 Paseo 额度小组件</h1>
        <p class="lead">此页面包含一次性 10 分钟配对码，下载或配对后会自动为你的 iPhone 签发独立只读令牌。</p>
        <a class="button" href="${downloadHref}">下载 UsageWidget.js</a>
        <ol>
          <li>点击上方按钮下载 <strong>UsageWidget.js</strong>（或从电脑端 Paseo 插件页直接复制）。</li>
          <li>在「文件」App 打开它，点左下角分享 → 用 <strong>Scriptable</strong> 打开。</li>
          <li>回到 iPhone 桌面长按空白处，添加 Scriptable 小组件并选择 <strong>UsageWidget</strong>。</li>
        </ol>
        ${setupHref ? `<p class="note">若已在 Scriptable 复制了内嵌脚本，也可<a href="${setupHref}">点此仅写入 Keychain 令牌</a>。</p>` : ""}
        <p class="note">配对完成后可在 Paseo 中随时撤销这台设备。</p>`,
      );
      return writeText(res, 200, html, "text/html; charset=utf-8");
    }

    if ((pathname === "/" || pathname === "/index.html") && method === "GET") {
      return writeText(res, 200, MOBILE_HTML, "text/html; charset=utf-8");
    }
    if (pathname === "/app.js" && method === "GET") {
      return writeText(res, 200, MOBILE_JS, "text/javascript; charset=utf-8");
    }
    if (pathname === "/style.css" && method === "GET") {
      return writeText(res, 200, MOBILE_CSS, "text/css; charset=utf-8");
    }

    return writeJson(res, 404, { error: "Not found." });
  }
}
