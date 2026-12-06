import assert from "node:assert/strict";
import test from "node:test";
import { CloudSnapshotPusher } from "../server/cloudPush";
import { sanitizeForCloud } from "../server/collector";
import { WidgetSettingsSchema } from "../shared/settings";
import type { CloudMetaState, StoredSecrets } from "../server/state";
import type { OverviewPayload } from "../shared/types";

function sampleOverview(): OverviewPayload {
  return {
    schemaVersion: 1,
    source: "paseo",
    generatedAt: "2026-12-06T12:00:00.000Z",
    timezone: "UTC",
    hostLabel: "secret-workstation.local",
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
        id: "claude@alice",
        provider: "claude",
        vendor: "Claude",
        label: "Claude · alice",
        account: "alice",
        plan: "Max",
        status: "available",
        error: null,
        stale: false,
        updatedAt: "2026-12-06T11:59:00.000Z",
        windows: [
          {
            id: "weekly",
            label: "7d",
            remainingPercent: 86,
            usedPercent: 14,
            resetsAt: "2026-12-10T00:00:00.000Z",
          },
        ],
        usage: { today: { totalTokens: 125000, requests: 12 } },
      },
    ],
    usage: {
      today: {
        requests: 12,
        errors: 0,
        inputTokens: 100000,
        outputTokens: 25000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 125000,
        cacheHitPercent: 0,
      },
      week: null,
    },
    trend: [],
    rankings: {
      models: [{ id: "m1", label: "claude-sonnet-4-5", totalTokens: 125000, requests: 12 }],
      providers: [{ id: "claude", label: "Claude", totalTokens: 125000, requests: 12 }],
      agents: [{ id: "agent", label: "Claude Code", totalTokens: 125000, requests: 12 }],
    },
  };
}

test("sanitizeForCloud strips hostLabel, account names, custom names, and error details", () => {
  const sanitized = sanitizeForCloud(sampleOverview());
  assert.equal(sanitized.cloudMode, true);
  assert.equal(sanitized.hostLabel, "Paseo");
  assert.equal(sanitized.subscriptions[0].account, null);
  assert.equal(sanitized.subscriptions[0].id, "claude#1");
  assert.equal(sanitized.subscriptions[0].label, "Claude #1");
  assert.equal(sanitized.subscriptions[0].error, null);
  assert.deepEqual(sanitized.display.names, {});
});

test("CloudSnapshotPusher creates Private Gist on POST, skips unchanged payloads, PATCHes on change, and verifies pull", async () => {
  let settings = WidgetSettingsSchema.parse({
    cloudEnabled: true,
    cloudProvider: "github-gist",
  });
  const secrets: StoredSecrets = { githubToken: "ghp_test_token_123" };
  let meta: CloudMetaState = {};
  let overview = sampleOverview();

  const calls: Array<{ url: string; method: string; body?: string }> = [];
  let savedGistContent = "";

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ url, method, body });

    if (url === "https://api.github.com/gists" && method === "POST") {
      const parsed = JSON.parse(body || "{}") as { files: Record<string, { content: string }> };
      savedGistContent = parsed.files["paseo-usage-snapshot.json"].content;
      return new Response(JSON.stringify({ id: "gist_created_1" }), { status: 201 });
    }
    if (url === "https://api.github.com/gists/gist_created_1" && method === "PATCH") {
      const parsed = JSON.parse(body || "{}") as { files: Record<string, { content: string }> };
      savedGistContent = parsed.files["paseo-usage-snapshot.json"].content;
      return new Response(JSON.stringify({ id: "gist_created_1" }), { status: 200 });
    }
    if (url === "https://api.github.com/gists/gist_created_1" && method === "GET") {
      return new Response(
        JSON.stringify({ files: { "paseo-usage-snapshot.json": { content: savedGistContent } } }),
        { status: 200 },
      );
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  let now = 1_700_000_000_000;
  const pusher = new CloudSnapshotPusher({
    getSettings: () => settings,
    getSecrets: () => secrets,
    getCloudMeta: () => meta,
    saveCloudMeta: async (patch) => {
      meta = { ...meta, ...patch };
    },
    getOverview: () => overview,
    fetcher: mockFetch,
    clock: () => now,
  });

  // 1. First push creates a private gist via POST
  const first = await pusher.push(false);
  assert.equal(first.ok, true);
  assert.equal(first.gistId, "gist_created_1");
  assert.equal(meta.autoGistId, "gist_created_1");
  assert.equal(calls[0].method, "POST");
  assert.equal(savedGistContent.includes("secret-workstation.local"), false);

  // 2. Second non-forced push shortly after with same data skips network call
  now += 30_000;
  const skipped = await pusher.push(false);
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);
  assert.equal(calls.length, 1);

  // 3. Data change triggers PATCH to existing gist ID
  overview = {
    ...overview,
    subscriptions: [
      {
        ...overview.subscriptions[0],
        windows: [{ ...overview.subscriptions[0].windows[0], remainingPercent: 72, usedPercent: 28 }],
      },
    ],
  };
  const updated = await pusher.push(false);
  assert.equal(updated.ok, true);
  assert.equal(calls[1].method, "PATCH");

  // 4. testPull verifies remote JSON matches schemaVersion 1
  const pulled = await pusher.testPull();
  assert.equal(pulled.ok, true);
  assert.match(pulled.detail, /Verified 1 card/);
});

test("CloudSnapshotPusher supports custom HTTPS webhook push and pull", async () => {
  const settings = WidgetSettingsSchema.parse({
    cloudEnabled: true,
    cloudProvider: "webhook",
    webhookPushUrl: "https://snapshot.example.com/ingest",
    webhookPullUrl: "https://snapshot.example.com/read",
    webhookMethod: "PUT",
  });
  const secrets: StoredSecrets = {
    webhookPushToken: "push-sec",
    webhookPullToken: "pull-sec",
  };
  let meta: CloudMetaState = {};
  let storedBody = "";

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = init?.headers as Record<string, string> | undefined;
    if (url.endsWith("/ingest")) {
      assert.equal(init?.method, "PUT");
      assert.equal(headers?.Authorization, "Bearer push-sec");
      storedBody = String(init?.body || "");
      return new Response("ok", { status: 200 });
    }
    if (url.endsWith("/read")) {
      assert.equal(init?.method, "GET");
      assert.equal(headers?.Authorization, "Bearer pull-sec");
      return new Response(storedBody, { status: 200 });
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  const pusher = new CloudSnapshotPusher({
    getSettings: () => settings,
    getSecrets: () => secrets,
    getCloudMeta: () => meta,
    saveCloudMeta: async (patch) => {
      meta = { ...meta, ...patch };
    },
    getOverview: sampleOverview,
    fetcher: mockFetch,
  });

  const pushRes = await pusher.push(true);
  assert.equal(pushRes.ok, true);
  const pullRes = await pusher.testPull();
  assert.equal(pullRes.ok, true);
});
