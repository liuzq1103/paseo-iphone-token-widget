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
