import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import os from "node:os";
import path from "node:path";
import {
  deviceActionRpc,
  getScriptRpc,
  getStatusRpc,
  refreshDataRpc,
  rotatePairingRpc,
  setSecretsRpc,
  testConnectionRpc,
} from "./shared/rpc";
import {
  WidgetSettingsSchema,
  resolveEffectiveExtraFeeds,
  widgetSettings,
  type WidgetSettings,
} from "./shared/settings";
import type { WidgetStatusPayload } from "./shared/types";
import { CloudSnapshotPusher, buildCloudStatus } from "./server/cloudPush";
import {
  UsageCollector,
  displayFromSettings,
  orderAllCards,
  type LiveProviderActivity,
} from "./server/collector";
import { DirectHttpController } from "./server/httpServer";
import { renderQrSvg } from "./server/qr";
import { fetchExternalQuotaFeed, normalizeProviderFamily, type PaseoServerApi } from "./server/quotas";
import {
  addDevice,
  deleteDevice,
  deviceList,
  ensureState,
  newToken,
  readJsonFile,
  renameDevice,
  resolveFeedToken,
  resolvePluginDataDir,
  revokeDevice,
  rotatePairing,
  writeAtomicJson,
  type PluginPersistedState,
} from "./server/state";
import { detectTailscale, type TailscaleDetection } from "./server/tailnet";
import { renderSetupUsageWidgetScript } from "./server/templates/setupUsageWidget";
import { renderUsageWidgetScript, type PairedEmbedConfig } from "./server/templates/usageWidget";
import { inferProviderFamilyFromModel } from "./server/tokens";

const TAILNET_REFRESH_MS = 5 * 60_000;

