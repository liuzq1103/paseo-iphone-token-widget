import assert from "node:assert/strict";
import test from "node:test";
import {
  extractAccountName,
  normalizeCliUsageReports,
  normalizeSdkUsageResponse,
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
