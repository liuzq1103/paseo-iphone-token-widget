import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  UsageCollector,
  orderAllCards,
  sanitizeForCloud,
  selectAndOrderCards,
} from "../server/collector";
import { normalizeExternalQuotaFeed } from "../server/quotas";
import { applyOrderIds, computeDragTargetIndex } from "../shared/drag";
import { WidgetSettingsSchema } from "../shared/settings";
import type { DisplayOptions, OverviewPayload, SubscriptionCard } from "../shared/types";

function card(id: string, provider: string, label: string, account: string | null = null): SubscriptionCard {
  return {
    id,
    provider,
    vendor: label.split(" · ")[0],
    label,
    account,
    plan: "Pro",
    status: "available",
    origin: "paseo",
    error: null,
    stale: false,
    updatedAt: "2026-12-06T12:00:00.000Z",
    windows: [{ id: "w1", label: "5h", remainingPercent: 80, usedPercent: 20, resetsAt: null }],
    usage: null,
  };
}

test("orderAllCards and selectAndOrderCards honor desktop order, hidden list, follow-all, and floor", () => {
  const cards = [
    card("codex", "codex", "Codex"),
    card("antigravity", "antigravity", "Antigravity"),
    card("minimax", "minimax", "MiniMax"),
    card("glm", "glm", "GLM"),
  ];

  const display: DisplayOptions = {
    subscriptions: ["*"],
    subscriptionHidden: ["antigravity"],
    subscriptionOrder: ["glm", "minimax", "antigravity", "codex"],
    widgetMode: "remaining",
    widgetCard: "minimax",
    names: {},
  };

  assert.deepEqual(
    orderAllCards(cards, display).map((c) => c.id),
    ["glm", "minimax", "antigravity", "codex"],
  );
  assert.deepEqual(
    selectAndOrderCards(cards, display).map((c) => c.id),
    ["glm", "minimax", "codex"],
  );

  // Manual pick mode skips newly appeared cards not listed in subscriptions
  const manualDisplay: DisplayOptions = {
    ...display,
    subscriptions: ["glm", "codex"],
    subscriptionHidden: [],
  };
  assert.deepEqual(
    selectAndOrderCards(cards, manualDisplay).map((c) => c.id),
    ["glm", "codex"],
  );

  // Floor keeps at least 1 card even if all are hidden
  const allHidden: DisplayOptions = {
    ...display,
    subscriptionHidden: ["codex", "antigravity", "minimax", "glm"],
  };
  assert.deepEqual(
    selectAndOrderCards(cards, allHidden).map((c) => c.id),
    ["glm"],
  );
});

test("sanitizeForCloud remaps multi-account widgetCard IDs and keeps custom labels", () => {
  const base: OverviewPayload = {
    schemaVersion: 1,
    source: "paseo",
    generatedAt: "2026-12-06T12:00:00.000Z",
    timezone: "UTC",
    hostLabel: "dev-pc",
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
      widgetCard: "codex@beta",
      names: { "codex@beta": "Work Codex" },
    },
    subscriptions: [
      card("codex@alpha", "codex", "Codex · alpha", "alpha"),
      card("codex@beta", "codex", "Work Codex", "beta"),
    ],
    usage: { today: null, week: null },
    trend: [],
    rankings: { models: [], providers: [], agents: [] },
  };

  const out = sanitizeForCloud(base);
  assert.equal(out.subscriptions[0].id, "codex#1");
  assert.equal(out.subscriptions[0].label, "Codex #1");
  assert.equal(out.subscriptions[1].id, "codex#2");
  assert.equal(out.subscriptions[1].label, "Work Codex");
  assert.equal(out.display.widgetCard, "codex#2");
  assert.deepEqual(out.display.names, {});
});