export default function contribute(server: PluginServerContext) {
  const settingsHandle = server.registerSettings(widgetSettings);
  const dataDir = resolvePluginDataDir();
  const stateFile = path.join(dataDir, "state.json");
  const snapshotFile = path.join(dataDir, "snapshot.json");
  const tokenCacheFile = path.join(dataDir, "token-cache.json");

  let activeSettings: WidgetSettings = WidgetSettingsSchema.parse({});
  let daemonApi: PaseoServerApi | null = null;
  const activeTurns = new Map<string, { family: string; model: string | null; startedAt: number }>();
  let state: PluginPersistedState | null = null;
  let tailnet: TailscaleDetection = {
    installed: false,
    connected: false,
    ip: "",
    dnsName: "",
    iosPeers: [],
    error: "Detecting Tailscale...",
  };
  let disposed = false;

  const getStateSync = (): PluginPersistedState => {
    if (!state) {
      throw new Error("Plugin state is still initializing");
    }
    return state;
  };

  const saveState = async (): Promise<void> => {
    if (!state) return;
    await writeAtomicJson(stateFile, state);
  };

  const readListenHint = async (): Promise<string> => {
    if (daemonApi) {
      try {
        const cfg = await daemonApi.config.get();
        const listen = (cfg.config as { daemon?: { listen?: unknown } })?.daemon?.listen;
        if (typeof listen === "string") return listen;
      } catch {}
    }
    const paseoHome = process.env.PASEO_HOME?.trim() || path.join(os.homedir(), ".paseo");
    const diskCfg = await readJsonFile<{ daemon?: { listen?: string } }>(path.join(paseoHome, "config.json"));
    return typeof diskCfg?.daemon?.listen === "string" ? diskCfg.daemon.listen : "";
  };

  const syncLatestSettings = async () => {
    try {
      const latest = await settingsHandle.read();
      if (latest.status === "ready") {
        const prefChanged =
          JSON.stringify(activeSettings.sourcePreference) !==
          JSON.stringify(latest.values.sourcePreference);
        activeSettings = latest.values;
        if (prefChanged) {
          collector.remerge();
        }
      }
    } catch {
      // Keep activeSettings fallback on read failure
    }
  };

  const resolveAgentFamily = (provider: string, model: string | null): string => {
    const cleanModel = (model || "").trim();
    if (cleanModel) {
      const fromModel = inferProviderFamilyFromModel(cleanModel, "");
      if (fromModel) return fromModel;
    }
    return normalizeProviderFamily(provider || "custom").family;
  };

  const readLiveAgentActivity = async (): Promise<Record<string, LiveProviderActivity>> => {
    const now = Date.now();
    for (const [id, entry] of activeTurns.entries()) {
      if (now - entry.startedAt > 30 * 60_000) {
        activeTurns.delete(id);
      }
    }

    const byFamily = new Map<string, { runningCount: number; lastMs: number; model: string | null }>();
    const bump = (family: string, running: boolean, tsMs: number, model: string | null) => {
      const cur = byFamily.get(family) || { runningCount: 0, lastMs: 0, model: null };
      if (running) cur.runningCount += 1;
      if (tsMs > cur.lastMs) {
        cur.lastMs = tsMs;
        if (model) cur.model = model;
      } else if (running && model && !cur.model) {
        cur.model = model;
      }
      byFamily.set(family, cur);
    };

    if (daemonApi?.agents?.list) {
      try {
        const res = await daemonApi.agents.list({ scope: "active" });
        for (const row of res.entries || []) {
          const agent = row.agent;
          if (!agent) continue;
          const model = agent.model || null;
          const family = resolveAgentFamily(agent.provider, model);
          const running = agent.status === "running" || agent.status === "initializing";
          const tsMs = Math.max(
            Date.parse(agent.updatedAt || "") || 0,
            Date.parse(agent.lastUserMessageAt || "") || 0,
            Date.parse(agent.activeTurn?.startedAt || "") || 0,
          );
          bump(family, running, tsMs, model);
          if (running && agent.id) {
            activeTurns.set(agent.id, { family, model, startedAt: tsMs || now });
          } else if (agent.id && agent.status && !running) {
            activeTurns.delete(agent.id);
          }
        }
      } catch {
        // Ignore transient daemon list failure and fall back to hook state
      }
    }

    for (const entry of activeTurns.values()) {
      const cur = byFamily.get(entry.family);
      if (!cur || cur.runningCount === 0) {
        bump(entry.family, true, entry.startedAt, entry.model);
      }
    }

    const out: Record<string, LiveProviderActivity> = {};
    for (const [family, info] of byFamily.entries()) {
      out[family] = {
        runningCount: info.runningCount,
        lastActiveAt: info.lastMs > 0 ? new Date(info.lastMs).toISOString() : null,
        activeModel: info.model,
      };
    }
    return out;
  };

  const collector = new UsageCollector({
    snapshotFile,
    tokenCacheFile,
    getPaseoApi: () => daemonApi,
    getSettings: () => activeSettings,
    getSecrets: () => getStateSync().secrets,
    getLiveActivity: readLiveAgentActivity,
    onUpdated: () => {
      if (activeSettings.cloudEnabled) {
        void cloudPusher.push(false);
      }
    },
  });

  const httpController = new DirectHttpController({
    getSettings: () => activeSettings,
    getState: getStateSync,
    saveState,
    getTailnet: () => tailnet,
    ensureOverview: async () => {
      await syncLatestSettings();
      return collector.ensureFresh();
    },
  });

  const cloudPusher = new CloudSnapshotPusher({
    getSettings: () => activeSettings,
    getSecrets: () => getStateSync().secrets,
    getCloudMeta: () => getStateSync().cloudMeta,
    saveCloudMeta: async (patch) => {
      const current = getStateSync();
      current.cloudMeta = { ...current.cloudMeta, ...patch };
      await saveState();
    },
    getOverview: () => collector.projectOverview(),
  });

  const capturePaseo = (paseo: PaseoServerApi | null | undefined) => {
    if (paseo && !daemonApi) {
      daemonApi = paseo;
    }
  };

  const refreshTailnet = async () => {
    const hint = await readListenHint();
    const detected = await detectTailscale(hint);
    if (disposed) return;
    tailnet = detected;
    await httpController.syncBinding();
  };

  const initPromise = (async () => {
    state = await ensureState(stateFile);
    try {
      const s = await settingsHandle.read();
      if (s.status === "ready") activeSettings = s.values;
    } catch {}
    await collector.load();
    if (disposed) return;
    await refreshTailnet();
    if (disposed) return;
    collector.start();
    cloudPusher.start();
    void collector.refresh(false);
  })().catch((error) => {
    console.error("[iphone-token-widget] initialization failed:", error);
  });

  const unsubSettings = settingsHandle.subscribe((next) => {
    if (next.status !== "ready" || disposed) return;
    const prev = activeSettings;
    activeSettings = next.values;
    collector.reschedule();
    cloudPusher.reschedule();
    void httpController.syncBinding();
    const prefChanged =
      JSON.stringify(prev.sourcePreference) !== JSON.stringify(next.values.sourcePreference);
    if (prefChanged) {
      collector.remerge();
    }
    const extraChanged =
      prev.extraQuotaUrl !== next.values.extraQuotaUrl ||
      JSON.stringify(prev.extraQuotaFeeds) !== JSON.stringify(next.values.extraQuotaFeeds);
    if (extraChanged) {
      void collector.refresh(false);
    } else if (activeSettings.cloudEnabled) {
      void cloudPusher.push(false);
    }
  });

  const unhookTurnBefore = server.addHook("agent.turn.before", async (payload, ctx) => {
    capturePaseo(ctx.paseo);
    const family = normalizeProviderFamily(payload.agent.provider || "custom").family;
    activeTurns.set(payload.agent.id, { family, model: null, startedAt: Date.now() });
  });

  const unhookTurn = server.addHook("agent.turn.after", async (payload, ctx) => {
    capturePaseo(ctx.paseo);
    activeTurns.delete(payload.agent.id);
  });

  const unhookClose = server.addHook("agent.close.after", async (payload) => {
    activeTurns.delete(payload.agent.id);
  });

  const unhookArchive = server.addHook("agent.archive.after", async (payload) => {
    activeTurns.delete(payload.agent.id);
  });

  const tailnetTimer = setInterval(() => {
    if (!disposed) void refreshTailnet();
  }, TAILNET_REFRESH_MS);
  tailnetTimer.unref?.();

  const buildCloudQrPayload = (): {
    pairingPayload: string;
    targetLabel: string;
    containsSecret: boolean;
  } => {
    const current = getStateSync();
    const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);
    if (cloud.provider === "github-gist") {
      if (!cloud.gistId || !current.secrets.githubToken) {
        const missing: string[] = [];
        if (!current.secrets.githubToken) missing.push("在「插件设置」填入 GitHub Token");
        if (!cloud.gistId) missing.push("点击下方「立即推送快照」自动创建 Gist ID");
        return {
          pairingPayload: "",
          targetLabel: missing.join("，再") || "配置云端快照",
          containsSecret: false,
        };
      }
      const cfg: PairedEmbedConfig = {
        mode: "gist",
        gistId: cloud.gistId,
        fileName: cloud.gistFileName,
        token: current.secrets.githubToken,
      };
      const encoded = Buffer.from(JSON.stringify(cfg), "utf8").toString("base64url");
      return {
        pairingPayload: `scriptable:///run?scriptName=SetupUsageWidget&cfg=${encoded}`,
        targetLabel: `GitHub Secret Gist (unlisted: ${cloud.gistId})`,
        containsSecret: true,
      };
    }

    const pullUrl = cloud.webhookPullUrl || cloud.webhookPushUrl;
    if (!pullUrl) {
      return {
        pairingPayload: "",
        targetLabel: "请在上方填写并保存 HTTPS Webhook Push / Pull URL",
        containsSecret: false,
      };
    }
    const token = (current.secrets.webhookPullToken || current.secrets.webhookPushToken || "").trim();
    const cfg: PairedEmbedConfig = {
      mode: "webhook",
      pullUrl,
      token,
    };
    const encoded = Buffer.from(JSON.stringify(cfg), "utf8").toString("base64url");
    return {
      pairingPayload: `scriptable:///run?scriptName=SetupUsageWidget&cfg=${encoded}`,
      targetLabel: pullUrl,
      containsSecret: Boolean(token),
    };
  };

  const buildStatusPayload = async (): Promise<WidgetStatusPayload> => {
    await initPromise;
    const current = getStateSync();
    const direct = httpController.status();
    const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);

    let pairingPayload = "";
    let qrTargetLabel = "";
    let qrContainsSecret = false;

    if (activeSettings.connectionMode === "cloud") {
      const cloudQr = buildCloudQrPayload();
      pairingPayload = cloudQr.pairingPayload;
      qrTargetLabel = cloudQr.targetLabel;
      qrContainsSecret = cloudQr.containsSecret;
    } else {
      pairingPayload = direct.pairingUrl;
      qrTargetLabel = direct.pairingUrl || direct.error || "Direct listener not ready";
      qrContainsSecret = false;
    }

    const overview = collector.projectOverview();
    const allOrdered = orderAllCards(
      collector.allSubscriptions(),
      displayFromSettings(activeSettings),
    );
    return {
      overview,
      allSubscriptions: allOrdered,
      shownIds: overview.subscriptions.map((card) => card.id),
      direct,
      cloud,
      extraQuota: collector.extraQuotaStatus(),
      devices: deviceList(current),
      qrSvg: pairingPayload ? renderQrSvg(pairingPayload) : "",
      qrTargetLabel,
      qrContainsSecret,
      pairingPayload,
    };
  };

  const withPaseo = async <T>(
    ctx: PluginHandlerContext,
    fn: () => Promise<T>,
  ): Promise<T> => {
    capturePaseo(ctx.paseo);
    await initPromise;
    return fn();
  };

  server.handle(getStatusRpc, (_input, ctx) =>
    withPaseo(ctx, async () => {
      await syncLatestSettings();
      await collector.ensureFresh();
      return buildStatusPayload();
    }),
  );

  server.handle(refreshDataRpc, ({ forceQuotas }, ctx) =>
    withPaseo(ctx, async () => {
      await syncLatestSettings();
      await refreshTailnet();
      await collector.refresh(Boolean(forceQuotas));
      return buildStatusPayload();
    }),
  );

  server.handle(rotatePairingRpc, (_input, ctx) =>
    withPaseo(ctx, async () => {
      const current = getStateSync();
      rotatePairing(current);
      httpController.resetPairingBudget();
      await saveState();
      return buildStatusPayload();
    }),
  );

  server.handle(deviceActionRpc, (input, ctx) =>
    withPaseo(ctx, async () => {
      const current = getStateSync();
      if (input.action === "create") {
        const token = newToken();
        addDevice(current, { name: input.name || "iPhone", token });
        await saveState();
        return { devices: deviceList(current), createdToken: token };
      }
      if (!input.id) throw new Error("Device id is required.");
      if (input.action === "delete") {
        const found = current.devices.find((d) => d.id === input.id);
        if (!found) throw new Error("Device not found.");
        if (!found.revokedAt) throw new Error("Revoke device before deleting.");
        deleteDevice(current, input.id);
      } else if (input.action === "revoke") {
        if (!revokeDevice(current, input.id)) throw new Error("Device not found.");
      } else if (input.action === "rename") {
        if (!renameDevice(current, input.id, input.name || "iPhone")) throw new Error("Device not found.");
      }
      await saveState();
      return { devices: deviceList(current) };
    }),
  );

  server.handle(setSecretsRpc, (input, ctx) =>
    withPaseo(ctx, async () => {
      const current = getStateSync();
      if (input.githubToken !== undefined) {
        if (input.githubToken === null || !input.githubToken.trim()) delete current.secrets.githubToken;
        else current.secrets.githubToken = input.githubToken.trim();
      }
      if (input.webhookPushToken !== undefined) {
        if (input.webhookPushToken === null || !input.webhookPushToken.trim()) {
          delete current.secrets.webhookPushToken;
        } else {
          current.secrets.webhookPushToken = input.webhookPushToken.trim();
        }
      }
      if (input.webhookPullToken !== undefined) {
        if (input.webhookPullToken === null || !input.webhookPullToken.trim()) {
          delete current.secrets.webhookPullToken;
        } else {
          current.secrets.webhookPullToken = input.webhookPullToken.trim();
        }
      }
      if (input.extraQuotaToken !== undefined) {
        if (input.extraQuotaFeedId) {
          current.secrets.extraQuotaTokens = { ...(current.secrets.extraQuotaTokens || {}) };
          if (input.extraQuotaToken === null || !input.extraQuotaToken.trim()) {
            delete current.secrets.extraQuotaTokens[input.extraQuotaFeedId];
            if (input.extraQuotaFeedId === "legacy") delete current.secrets.extraQuotaToken;
          } else {
            const cleaned = input.extraQuotaToken.trim();
            current.secrets.extraQuotaTokens[input.extraQuotaFeedId] = cleaned;
            if (input.extraQuotaFeedId === "legacy") current.secrets.extraQuotaToken = cleaned;
          }
        } else if (input.extraQuotaToken === null || !input.extraQuotaToken.trim()) {
          delete current.secrets.extraQuotaToken;
        } else {
          current.secrets.extraQuotaToken = input.extraQuotaToken.trim();
        }
      }
      if (input.removeExtraQuotaFeedId && current.secrets.extraQuotaTokens) {
        delete current.secrets.extraQuotaTokens[input.removeExtraQuotaFeedId];
        if (input.removeExtraQuotaFeedId === "legacy") delete current.secrets.extraQuotaToken;
      }
      await saveState();
      const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);
      const extraQuota = collector.extraQuotaStatus();
      return {
        ok: true,
        hasPushToken: cloud.hasPushToken,
        hasPullToken: cloud.hasPullToken,
        hasExtraFeedToken: extraQuota.hasExtraFeedToken,
        feedTokenIds: Object.keys(current.secrets.extraQuotaTokens || {}),
      };
    }),
  );

  server.handle(testConnectionRpc, ({ target, feedId }, ctx) =>
    withPaseo(ctx, async () => {
      await syncLatestSettings();
      if (target === "cloud-push") {
        await collector.refresh(false);
        return cloudPusher.push(true);
      }
      if (target === "cloud-pull") {
        return cloudPusher.testPull();
      }
      if (target === "extra-quota") {
        const startedAt = Date.now();
        const current = getStateSync();
        const feeds = resolveEffectiveExtraFeeds(activeSettings);
        try {
          if (feedId) {
            const feed = feeds.find((f) => f.id === feedId);
            if (!feed || !feed.url.trim()) {
              return {
                ok: false,
                latencyMs: Date.now() - startedAt,
                detail: "External quota feed URL is empty.",
                error: "Please enter a valid URL before testing.",
              };
            }
            const token = resolveFeedToken(current.secrets, feed.id, feeds.length === 1);
            const cards = await fetchExternalQuotaFeed(feed.url, token);
            await collector.refresh(false);
            const labels = cards.map((c) => c.label).join(", ");
            const prefix = feed.name.trim() ? `${feed.name.trim()}: ` : "";
            return {
              ok: true,
              latencyMs: Date.now() - startedAt,
              detail: cards.length
                ? `${prefix}Fetched ${cards.length} card(s): ${labels}`
                : `${prefix}Feed reachable, but returned 0 cards.`,
            };
          }

          const enabledFeeds = feeds.filter((f) => f.enabled && f.url.trim());
          if (enabledFeeds.length === 0) {
            return {
              ok: false,
              latencyMs: Date.now() - startedAt,
              detail: "No enabled external quota feeds configured.",
              error: "Add and enable at least one feed URL.",
            };
          }
          const fetched = await Promise.all(
            enabledFeeds.map(async (feed) => {
              const token = resolveFeedToken(current.secrets, feed.id, feeds.length === 1);
              return fetchExternalQuotaFeed(feed.url, token);
            }),
          );
          await collector.refresh(false);
          const all = fetched.flat();
          const labels = all.map((c) => c.label).join(", ");
          return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            detail: all.length
              ? `Fetched ${all.length} card(s) across ${enabledFeeds.length} source(s): ${labels}`
              : "Feeds reachable, but returned 0 cards.",
          };
        } catch (error) {
          return {
            ok: false,
            latencyMs: Date.now() - startedAt,
            detail: "External quota feed check failed.",
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
      // target === "direct"
      const startedAt = Date.now();
      const status = httpController.status();
      if (!status.running || !status.listenHost || !status.port) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          detail: "Direct HTTP listener is not running.",
          error: status.error || "Check Tailscale or LAN configuration.",
        };
      }
      const probeHost = status.listenHost.includes(":") ? `[${status.listenHost}]` : status.listenHost;
      const probeUrl = `http://${probeHost}:${status.port}/health`;
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 5_000);
        try {
          const res = await fetch(probeUrl, { signal: ac.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = (await res.json()) as { service?: string; version?: string };
          return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            detail: `${probeUrl} -> ${json.service || "ok"} (v${json.version || "1.5.1"})`,
          };
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          detail: `Probe failed at ${probeUrl}`,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );

  server.handle(getScriptRpc, ({ kind, embedConfig }, ctx) =>
    withPaseo(ctx, async () => {
      const current = getStateSync();
      const direct = httpController.status();
      if (kind === "setup") {
        return {
          filename: "SetupUsageWidget.js",
          content: renderSetupUsageWidgetScript(direct.port || activeSettings.directPort),
          containsSecret: false,
        };
      }

      if (!embedConfig) {
        return {
          filename: "UsageWidget.js",
          content: renderUsageWidgetScript(null),
          containsSecret: false,
        };
      }

      if (activeSettings.connectionMode === "cloud") {
        const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);
        if (cloud.provider === "github-gist" && cloud.gistId && current.secrets.githubToken) {
          return {
            filename: "UsageWidget.js",
            content: renderUsageWidgetScript({
              mode: "gist",
              gistId: cloud.gistId,
              fileName: cloud.gistFileName,
              token: current.secrets.githubToken,
            }),
            containsSecret: true,
          };
        }
        const pullUrl = cloud.webhookPullUrl || cloud.webhookPushUrl;
        if (cloud.provider === "webhook" && pullUrl) {
          const token = (current.secrets.webhookPullToken || current.secrets.webhookPushToken || "").trim();
          return {
            filename: "UsageWidget.js",
            content: renderUsageWidgetScript({
              mode: "webhook",
              pullUrl,
              token,
            }),
            containsSecret: Boolean(token),
          };
        }
        return {
          filename: "UsageWidget.js",
          content: renderUsageWidgetScript(null),
          containsSecret: false,
        };
      }

      const paired: PairedEmbedConfig | null =
        direct.serviceUrl && current.pairing.code
          ? { mode: "direct", baseURL: direct.serviceUrl, code: current.pairing.code }
          : null;
      return {
        filename: "UsageWidget.js",
        content: renderUsageWidgetScript(paired),
        containsSecret: false,
      };
    }),
  );

  return async () => {
    disposed = true;
    clearInterval(tailnetTimer);
    unsubSettings();
    unhookTurnBefore();
    unhookTurn();
    unhookClose();
    unhookArchive();
    collector.stop();
    cloudPusher.stop();
    await httpController.stop();
  };
}
