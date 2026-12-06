import assert from "node:assert/strict";
import test from "node:test";
import {
  extractAccountName,
  mergeQuotaCards,
  normalizeCliUsageReports,
  normalizeExternalQuotaFeed,
  normalizeSdkUsageResponse,
  normalizeZhipuQuotaResponse,
} from "../server/quotas";

test("extractAccountName strips @domain and sanitizes account labels", () => {
  assert.equal(extractAccountName("alice.dev@example.com"), "alice.dev");
  assert.equal(extractAccountName("  work_acct "), "work_acct");
  assert.equal(extractAccountName("   "), null);
  assert.equal(extractAccountName("@example.com"), null);
});

test("normalizeSdkUsageResponse computes percentages, sorts windows/cards, and strips emails", () => {
  const nowMs = Date.parse("2026-12-06T08:00:00.000Z");
  const result = normalizeSdkUsageResponse(
    {
      fetchedAt: "2026-12-06T07:59:30.000Z",
      providers: [
        {
          providerId: "antigravity",
          displayName: "Antigravity (user.one@gmail.com)",
          status: "available",
          planLabel: "Pro",
          fetchedAt: "2026-12-06T07:59:30.000Z",
          windows: [
            {
              id: "weekly",
              label: "Weekly Quota",
              remainingPct: 80,
              durationSeconds: 604800,
              resetsAt: "2026-12-10T00:00:00.000Z",
            },
            {
              id: "interval",
              label: "Claude and GPT · Interval",
              usedPct: 25,
              durationSeconds: 18000,
              resetsAt: "2026-12-06T12:00:00.000Z",
            },
          ],
        },
        {
          providerId: "claude",
          displayName: "Claude",
          status: "available",
          planLabel: "Max",
          windows: [
            {
              id: "session",
              label: "5-hour window",
              remainingPct: 91.4,
              durationSeconds: 18000,
              resetsAt: "2026-12-06T11:00:00.000Z",
            },
          ],
        },
      ],
    },
    nowMs,
  );

  assert.equal(result.via, "sdk");
  assert.equal(result.cards.length, 2);
  // Claude comes before Antigravity per FAMILY_ORDER
  assert.equal(result.cards[0].id, "claude");
  assert.equal(result.cards[0].windows[0].usedPercent, 8.6);

  const ag = result.cards[1];
  assert.equal(ag.id, "antigravity");
  assert.equal(ag.account, "user.one");
  // "3P 5h" (score ~205) sorts before "7d" (score ~168) or after? Wait: 7d score is 168, 3P score is 200+5=205!
  // Let's assert exact sorted labels:
  assert.deepEqual(
    ag.windows.map((w) => w.label),
    ["7d", "3P 5h"],
  );
  assert.equal(ag.windows[1].remainingPercent, 75);
  assert.equal(ag.windows[1].usedPercent, 25);
});

test("normalizeCliUsageReports disambiguates multi-account cards and marks expired windows", () => {
  const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
  const result = normalizeCliUsageReports(
    [
      {
        id: "better-paseo-antigravity:a@example.com",
        sourceId: "better-paseo-antigravity",
        sourceLabel: "Antigravity",
        account: { label: "alpha@example.com" },
        successfulAt: "2026-12-06T11:58:00.000Z",
        report: {
          status: "available",
          planLabel: "Ultra",
          windows: [
            {
              id: "flash",
              label: "Gemini · Quota",
              remainingPct: 95,
              resetsAt: "2026-12-06T11:30:00.000Z", // expired relative to nowMs
            },
          ],
        },
      },
      {
        id: "better-paseo-antigravity:b@example.com",
        sourceId: "better-paseo-antigravity",
        sourceLabel: "Antigravity",
        account: { label: "beta@example.com" },
        successfulAt: "2026-12-06T11:59:00.000Z",
        report: {
          status: "available",
          planLabel: "Free",
          windows: [{ id: "flash", label: "5h", usedPct: 40 }],
        },
      },
    ],
    nowMs,
  );

  assert.equal(result.via, "cli");
  assert.equal(result.cards.length, 2);
  assert.equal(result.cards[0].id, "antigravity@alpha");
  assert.equal(result.cards[0].label, "Antigravity · alpha");
  assert.equal(result.cards[0].windows[0].expired, true);
  assert.equal(result.cards[1].id, "antigravity@beta");
  assert.equal(result.cards[1].windows[0].remainingPercent, 60);
});

