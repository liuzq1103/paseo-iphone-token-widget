import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DirectHttpController, SERVICE_HEADER, SERVICE_NAME } from "../server/httpServer";
import { ensureState } from "../server/state";
import type { TailscaleDetection } from "../server/tailnet";
import { WidgetSettingsSchema } from "../shared/settings";
import { OverviewPayloadSchema, type OverviewPayload } from "../shared/types";

function makeSampleOverview(): OverviewPayload {
  return {
    schemaVersion: 1,
    source: "paseo",
    generatedAt: "2026-12-06T12:00:00.000Z",
    timezone: "UTC",
    hostLabel: "test-host",
    sources: {
      quotas: { state: "ok", observedAt: "2026-12-06T12:00:00.000Z" },
      today: { state: "ok", observedAt: "2026-12-06T12:00:00.000Z" },
      week: { state: "ok", observedAt: "2026-12-06T12:00:00.000Z" },
    },
    display: {
      subscriptions: ["*"],
      subscriptionHidden: [],
      subscriptionOrder: [],
      widgetMode: "remaining",
      widgetCard: "",
      names: {},
    },
    subscriptions: [
      {
        id: "claude",
        provider: "claude",
        vendor: "Claude",
        label: "Claude",
        account: null,
        plan: "Max",
        status: "available",
        error: null,
        stale: false,
        updatedAt: "2026-12-06T12:00:00.000Z",
        windows: [
          {
            id: "weekly",
            label: "7d",
            remainingPercent: 85,
            usedPercent: 15,
            resetsAt: "2026-12-10T00:00:00.000Z",
          },
        ],
        usage: { today: { totalTokens: 50000, requests: 4 } },
      },
    ],
    usage: { today: null, week: null },
    trend: [],
    rankings: { models: [], providers: [], agents: [] },
  };
}

function rawHttpGet(port: number, reqPath: string, hostHeader: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: reqPath,
        method: "GET",
        headers: { Host: hostHeader },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () =>
          resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("DirectHttpController serves pairing, session exchange, bearer overview, and device revocation", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-http-"));
  const stateFile = path.join(dir, "state.json");
  const state = await ensureState(stateFile);
  const initialCode = state.pairing.code;

  const tailnet: TailscaleDetection = {
    installed: false,
    connected: false,
    ip: "",
    dnsName: "",
    iosPeers: [],
    error: "",
  };

  const settings = {
    ...WidgetSettingsSchema.parse({
      connectionMode: "custom",
      customExternalUrl: "http://127.0.0.1:9999",
    }),
    directPort: 0, // ephemeral OS port
  };

  const controller = new DirectHttpController({
    getSettings: () => settings,
    getState: () => state,
    saveState: async () => {},
    getTailnet: () => tailnet,
    ensureOverview: async () => makeSampleOverview(),
  });

  await controller.syncBinding();
  try {
    const status = controller.status();
    assert.equal(status.running, true);
    assert.ok(status.port > 0);
    const base = `http://127.0.0.1:${status.port}`;
    assert.equal(status.serviceUrl, base);

    // 1. /health returns 200 with service identification
    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean; service: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, SERVICE_NAME);

    // 2. /api/v1/overview without token returns 401 + identifying header
    const unauthRes = await fetch(`${base}/api/v1/overview`);
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get(SERVICE_HEADER), SERVICE_NAME);

    // 3. Invalid Host header is rejected with 403
    const badHost = await rawHttpGet(status.port, "/health", "evil.example.com:8792");
    assert.equal(badHost.status, 403);

    // 4. Pairing HTML page in custom/HTTPS offers UsageWidget.js + SetupUsageWidget link;
    //    LAN mode omits executable JS download link and uses Keychain-only SetupUsageWidget deep link.
    const pairHtmlRes = await fetch(`${base}/p/${encodeURIComponent(initialCode)}`);
    assert.equal(pairHtmlRes.status, 200);
    const pairHtml = await pairHtmlRes.text();
    assert.match(pairHtml, /UsageWidget\.js/);

    settings.connectionMode = "lan";
    const lanPairRes = await fetch(`${base}/p/${encodeURIComponent(initialCode)}`);
    assert.equal(lanPairRes.status, 200);
    const lanPairHtml = await lanPairRes.text();
    assert.match(lanPairHtml, /SetupUsageWidget&amp;pair=/);
    assert.equal(lanPairHtml.includes("/scriptable/UsageWidget.js"), false);
    settings.connectionMode = "custom";

    const pairedScriptRes = await fetch(`${base}/scriptable/UsageWidget.js?code=${encodeURIComponent(initialCode)}`);
    assert.equal(pairedScriptRes.status, 200);
    const pairedScript = await pairedScriptRes.text();
    assert.match(pairedScript, new RegExp(`"code":"${initialCode}"`));

    // 5. POST /api/v1/session exchanges one-time pairing code for bearer token and rotates code
    const sessionRes = await fetch(`${base}/api/v1/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: initialCode, name: "iPhone-Test" }),
    });
    assert.equal(sessionRes.status, 200);
    const sessionJson = (await sessionRes.json()) as { token: string; device: { name: string } };
    assert.ok(sessionJson.token.length >= 32);
    assert.equal(sessionJson.device.name, "iPhone-Test");
    assert.notEqual(state.pairing.code, initialCode);

    // Reusing old pairing code is refused (403)
    const replayRes = await fetch(`${base}/api/v1/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: initialCode, name: "Attacker" }),
    });
    assert.equal(replayRes.status, 403);

    // 6. Authenticated GET /api/v1/overview succeeds with valid schemaVersion 1 JSON
    const overviewRes = await fetch(`${base}/api/v1/overview`, {
      headers: { Authorization: `Bearer ${sessionJson.token}` },
    });
    assert.equal(overviewRes.status, 200);
    const overviewJson = OverviewPayloadSchema.parse(await overviewRes.json());
    assert.equal(overviewJson.subscriptions[0].id, "claude");

    // 7. POST /api/v1/device/forget removes device token cleanly
    const forgetRes = await fetch(`${base}/api/v1/device/forget`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sessionJson.token}` },
    });
    assert.equal(forgetRes.status, 200);
    const forgetJson = (await forgetRes.json()) as { forgotten: boolean };
    assert.equal(forgetJson.forgotten, true);

    const afterForgetRes = await fetch(`${base}/api/v1/overview`, {
      headers: { Authorization: `Bearer ${sessionJson.token}` },
    });
    assert.equal(afterForgetRes.status, 401);
  } finally {
    await controller.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
