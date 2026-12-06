import { createHash } from "node:crypto";
import type { WidgetSettings } from "../shared/settings";
import type { CloudStatus, OverviewPayload } from "../shared/types";
import { sanitizeForCloud } from "./collector";
import { checkCloudUrl } from "./network";
import type { CloudMetaState, StoredSecrets } from "./state";

export interface CloudPushDeps {
  getSettings: () => WidgetSettings;
  getSecrets: () => StoredSecrets;
  getCloudMeta: () => CloudMetaState;
  saveCloudMeta: (patch: Partial<CloudMetaState>) => Promise<void>;
  getOverview: () => OverviewPayload;
  fetcher?: typeof fetch;
  clock?: () => number;
}

export interface PushOutcome {
  ok: boolean;
  skipped?: boolean;
  latencyMs: number;
  detail: string;
  error?: string;
  gistId?: string;
}

const MAX_SILENT_INTERVAL_MS = 10 * 60_000;
const CLOUD_TIMEOUT_MS = 15_000;

async function fetchWithTimeout(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = CLOUD_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetcher(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function canonicalSnapshotHash(payload: OverviewPayload): string {
  const { generatedAt: _ignored, ...rest } = payload;
  return createHash("sha256").update(JSON.stringify(rest), "utf8").digest("hex").slice(0, 16);
}

export function isCloudConfigured(settings: WidgetSettings, secrets: StoredSecrets, meta: CloudMetaState): boolean {
  if (settings.cloudProvider === "github-gist") {
    return Boolean(secrets.githubToken?.trim());
  }
  const checked = checkCloudUrl(settings.webhookPushUrl);
  return checked.ok && Boolean(meta || settings.webhookPushUrl);
}

export function buildCloudStatus(
  settings: WidgetSettings,
  secrets: StoredSecrets,
  meta: CloudMetaState,
): CloudStatus {
  const effectiveGistId = (settings.gistId || meta.autoGistId || "").trim();
  const gistFileName = (settings.gistFileName || "paseo-usage-snapshot.json").trim();
  const configured =
    settings.cloudProvider === "github-gist"
      ? Boolean(secrets.githubToken?.trim())
      : checkCloudUrl(settings.webhookPushUrl).ok;

  return {
    enabled: settings.cloudEnabled,
    provider: settings.cloudProvider,
    configured,
    gistId: effectiveGistId,
    gistFileName,
    gistRawUrl: effectiveGistId ? `https://api.github.com/gists/${encodeURIComponent(effectiveGistId)}` : "",
    webhookPushUrl: settings.webhookPushUrl.trim(),
    webhookPullUrl: (settings.webhookPullUrl || settings.webhookPushUrl).trim(),
    hasPushToken: Boolean(
      settings.cloudProvider === "github-gist" ? secrets.githubToken?.trim() : secrets.webhookPushToken?.trim(),
    ),
    hasPullToken: Boolean(
      settings.cloudProvider === "github-gist"
        ? secrets.githubToken?.trim()
        : (secrets.webhookPullToken || secrets.webhookPushToken)?.trim(),
    ),
    pushIntervalSec: settings.cloudPushIntervalSec,
    lastPushAt: meta.lastPushAt ?? null,
    lastPushOk: meta.lastPushOk ?? null,
    lastPushError: meta.lastPushError ?? "",
    lastPushHash: meta.lastPushHash ?? "",
  };
}

export class CloudSnapshotPusher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private pushing: Promise<PushOutcome> | null = null;
  private stopped = true;
  private readonly fetcher: typeof fetch;
  private readonly clock: () => number;

  constructor(private readonly deps: CloudPushDeps) {
    this.fetcher = deps.fetcher ?? fetch;
    this.clock = deps.clock ?? Date.now;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.reschedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  reschedule(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.stopped) return;
    const settings = this.deps.getSettings();
    if (!settings.cloudEnabled) return;
    const intervalMs = Math.max(60, Math.min(3600, settings.cloudPushIntervalSec)) * 1000;
    this.timer = setInterval(() => {
      if (!this.stopped && this.deps.getSettings().cloudEnabled) {
        void this.push(false);
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  async push(force = false): Promise<PushOutcome> {
    if (this.pushing) return this.pushing;
    this.pushing = this.doPush(force).finally(() => {
      this.pushing = null;
    });
    return this.pushing;
  }

  private async doPush(force: boolean): Promise<PushOutcome> {
    const start = this.clock();
    const settings = this.deps.getSettings();
    const secrets = this.deps.getSecrets();
    const meta = this.deps.getCloudMeta();

    const sanitized = sanitizeForCloud(this.deps.getOverview());
    const hash = canonicalSnapshotHash(sanitized);
    const lastAtMs = meta.lastPushAt ? Date.parse(meta.lastPushAt) : 0;

    if (!force && meta.lastPushOk && meta.lastPushHash === hash && start - lastAtMs < MAX_SILENT_INTERVAL_MS) {
      return {
        ok: true,
        skipped: true,
        latencyMs: 0,
        detail: "Snapshot unchanged since last push.",
        gistId: (settings.gistId || meta.autoGistId || "").trim() || undefined,
      };
    }

    const bodyText = JSON.stringify(sanitized, null, 2);

    try {
      if (settings.cloudProvider === "github-gist") {
        const token = secrets.githubToken?.trim();
        if (!token) {
          throw new Error("GitHub Personal Access Token (gist scope) is required.");
        }
        const fileName = (settings.gistFileName || "paseo-usage-snapshot.json").trim();
        const existingId = (settings.gistId || meta.autoGistId || "").trim();
        const url = existingId
          ? `https://api.github.com/gists/${encodeURIComponent(existingId)}`
          : "https://api.github.com/gists";
        const response = await fetchWithTimeout(this.fetcher, url, {
          method: existingId ? "PATCH" : "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "paseo-iphone-token-widget",
          },
          body: JSON.stringify({
            description: "Paseo iPhone Token Widget snapshot (desensitized, unlisted secret Gist)",
            public: false,
            files: {
              [fileName]: { content: bodyText },
            },
          }),
        });
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          throw new Error(`GitHub Gist API returned ${response.status}: ${text.slice(0, 140)}`);
        }
        const result = (await response.json()) as { id?: string };
        const finalId = result.id || existingId;
        await this.deps.saveCloudMeta({
          autoGistId: finalId || meta.autoGistId,
          lastPushAt: new Date(this.clock()).toISOString(),
          lastPushOk: true,
          lastPushError: "",
          lastPushHash: hash,
        });
        return {
          ok: true,
          latencyMs: this.clock() - start,
          detail: existingId ? `Updated unlisted secret Gist ${finalId}` : `Created unlisted secret Gist ${finalId}`,
          gistId: finalId,
        };
      }

      // Custom HTTPS Webhook / Worker
      const checked = checkCloudUrl(settings.webhookPushUrl);
      if (!checked.ok) throw new Error(checked.error);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "paseo-iphone-token-widget",
      };
      if (secrets.webhookPushToken?.trim()) {
        headers.Authorization = `Bearer ${secrets.webhookPushToken.trim()}`;
      }
      const response = await fetchWithTimeout(this.fetcher, checked.url, {
        method: settings.webhookMethod,
        headers,
        body: bodyText,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`Webhook returned ${response.status}: ${text.slice(0, 140)}`);
      }
      await this.deps.saveCloudMeta({
        lastPushAt: new Date(this.clock()).toISOString(),
        lastPushOk: true,
        lastPushError: "",
        lastPushHash: hash,
      });
      return {
        ok: true,
        latencyMs: this.clock() - start,
        detail: `Pushed snapshot via ${settings.webhookMethod} (${response.status})`,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await this.deps.saveCloudMeta({
        lastPushAt: new Date(this.clock()).toISOString(),
        lastPushOk: false,
        lastPushError: msg.slice(0, 200),
      });
      return {
        ok: false,
        latencyMs: this.clock() - start,
        detail: "Cloud snapshot push failed",
        error: msg,
      };
    }
  }

  async testPull(): Promise<PushOutcome> {
    const start = this.clock();
    const settings = this.deps.getSettings();
    const secrets = this.deps.getSecrets();
    const meta = this.deps.getCloudMeta();

    try {
      let data: unknown;
      if (settings.cloudProvider === "github-gist") {
        const gistId = (settings.gistId || meta.autoGistId || "").trim();
        const token = secrets.githubToken?.trim();
        if (!gistId) throw new Error("No Gist ID configured yet. Run Push Snapshot once first.");
        if (!token) throw new Error("GitHub Personal Access Token is required to read secret Gist.");
        const fileName = (settings.gistFileName || "paseo-usage-snapshot.json").trim();
        const response = await fetchWithTimeout(
          this.fetcher,
          `https://api.github.com/gists/${encodeURIComponent(gistId)}`,
          {
            method: "GET",
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/vnd.github+json",
              "X-GitHub-Api-Version": "2022-11-28",
              "User-Agent": "paseo-iphone-token-widget",
            },
          },
        );
        if (!response.ok) throw new Error(`GitHub Gist GET returned ${response.status}`);
        const gist = (await response.json()) as {
          files?: Record<string, { content?: string; raw_url?: string }>;
        };
        const fileObj = gist.files?.[fileName];
        if (!fileObj?.content) throw new Error(`File "${fileName}" not found in Gist ${gistId}`);
        data = JSON.parse(fileObj.content);
      } else {
        const pullUrl = (settings.webhookPullUrl || settings.webhookPushUrl).trim();
        const checked = checkCloudUrl(pullUrl);
        if (!checked.ok) throw new Error(checked.error);
        const headers: Record<string, string> = { Accept: "application/json" };
        const token = (secrets.webhookPullToken || secrets.webhookPushToken)?.trim();
        if (token) headers.Authorization = `Bearer ${token}`;
        const response = await fetchWithTimeout(this.fetcher, checked.url, {
          method: "GET",
          headers,
        });
        if (!response.ok) throw new Error(`Webhook GET returned ${response.status}`);
        data = await response.json();
      }

      const parsed = data as { schemaVersion?: number; subscriptions?: unknown[]; generatedAt?: string };
      if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.subscriptions)) {
        throw new Error("Remote JSON does not match Paseo widget schemaVersion 1.");
      }
      return {
        ok: true,
        latencyMs: this.clock() - start,
        detail: `Verified ${parsed.subscriptions.length} card(s), generatedAt=${parsed.generatedAt || "unknown"}`,
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: this.clock() - start,
        detail: "Cloud snapshot pull failed",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