test("normalizeExternalQuotaFeed parses generic gateway quota lists and strips emails", () => {
  const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
  const cards = normalizeExternalQuotaFeed(
    {
      data: [
        {
          provider: "codex",
          name: "ChatGPT",
          plan: "plus",
          user: "second.acct@example.com",
          readAt: "2026-12-06T11:58:00.000Z",
          windows: [
            { name: "5 hours", used: 20, remaining: 80, resetsAt: "2026-12-06T15:00:00.000Z" },
            { name: "7 days", used: 45, remaining: 55, resetsAt: "2026-12-10T15:00:00.000Z" },
          ],
        },
        {
          provider: "zhipu",
          name: "Zhipu GLM",
          plan: "max",
          readAt: "2026-12-06T11:59:00.000Z",
          windows: [
            { name: "5 hours", used: 10, remaining: 90, resetsAt: "2026-12-06T17:00:00.000Z" },
          ],
        },
      ],
    },
    nowMs,
  );

  assert.equal(cards.length, 2);
  assert.equal(cards[0].id, "codex");
  assert.equal(cards[0].account, "second.acct");
  assert.equal(cards[0].origin, "extra-feed");
  assert.deepEqual(
    cards[0].windows.map((w) => w.label),
    ["5h", "7d"],
  );
  assert.equal(cards[1].id, "glm");
  assert.equal(cards[1].windows[0].remainingPercent, 90);
});

test("normalizeZhipuQuotaResponse maps BigModel token and MCP windows", () => {
  const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
  const card = normalizeZhipuQuotaResponse(
    {
      data: {
        limits: [
          { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 18, nextResetTime: nowMs + 3600_000 },
          { type: "TOKENS_LIMIT", unit: 6, number: 7, percentage: 64, nextResetTime: nowMs + 86_400_000 },
          { type: "TIME_LIMIT", unit: 5, number: 1, percentage: 2 },
        ],
      },
    },
    nowMs,
  );
  assert.ok(card);
  assert.equal(card.id, "glm");
  assert.equal(card.origin, "zhipu");
  assert.deepEqual(
    card.windows.map((w) => [w.label, w.remainingPercent]),
    [
      ["5h", 82],
      ["MCP", 98],
      ["7d", 36],
    ],
  );
});

test("mergeQuotaCards rescues failed Paseo cards, appends extra accounts/vendors, and keeps last good on error", () => {
  const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
  const primary = normalizeCliUsageReports(
    [
      {
        id: "codex:1",
        sourceId: "codex",
        sourceLabel: "Codex",
        account: { label: "first@example.com" },
        report: { status: "error", error: "fetch failed" },
      },
      {
        id: "minimax:default",
        sourceId: "minimax",
        sourceLabel: "MiniMax",
        report: {
          status: "error",
          error: "fetch failed",
        },
      },
    ],
    nowMs,
  ).cards;

  const extras = normalizeExternalQuotaFeed(
    [
      {
        provider: "codex",
        plan: "plus",
        user: "first@example.com",
        windows: [{ name: "5 hours", remaining: 60 }],
      },
      {
        provider: "codex",
        plan: "plus",
        user: "second@example.com",
        windows: [{ name: "5 hours", remaining: 88 }],
      },
      {
        provider: "zhipu",
        plan: "max",
        windows: [{ name: "5 hours", remaining: 95 }],
      },
    ],
    nowMs,
  );

  const previous = normalizeCliUsageReports(
    [
      {
        id: "minimax:default",
        sourceId: "minimax",
        sourceLabel: "MiniMax",
        successfulAt: "2026-12-06T11:45:00.000Z",
        report: {
          status: "available",
          windows: [{ id: "5h", label: "5h", remainingPct: 77 }],
        },
      },
    ],
    nowMs - 60_000,
  ).cards;

  const merged = mergeQuotaCards(primary, extras, previous, nowMs);
  // Expect codex (rescued via extra-feed), codex@second (added), minimax (last good preserved), glm (added)
  const byId = new Map(merged.map((c) => [c.id, c]));

  assert.equal(byId.get("codex")?.status, "available");
  assert.equal(byId.get("codex")?.origin, "extra-feed");
  assert.equal(byId.get("codex")?.windows[0].remainingPercent, 60);

  assert.equal(byId.get("codex@second")?.windows[0].remainingPercent, 88);
  assert.equal(byId.get("glm")?.windows[0].remainingPercent, 95);

  const mini = byId.get("minimax");
  assert.ok(mini);
  assert.equal(mini.stale, true);
  assert.equal(mini.error, "fetch failed");
  assert.equal(mini.windows[0].remainingPercent, 77);
});

