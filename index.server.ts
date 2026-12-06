import type { PaseoApi } from "@getpaseo/client";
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
import { WidgetSettingsSchema, widgetSettings, type WidgetSettings } from "./shared/settings";
import type { WidgetStatusPayload } from "./shared/types";
import { CloudSnapshotPusher, buildCloudStatus } from "./server/cloudPush";
import { UsageCollector, displayFromSettings, orderAllCards } from "./server/collector";
import { DirectHttpController } from "./server/httpServer";
import { renderQrSvg } from "./server/qr";
import { fetchExternalQuotaFeed, fetchZhipuQuota } from "./server/quotas";
import {
  addDevice,
  deleteDevice,
  deviceList,
  ensureState,
  newToken,
  readJsonFile,
  renameDevice,
  resolvePluginDataDir,
  revokeDevice,
  rotatePairing,
  writeAtomicJson,
  type PluginPersistedState,
} from "./server/state";
import { detectTailscale, type TailscaleDetection } from "./server/tailnet";
import { renderSetupUsageWidgetScript } from "./server/templates/setupUsageWidget";
import { renderUsageWidgetScript, type PairedEmbedConfig } from "./server/templates/usageWidget";

const TAILNET_REFRESH_MS = 5 * 60_000;

export default function contribute(server: PluginServerContext) {
  const settingsHandle = server.registerSettings(widgetSettings);
  const dataDir = resolvePluginDataDir();
  const stateFile = path.join(dataDir, "state.json");
  const snapshotFile = path.join(dataDir, "snapshot.json");
  const tokenCacheFile = path.join(dataDir, "token-cache.json");

  let activeSettings: WidgetSettings = WidgetSettingsSchema.parse({});
  let daemonApi: PaseoApi | null = null;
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

  const collector = new UsageCollector({
    snapshotFile,
    tokenCacheFile,
    getPaseoApi: () => daemonApi,
    getSettings: () => activeSettings,
    getSecrets: () => getStateSync().secrets,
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
    ensureOverview: () => collector.ensureFresh(),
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

  const capturePaseo = (paseo: PaseoApi | null | undefined) => {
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
    const extraChanged =
      prev.extraQuotaUrl !== next.values.extraQuotaUrl ||
      prev.zhipuRegion !== next.values.zhipuRegion;
    if (extraChanged) {
      void collector.refresh(false);
    } else if (activeSettings.cloudEnabled) {
      void cloudPusher.push(false);
    }
  });

  const unhookTurn = server.addHook("agent.turn.after", async (_payload, ctx) => {
    capturePaseo(ctx.paseo);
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
        return {
          pairingPayload: "",
          targetLabel: "Configure GitHub Token & push once to generate Gist ID",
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
        targetLabel: "Configure HTTPS Webhook Pull URL in Settings",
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
      await collector.ensureFresh();
      return buildStatusPayload();
    }),
  );

  server.handle(refreshDataRpc, ({ forceQuotas }, ctx) =>
    withPaseo(ctx, async () => {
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
        if (input.extraQuotaToken === null || !input.extraQuotaToken.trim()) {
          delete current.secrets.extraQuotaToken;
        } else {
          current.secrets.extraQuotaToken = input.extraQuotaToken.trim();
        }
      }
      if (input.zhipuApiKey !== undefined) {
        if (input.zhipuApiKey === null || !input.zhipuApiKey.trim()) {
          delete current.secrets.zhipuApiKey;
        } else {
          current.secrets.zhipuApiKey = input.zhipuApiKey.trim();
        }
      }
      await saveState();
      const cloud = buildCloudStatus(activeSettings, current.secrets, current.cloudMeta);
      const extraQuota = collector.extraQuotaStatus();
      return {
        ok: true,
        hasPushToken: cloud.hasPushToken,
        hasPullToken: cloud.hasPullToken,
        hasExtraFeedToken: extraQuota.hasExtraFeedToken,
        hasZhipuKey: extraQuota.hasZhipuKey,
      };
    }),
  );

  server.handle(testConnectionRpc, ({ target }, ctx) =>
    withPaseo(ctx, async () => {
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
        try {
          const cards = await fetchExternalQuotaFeed(
            activeSettings.extraQuotaUrl,
            current.secrets.extraQuotaToken,
          );
          await collector.refresh(false);
          const labels = cards.map((c) => c.label).join(", ");
          return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            detail: cards.length
              ? `Fetched ${cards.length} card(s): ${labels}`
              : "Feed reachable, but returned 0 cards.",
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
      if (target === "zhipu-quota") {
        const startedAt = Date.now();
        const current = getStateSync();
        if (activeSettings.zhipuRegion === "disabled") {
          return {
            ok: false,
            latencyMs: Date.now() - startedAt,
            detail: "Select a Zhipu / Z.ai region first.",
            error: "Zhipu region is disabled.",
          };
        }
        try {
          const card = await fetchZhipuQuota(
            activeSettings.zhipuRegion,
            current.secrets.zhipuApiKey || "",
          );
          await collector.refresh(false);
          return {
            ok: Boolean(card),
            latencyMs: Date.now() - startedAt,
            detail: card
              ? `${card.label}: ${card.windows.map((w) => `${w.label} ${w.remainingPercent ?? "-"}%`).join(" / ")}`
              : "No active quota limits returned.",
            error: card ? undefined : "No quota windows returned by API.",
          };
        } catch (error) {
          return {
            ok: false,
            latencyMs: Date.now() - startedAt,
            detail: "Zhipu quota API check failed.",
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
            detail: `${probeUrl} -> ${json.service || "ok"} (v${json.version || "1.1.0"})`,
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
    unhookTurn();
    collector.stop();
    cloudPusher.stop();
    await httpController.stop();
  };
}