test("UsageCollector merges external quota feed, auto-retries error once, and keeps last good on outage", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-collector-"));
  try {
    const settings = WidgetSettingsSchema.parse({
      extraQuotaUrl: "http://127.0.0.1:3425/v1",
      subscriptionOrder: ["glm", "codex"],
    });
    let failPaseo = false;
    let clockMs = Date.parse("2026-12-06T12:00:00.000Z");

    const collector = new UsageCollector({
      snapshotFile: path.join(dir, "snapshot.json"),
      tokenCacheFile: path.join(dir, "token-cache.json"),
      getPaseoApi: () => null,
      getSettings: () => settings,
      getSecrets: () => ({ extraQuotaToken: "tok-test" }),
      fetchQuotas: async (_api, ts) => {
        if (failPaseo) throw new Error("fetch failed");
        return {
          observedAt: new Date(ts).toISOString(),
          via: "sdk",
          cards: [card("codex", "codex", "Codex")],
        };
      },
      fetchExtraFeed: async (_url, _tok, ts) =>
        normalizeExternalQuotaFeed(
          {
            data: [
              {
                provider: "zhipu",
                name: "Zhipu GLM",
                plan: "max",
                windows: [{ name: "5 hours", used: 12, remaining: 88 }],
              },
            ],
          },
          ts,
        ),
      scanTokens: async (_cache, ts) => ({
        observedAt: new Date(ts).toISOString(),
        timezone: "UTC",
        todayDay: "2026-12-06",
        today: {
          requests: 1,
          errors: 0,
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 120,
          cacheHitPercent: 0,
        },
        week: {
          requests: 1,
          errors: 0,
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 120,
          cacheHitPercent: 0,
        },
        todayByProvider: {},
        trend: [],
        rankings: { models: [], providers: [], agents: [] },
        scannedFiles: 1,
      }),
      clock: () => clockMs,
    });

    await collector.refresh(false);
    const first = collector.projectOverview();
    assert.deepEqual(
      first.subscriptions.map((c) => c.id),
      ["glm", "codex"],
    );
    assert.equal(first.subscriptions[0].windows[0].remainingPercent, 88);

    // Next refresh fails Paseo completely -> cached codex preserved & marked stale, extra feed stays fresh
    failPaseo = true;
    clockMs += 60_000;
    await collector.refresh(false);
    const second = collector.projectOverview();
    assert.equal(second.sources.quotas.state, "stale");
    assert.equal(second.subscriptions.find((c) => c.id === "codex")?.windows[0].remainingPercent, 80);
    assert.equal(second.subscriptions.find((c) => c.id === "codex")?.stale, true);
    assert.equal(second.subscriptions.find((c) => c.id === "glm")?.windows[0].remainingPercent, 88);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("UsageCollector.remerge switches duplicate source preference immediately without refetching", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-collector-remerge-"));
  try {
    let settings = WidgetSettingsSchema.parse({
      extraQuotaUrl: "http://127.0.0.1:3425/v1",
      sourcePreference: {},
    });
    let quotaCalls = 0;
    const collector = new UsageCollector({
      snapshotFile: path.join(dir, "snapshot.json"),
      tokenCacheFile: path.join(dir, "token-cache.json"),
      getPaseoApi: () => null,
      getSettings: () => settings,
      fetchQuotas: async (_api, ts) => {
        quotaCalls += 1;
        return {
          observedAt: new Date(ts).toISOString(),
          via: "sdk",
          cards: [card("codex", "codex", "Codex", "alice")],
        };
      },
      fetchExtraFeed: async (_url, _tok, ts) =>
        normalizeExternalQuotaFeed(
          {
            data: [
              {
                provider: "codex",
                name: "ChatGPT",
                plan: "plus",
                user: "alice@example.com",
                windows: [{ name: "5 hours", remaining: 62 }],
              },
            ],
          },
          ts,
        ),
      scanTokens: async (_cache, ts) => ({
        observedAt: new Date(ts).toISOString(),
        timezone: "UTC",
        todayDay: "2026-12-06",
        today: {
          requests: 0,
          errors: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          cacheHitPercent: null,
        },
        week: {
          requests: 0,
          errors: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          cacheHitPercent: null,
        },
        todayByProvider: {},
        trend: [],
        rankings: { models: [], providers: [], agents: [] },
        scannedFiles: 0,
      }),
    });

    await collector.refresh(false);
    assert.equal(quotaCalls, 1);
    assert.equal(collector.projectOverview().subscriptions.find((c) => c.id === "codex")?.windows[0].remainingPercent, 80);

    settings = { ...settings, sourcePreference: { codex: "extra-feed" } };
    collector.remerge();
    assert.equal(quotaCalls, 1);
    assert.equal(collector.projectOverview().subscriptions.find((c) => c.id === "codex")?.windows[0].remainingPercent, 62);

    settings = { ...settings, sourcePreference: { codex: "both" } };
    collector.remerge();
    assert.equal(quotaCalls, 1);
    assert.equal(collector.projectOverview().subscriptions.find((c) => c.id === "codex")?.windows[0].remainingPercent, 80);
    assert.equal(collector.projectOverview().subscriptions.find((c) => c.id === "codex@extra")?.windows[0].remainingPercent, 62);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("UsageCollector fetches multiple external feeds in parallel, tags sourceName, tracks live activity, and strips local fields from cloud", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-multi-feeds-"));
  try {
    const settings = WidgetSettingsSchema.parse({
      extraQuotaFeeds: [
        { id: "f1", name: "LocalGW", url: "http://127.0.0.1:3425/v1/quotas", enabled: true },
        { id: "f2", name: "BrokenGW", url: "http://127.0.0.1:3426/v1/quotas", enabled: true },
        { id: "f3", name: "PausedGW", url: "http://127.0.0.1:3427/v1/quotas", enabled: false },
      ],
    });
    const nowMs = Date.parse("2026-12-06T12:00:00.000Z");

    const collector = new UsageCollector({
      snapshotFile: path.join(dir, "snapshot.json"),
      tokenCacheFile: path.join(dir, "token-cache.json"),
      getPaseoApi: () => null,
      getSettings: () => settings,
      getSecrets: () => ({ extraQuotaTokens: { f1: "tok-1" } }),
      fetchQuotas: async (_api, ts) => ({
        observedAt: new Date(ts).toISOString(),
        via: "sdk",
        cards: [card("codex", "codex", "Codex")],
      }),
      fetchExtraFeed: async (feedUrl, tok, ts) => {
        if (feedUrl.includes("3426")) throw new Error("ECONNREFUSED");
        assert.equal(tok, "tok-1");
        return normalizeExternalQuotaFeed(
          { data: [{ provider: "zhipu", plan: "max", windows: [{ name: "5 hours", remaining: 92 }] }] },
          ts,
        );
      },
      scanTokens: async (_cache, ts) => ({
        observedAt: new Date(ts).toISOString(),
        timezone: "UTC",
        todayDay: "2026-12-06",
        today: {
          requests: 3,
          errors: 0,
          inputTokens: 1000,
          outputTokens: 200,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 1200,
          cacheHitPercent: 0,
        },
        week: {
          requests: 9,
          errors: 0,
          inputTokens: 4000,
          outputTokens: 800,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 4800,
          cacheHitPercent: 0,
        },
        todayByProvider: { codex: { totalTokens: 1200, requests: 3 } },
        weekByProvider: {
          codex: { totalTokens: 4800, requests: 9 },
          glm: { totalTokens: 900, requests: 2 },
        },
        activityByProvider: {
          glm: { lastActiveAt: "2026-12-06T11:30:00.000Z", lastModel: "glm-5" },
        },
        trend: [],
        rankings: { models: [], providers: [], agents: [] },
        scannedFiles: 1,
      }),
      getLiveActivity: async () => ({
        codex: { runningCount: 1, lastActiveAt: "2026-12-06T11:59:30.000Z", activeModel: "gpt-5.4" },
      }),
      clock: () => nowMs,
    });

    await collector.refresh(false);
    const status = collector.extraQuotaStatus();
    assert.equal(status.extraFeedCount, 1);
    assert.match(status.extraFeedError, /BrokenGW.*ECONNREFUSED/);
    assert.equal(status.feeds.length, 3);
    assert.equal(status.feeds[0].hasToken, true);
    assert.equal(status.feeds[0].count, 1);
    assert.match(status.feeds[1].error, /ECONNREFUSED/);
    assert.equal(status.feeds[2].enabled, false);

    const overview = collector.projectOverview();
    const codexCard = overview.subscriptions.find((c) => c.id === "codex");
    const glmCard = overview.subscriptions.find((c) => c.id === "glm");
    assert.equal(codexCard?.activity?.state, "active");
    assert.equal(codexCard?.activity?.runningCount, 1);
    assert.equal(codexCard?.activity?.activeModel, "gpt-5.4");
    assert.equal(codexCard?.usage?.week?.totalTokens, 4800);

    assert.equal(glmCard?.sourceName, "LocalGW");
    assert.equal(glmCard?.activity?.state, "recent");
    assert.equal(glmCard?.activity?.activeModel, "glm-5");
    assert.equal(glmCard?.usage?.week?.totalTokens, 900);

    const cloud = sanitizeForCloud(overview);
    assert.equal(cloud.subscriptions[0].activity, undefined);
    assert.equal(cloud.subscriptions[0].sourceName, undefined);
    assert.equal(cloud.subscriptions[1].activity, undefined);
    assert.equal(cloud.subscriptions[1].sourceName, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("computeDragTargetIndex and applyOrderIds compute exact reorder targets for variable heights", () => {
  const ids = ["a", "b", "c", "d"];
  const layouts = {
    a: { y: 0, height: 100 },
    b: { y: 110, height: 140 },
    c: { y: 260, height: 90 },
    d: { y: 360, height: 110 },
  };
  assert.equal(computeDragTargetIndex(ids, layouts, 0, 10), 0);
  assert.equal(computeDragTargetIndex(ids, layouts, 0, 150), 1);
  assert.equal(computeDragTargetIndex(ids, layouts, 0, 380), 3);
  assert.equal(computeDragTargetIndex(ids, layouts, 3, -150), 2);
  assert.equal(computeDragTargetIndex(ids, layouts, 3, -450), 0);

  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(
    applyOrderIds(items, ["c", "a", "b"]).map((i) => i.id),
    ["c", "a", "b"],
  );
  assert.deepEqual(
    applyOrderIds([...items, { id: "d" }], ["c", "a"]).map((i) => i.id),
    ["c", "a", "b", "d"],
  );
});