test("normalizes multi-vendor Paseo UsageSource plugins (Chinese windows, multi-account, total card, same-account rescue)", () => {
  const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
  const result = normalizeCliUsageReports(
    [
      // Failing built-in Codex card for alice
      {
        id: "codex:builtin",
        sourceId: "codex",
        sourceLabel: "Codex",
        account: { label: "alice@example.com" },
        report: { status: "error", error: "fetch failed" },
      },
      // Multi-vendor gateway UsageSource reporting GLM, alice Codex (healthy), bob Codex, and aggregate total
      {
        id: "router:glm",
        sourceId: "router",
        sourceLabel: "Router",
        account: { label: "Zhipu GLM" },
        successfulAt: "2026-12-06T11:59:00.000Z",
        report: {
          status: "available",
          planLabel: "max",
          windows: [
            { id: "w1", label: "5 小时", usedPct: 10 },
            { id: "w2", label: "7 天", usedPct: 25 },
          ],
        },
      },
      {
        id: "router:alice",
        sourceId: "router",
        sourceLabel: "Router",
        account: { label: "ChatGPT · alice@example.com" },
        successfulAt: "2026-12-06T11:59:00.000Z",
        report: {
          status: "available",
          planLabel: "Plus",
          windows: [
            { id: "w1", label: "5 小时 · Plus", usedPct: 20 },
            { id: "w2", label: "每周 · Plus", usedPct: 40 },
          ],
        },
      },
      {
        id: "router:bob",
        sourceId: "router",
        sourceLabel: "Router",
        account: { label: "ChatGPT · bob@example.com" },
        successfulAt: "2026-12-06T11:59:00.000Z",
        report: {
          status: "available",
          planLabel: "Plus",
          windows: [{ id: "w1", label: "5 小时", usedPct: 5 }],
        },
      },
      {
        id: "router:total",
        sourceId: "router",
        sourceLabel: "Router",
        account: { label: "ChatGPT · 总额度" },
        successfulAt: "2026-12-06T11:59:00.000Z",
        report: {
          status: "available",
          windows: [{ id: "w1", label: "5 小时 · Plus", usedPct: 12 }],
        },
      },
    ],
    nowMs,
  );

  const byId = new Map(result.cards.map((c) => [c.id, c]));
  // Built-in failing alice Codex was rescued by healthy Router alice card (not duplicated)
  assert.equal(byId.get("codex@alice")?.status, "available");
  assert.deepEqual(
    byId.get("codex@alice")?.windows.map((w) => [w.label, w.remainingPercent]),
    [
      ["5h", 80],
      ["7d", 60],
    ],
  );
  assert.equal(byId.get("codex@bob")?.windows[0].remainingPercent, 95);
  assert.equal(byId.get("codex@total")?.label, "Codex · 总额度");
  assert.equal(byId.get("codex@total")?.windows[0].label, "5h");
  assert.equal(byId.get("glm")?.label, "GLM");
  assert.deepEqual(
    byId.get("glm")?.windows.map((w) => [w.label, w.remainingPercent]),
    [
      ["5h", 90],
      ["7d", 75],
    ],
  );
});
