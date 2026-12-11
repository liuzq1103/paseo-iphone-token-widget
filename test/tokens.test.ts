import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  parseAntigravityDb,
  parseClaudeJsonlFile,
  parseCodexJsonlFile,
  parsePiJsonlFile,
  scanLocalTokens,
} from "../server/tokens";

test("parseClaudeJsonlFile deduplicates streamed chunks and skips <synthetic> records", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-tok-claude-"));
  try {
    const file = path.join(dir, "session.jsonl");
    const lines = [
      JSON.stringify({
        type: "assistant",
        requestId: "req-1",
        timestamp: "2026-12-06T08:00:00.000Z",
        message: {
          id: "msg-1",
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 500,
            cache_creation_input_tokens: 50,
            output_tokens: 20,
          },
        },
      }),
      // Duplicate chunk for same msg+request with higher output_tokens
      JSON.stringify({
        type: "assistant",
        requestId: "req-1",
        timestamp: "2026-12-06T08:00:05.000Z",
        message: {
          id: "msg-1",
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 500,
            cache_creation_input_tokens: 50,
            output_tokens: 80,
          },
        },
      }),
      // Synthetic record must be ignored
      JSON.stringify({
        type: "assistant",
        requestId: "req-2",
        timestamp: "2026-12-06T08:01:00.000Z",
        message: {
          id: "msg-2",
          model: "<synthetic>",
          usage: { input_tokens: 9999, output_tokens: 9999 },
        },
      }),
    ];
    await writeFile(file, lines.join("\n"), "utf8");

    const buckets = await parseClaudeJsonlFile(file, Date.parse("2026-12-05T00:00:00.000Z"), "UTC");
    const entry = buckets["2026-12-06\nclaude\nClaude Code\nclaude-sonnet-4-5"];
    assert.ok(entry);
    assert.equal(entry.requests, 1);
    assert.equal(entry.inputTokens, 100);
    assert.equal(entry.cacheReadTokens, 500);
    assert.equal(entry.cacheWriteTokens, 50);
    assert.equal(entry.outputTokens, 80);
    assert.equal(Object.keys(buckets).length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parseCodexJsonlFile computes delta across cumulative token_count events and skips duplicates", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-tok-codex-"));
  try {
    const file = path.join(dir, "codex.jsonl");
    const lines = [
      JSON.stringify({
        type: "turn_context",
        payload: { model: "gpt-5.3-codex" },
      }),
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-12-06T09:00:00.000Z",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 400,
              output_tokens: 200,
              reasoning_output_tokens: 50,
              total_tokens: 1600,
            },
          },
        },
      }),
      // Identical snapshot repeated
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-12-06T09:00:01.000Z",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 1000,
              cached_input_tokens: 400,
              output_tokens: 200,
              reasoning_output_tokens: 50,
              total_tokens: 1600,
            },
          },
        },
      }),
      // Next turn cumulative snapshot
      JSON.stringify({
        type: "event_msg",
        timestamp: "2026-12-06T09:05:00.000Z",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 1500,
              cached_input_tokens: 600,
              output_tokens: 350,
              reasoning_output_tokens: 75,
              total_tokens: 2450,
            },
          },
        },
      }),
    ];
    await writeFile(file, lines.join("\n"), "utf8");

    const buckets = await parseCodexJsonlFile(file, Date.parse("2026-12-05T00:00:00.000Z"), "UTC");
    const entry = buckets["2026-12-06\ncodex\nCodex\ngpt-5.3-codex"];
    assert.ok(entry);
    assert.equal(entry.requests, 2);
    // Codex input_tokens includes cached_input_tokens -> uncached is 1500 - 600 = 900
    assert.equal(entry.inputTokens, 900);
    assert.equal(entry.cacheReadTokens, 600);
    assert.equal(entry.outputTokens, 350);
    assert.equal(entry.reasoningTokens, 75);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parsePiJsonlFile and scanLocalTokens aggregate trend and rankings across agents", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-tok-scan-"));
  try {
    const claudeDir = path.join(root, ".claude", "projects", "demo");
    const piDir = path.join(root, ".pi", "agent", "sessions", "demo");
    await mkdir(claudeDir, { recursive: true });
    await mkdir(piDir, { recursive: true });

    await writeFile(
      path.join(claudeDir, "s1.jsonl"),
      JSON.stringify({
        type: "assistant",
        requestId: "r1",
        timestamp: "2026-12-06T10:00:00.000Z",
        message: {
          id: "m1",
          model: "claude-opus-4-1",
          usage: { input_tokens: 200, output_tokens: 50 },
        },
      }) + "\n",
      "utf8",
    );

    await writeFile(
      path.join(piDir, "s2.jsonl"),
      JSON.stringify({
        timestamp: "2026-12-05T14:00:00.000Z",
        message: {
          role: "assistant",
          model: "gemini-2.5-pro",
          usage: { input: 300, output: 100, cacheRead: 100 },
        },
      }) + "\n",
      "utf8",
    );

    const piSingle = await parsePiJsonlFile(
      path.join(piDir, "s2.jsonl"),
      Date.parse("2026-12-01T00:00:00.000Z"),
      "UTC",
      "Pi",
    );
    assert.ok(piSingle["2026-12-05\nantigravity\nPi\ngemini-2.5-pro"]);

    const summary = await scanLocalTokens({
      home: root,
      env: {},
      nowMs: Date.parse("2026-12-06T12:00:00.000Z"),
      timeZone: "UTC",
      cacheFile: path.join(root, "token-cache.json"),
    });

    assert.equal(summary.scannedFiles, 2);
    assert.equal(summary.todayDay, "2026-12-06");
    assert.equal(summary.today.totalTokens, 250);
    assert.equal(summary.week.totalTokens, 750);
    assert.equal(summary.weekByProvider?.claude.totalTokens, 250);
    assert.equal(summary.weekByProvider?.antigravity.totalTokens, 500);
    assert.equal(summary.activityByProvider?.claude.lastActiveAt, "2026-12-06T10:00:00.000Z");
    assert.equal(summary.activityByProvider?.claude.lastModel, "claude-opus-4-1");
    assert.equal(summary.activityByProvider?.antigravity.lastModel, "gemini-2.5-pro");
    assert.equal(summary.trend.length, 7);
    assert.equal(summary.rankings.models[0].id, "gemini-2.5-pro");
    assert.equal(summary.rankings.models[0].totalTokens, 500);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("parseAntigravityDb handles missing database cleanly without throwing", async () => {
  const result = await parseAntigravityDb(
    path.join(os.tmpdir(), "nonexistent-antigravity-db-12345.db"),
    0,
    Date.now(),
    "UTC",
  );
  assert.deepEqual(result, {});
});

// Minimal protobuf writer for the handful of fields the Antigravity blobs use.
const pbVarint = (value: number): number[] => {
  const out: number[] = [];
  let n = value;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return out;
};
const pbUint = (field: number, value: number): number[] => [...pbVarint(field * 8), ...pbVarint(value)];
const pbBytes = (field: number, value: ArrayLike<number>): number[] => [
  ...pbVarint(field * 8 + 2),
  ...pbVarint(value.length),
  ...Array.from(value),
];
const pbText = (field: number, value: string): number[] => pbBytes(field, Buffer.from(value, "utf8"));
const pbTs = (field: number, ms: number): number[] =>
  pbBytes(field, [...pbUint(1, Math.floor(ms / 1000)), ...pbUint(2, (ms % 1000) * 1_000_000)]);
const pbUsage = (u: { id: string; input: number; cacheRead: number; output: number; reasoning: number }): number[] => [
  ...pbUint(2, u.input),
  ...pbUint(3, u.output),
  ...pbUint(5, u.cacheRead),
  ...pbUint(9, u.reasoning),
  ...pbText(11, u.id),
];

test("parseAntigravityDb reads the current gen_metadata / steps layout and dedupes repeated usage", async (t) => {
  let DatabaseSync: typeof import("node:sqlite").DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    t.skip("node:sqlite unavailable");
    return;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-tok-ag-"));
  try {
    const dbPath = path.join(dir, "conv.db");
    const db = new DatabaseSync(dbPath);
    db.exec(
      "CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx));" +
        "CREATE TABLE steps (idx integer, step_type integer NOT NULL DEFAULT 0, metadata blob," +
        " PRIMARY KEY (idx));" +
        "CREATE TABLE trajectory_metadata_blob (id text DEFAULT 'main', data blob, PRIMARY KEY (id));",
    );
    const stepTs = Date.parse("2026-12-06T10:00:00.000Z");
    const trajTs = Date.parse("2026-12-05T08:00:00.000Z");
    db.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)").run(
      "main",
      Buffer.from(pbTs(2, trajTs)),
    );
    // Generator row: model name at field 19, usage at field 4, retry copy at field 17.
    const genData = (usage: number[]): number[] => [
      ...pbUint(3, 1532),
      ...pbBytes(4, usage),
      ...pbBytes(17, pbBytes(2, usage)),
      ...pbText(19, "gemini-4-neon"),
      ...pbText(21, "Neon"),
    ];
    const usageA = pbUsage({ id: "u-1", input: 1000, cacheRead: 5000, output: 300, reasoning: 100 });
    const usageB = pbUsage({ id: "u-2", input: 200, cacheRead: 0, output: 50, reasoning: 0 });
    const genRow = (id: string, usage: number[]): number[] => [...pbBytes(1, genData(usage)), ...pbText(4, id)];
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(0, Buffer.from(genRow("gen-1", usageA)));
    db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(1, Buffer.from(genRow("gen-2", usageB)));
    // The step repeats usage A and carries the real per-step timestamp.
    const stepRow = [
      ...pbTs(8, stepTs),
      ...pbBytes(9, usageA),
      ...pbText(12, "gen-1"),
      ...pbUint(11, 1532),
    ];
    db.prepare("INSERT INTO steps (idx, metadata) VALUES (?, ?)").run(0, Buffer.from(stepRow));
    db.close();

    const buckets = await parseAntigravityDb(dbPath, Date.parse("2026-12-01T00:00:00.000Z"), 0, "UTC");
    const stepBucket = buckets["2026-12-06\nantigravity\nAntigravity\ngemini-4-neon"];
    assert.ok(stepBucket, "step usage is bucketed at its own timestamp");
    assert.equal(stepBucket.requests, 1);
    assert.equal(stepBucket.inputTokens, 1000);
    assert.equal(stepBucket.cacheReadTokens, 5000);
    assert.equal(stepBucket.outputTokens, 300);
    assert.equal(stepBucket.reasoningTokens, 100);
    // Usage B has no step, so it falls back to the trajectory timestamp.
    const genBucket = buckets["2026-12-05\nantigravity\nAntigravity\ngemini-4-neon"];
    assert.ok(genBucket, "generator-only usage is bucketed at the trajectory timestamp");
    assert.equal(genBucket.requests, 1);
    assert.equal(genBucket.inputTokens, 200);
    assert.equal(genBucket.outputTokens, 50);
    assert.equal(Object.keys(buckets).length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("scanLocalTokens counts Codex archived sessions and zstd-compressed rollouts", async (t) => {
  const zlib = (await import("node:zlib")) as unknown as {
    zstdCompressSync?: (buf: Buffer) => Buffer;
  };
  const hasZstd = typeof zlib.zstdCompressSync === "function";
  if (!hasZstd) t.diagnostic("zstd unavailable: compressed rollout not exercised");

  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-tok-codex-scan-"));
  try {
    const sessionsDir = path.join(root, ".codex", "sessions", "2026", "12", "06");
    const archivedDir = path.join(root, ".codex", "archived_sessions");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(archivedDir, { recursive: true });

    const rollout = (model: string, ts: string, input: number): string =>
      [
        JSON.stringify({ type: "turn_context", payload: { model } }),
        JSON.stringify({
          type: "event_msg",
          timestamp: ts,
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: input,
                cached_input_tokens: 0,
                output_tokens: 10,
                reasoning_output_tokens: 0,
                total_tokens: input + 10,
              },
            },
          },
        }),
      ].join("\n");

    await writeFile(
      path.join(sessionsDir, "live.jsonl"),
      rollout("gpt-5.3-codex", "2026-12-06T09:00:00.000Z", 100),
      "utf8",
    );
    await writeFile(
      path.join(archivedDir, "archived.jsonl"),
      rollout("gpt-5.3-codex", "2026-12-05T09:00:00.000Z", 300),
      "utf8",
    );
    if (hasZstd) {
      await writeFile(
        path.join(archivedDir, "archived.jsonl.zst"),
        zlib.zstdCompressSync!(Buffer.from(rollout("gpt-5.3-codex", "2026-12-04T09:00:00.000Z", 600), "utf8")),
      );
    }

    const summary = await scanLocalTokens({
      home: root,
      env: {},
      nowMs: Date.parse("2026-12-06T12:00:00.000Z"),
      timeZone: "UTC",
      cacheFile: path.join(root, "token-cache.json"),
    });

    // Each rollout counts its input plus the 10 output tokens: 110 + 310 (+ 610).
    assert.equal(summary.scannedFiles, hasZstd ? 3 : 2);
    assert.equal(summary.week.totalTokens, hasZstd ? 1030 : 420);
    assert.equal(summary.weekByProvider?.codex.totalTokens, hasZstd ? 1030 : 420);
    assert.equal(summary.week.requests, hasZstd ? 3 : 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
