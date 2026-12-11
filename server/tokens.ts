import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import type { RankingRow, TrendPoint, UsageMetrics } from "../shared/types";
import { readJsonFile, writeAtomicJson } from "./state";

export interface RawTokenTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  requests: number;
  errors: number;
  lastTimestampMs?: number;
}

export interface FileTokenSummary {
  mtimeMs: number;
  size: number;
  /** Keyed by `${dayKey}\n${provider}\n${agent}\n${model}` */
  buckets: Record<string, RawTokenTotals>;
}

interface TokenCacheFile {
  version: 3;
  files: Record<string, FileTokenSummary>;
}

export interface TokenAggregationResult {
  observedAt: string;
  timezone: string;
  todayDay: string;
  today: UsageMetrics;
  week: UsageMetrics;
  todayByProvider: Record<string, { totalTokens: number; requests: number }>;
  weekByProvider?: Record<string, { totalTokens: number; requests: number }>;
  activityByProvider?: Record<string, { lastActiveAt: string | null; lastModel: string | null }>;
  trend: TrendPoint[];
  rankings: {
    models: RankingRow[];
    providers: RankingRow[];
    agents: RankingRow[];
  };
  scannedFiles: number;
}

const MAX_AGE_DAYS = 8;
const CACHE_LIMIT = 4000;
// Bumped when a parser changes what it extracts, so stale per-file buckets
// (for example Antigravity databases that used to parse to nothing) are redone.
const CACHE_VERSION = 3;

const emptyTotals = (): RawTokenTotals => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  requests: 0,
  errors: 0,
});

function addTotals(target: RawTokenTotals, delta: Partial<RawTokenTotals>): void {
  target.inputTokens += Math.max(0, Math.round(delta.inputTokens || 0));
  target.outputTokens += Math.max(0, Math.round(delta.outputTokens || 0));
  target.cacheReadTokens += Math.max(0, Math.round(delta.cacheReadTokens || 0));
  target.cacheWriteTokens += Math.max(0, Math.round(delta.cacheWriteTokens || 0));
  target.reasoningTokens += Math.max(0, Math.round(delta.reasoningTokens || 0));
  target.requests += Math.max(0, Math.round(delta.requests || 0));
  target.errors += Math.max(0, Math.round(delta.errors || 0));
  if (typeof delta.lastTimestampMs === "number" && Number.isFinite(delta.lastTimestampMs)) {
    target.lastTimestampMs = Math.max(target.lastTimestampMs || 0, delta.lastTimestampMs);
  }
}

function toUsageMetrics(raw: RawTokenTotals): UsageMetrics {
  const inputTotal = raw.inputTokens + raw.cacheReadTokens + raw.cacheWriteTokens;
  const totalTokens = inputTotal + raw.outputTokens;
  return {
    requests: raw.requests,
    errors: raw.errors,
    inputTokens: raw.inputTokens,
    outputTokens: raw.outputTokens,
    cacheReadTokens: raw.cacheReadTokens,
    cacheWriteTokens: raw.cacheWriteTokens,
    reasoningTokens: raw.reasoningTokens,
    totalTokens,
    cacheHitPercent: inputTotal > 0 ? Math.round((raw.cacheReadTokens / inputTotal) * 1000) / 10 : null,
  };
}

function sumTokens(raw: RawTokenTotals): number {
  return raw.inputTokens + raw.cacheReadTokens + raw.cacheWriteTokens + raw.outputTokens;
}

export function localDayKey(timestampMs: number, timeZone?: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(timestampMs));
    const y = parts.find((p) => p.type === "year")?.value || "1970";
    const m = parts.find((p) => p.type === "month")?.value || "01";
    const d = parts.find((p) => p.type === "day")?.value || "01";
    return `${y}-${m}-${d}`;
  } catch {
    return new Date(timestampMs).toISOString().slice(0, 10);
  }
}

export function inferProviderFamilyFromModel(model: string, fallback: string): string {
  const m = model.trim().toLowerCase();
  if (!m) return fallback;
  if (m.includes("minimax")) return "minimax";
  if (m.includes("glm") || m.includes("zhipu")) return "glm";
  if (m.includes("gpt") || m.includes("codex") || /^o[1-9](?:-|$)/.test(m)) return "codex";
  if (m.includes("claude")) return "claude";
  if (m.includes("gemini")) return "antigravity";
  if (m.includes("deepseek")) return "deepseek";
  if (m.includes("kimi") || m.includes("moonshot")) return "kimi";
  if (m.includes("grok")) return "grok";
  if (m.includes("qwen")) return "qwen";
  return fallback;
}

function normalizeModelDisplay(model: string): string {
  const cleaned = model.trim().replace(/^[^/]+\//, "").replace(/\[[^\]]+\]$/, "");
  return cleaned.slice(0, 64) || "unknown";
}

function addBucket(
  buckets: Record<string, RawTokenTotals>,
  timestampMs: number,
  provider: string,
  agent: string,
  model: string,
  delta: Partial<RawTokenTotals>,
  timeZone?: string,
): void {
  const day = localDayKey(timestampMs, timeZone);
  const cleanModel = normalizeModelDisplay(model);
  const key = `${day}\n${provider}\n${agent}\n${cleanModel}`;
  let bucket = buckets[key];
  if (!bucket) {
    bucket = emptyTotals();
    buckets[key] = bucket;
  }
  addTotals(bucket, { ...delta, lastTimestampMs: delta.lastTimestampMs ?? timestampMs });
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

function parseTimestamp(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v > 1e12 ? v : v * 1000;
  }
  if (typeof v === "string" && v.trim()) {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Parses a Claude Code JSONL transcript file, deduplicating repeated streaming
 * assistant chunks by `${message.id}:${requestId}` (keeping max per channel).
 */
export async function parseClaudeJsonlFile(
  filePath: string,
  cutoffMs: number,
  timeZone?: string,
): Promise<Record<string, RawTokenTotals>> {
  const buckets: Record<string, RawTokenTotals> = {};
  const deduped = new Map<
    string,
    {
      timestampMs: number;
      model: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
    }
  >();
  let anonymousCount = 0;

  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.includes('"usage"')) continue;
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (record.type !== "assistant") continue;
      const msg = record.message as Record<string, unknown> | undefined;
      const usage = msg?.usage as Record<string, unknown> | undefined;
      if (!msg || !usage) continue;
      const model = typeof msg.model === "string" ? msg.model : "";
      if (!model || model === "<synthetic>") continue;
      const ts = parseTimestamp(record.timestamp);
      if (ts === null || ts < cutoffMs) continue;

      const msgId = typeof msg.id === "string" ? msg.id : "";
      const reqId = typeof record.requestId === "string" ? record.requestId : "";
      const key = msgId || reqId ? `${msgId}:${reqId}` : `anon:${++anonymousCount}`;

      const inputTokens = num(usage.input_tokens);
      const cacheReadTokens = num(usage.cache_read_input_tokens);
      const cacheWriteTokens = num(usage.cache_creation_input_tokens);
      const outputTokens = num(usage.output_tokens);

      const prev = deduped.get(key);
      if (!prev) {
        deduped.set(key, {
          timestampMs: ts,
          model,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
        });
      } else {
        prev.timestampMs = Math.max(prev.timestampMs, ts);
        prev.inputTokens = Math.max(prev.inputTokens, inputTokens);
        prev.outputTokens = Math.max(prev.outputTokens, outputTokens);
        prev.cacheReadTokens = Math.max(prev.cacheReadTokens, cacheReadTokens);
        prev.cacheWriteTokens = Math.max(prev.cacheWriteTokens, cacheWriteTokens);
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  for (const item of deduped.values()) {
    const provider = inferProviderFamilyFromModel(item.model, "claude");
    addBucket(
      buckets,
      item.timestampMs,
      provider,
      "Claude Code",
      item.model,
      {
        inputTokens: item.inputTokens,
        outputTokens: item.outputTokens,
        cacheReadTokens: item.cacheReadTokens,
        cacheWriteTokens: item.cacheWriteTokens,
        requests: 1,
      },
      timeZone,
    );
  }
  return buckets;
}

interface CodexUsage {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
}

function readCodexUsage(raw: unknown): CodexUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const input = obj.input_tokens;
  const output = obj.output_tokens;
  if (typeof input !== "number" || typeof output !== "number") return null;
  const cached = num(obj.cached_input_tokens);
  const cacheWrite = num(obj.cache_write_input_tokens);
  const reasoning = num(obj.reasoning_output_tokens);
  const total = typeof obj.total_tokens === "number" ? obj.total_tokens : input + output;
  if (input < 0 || output < 0 || total < 0) return null;
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    cache_write_input_tokens: cacheWrite,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    total_tokens: total,
  };
}

/**
 * Opens a session log for line-by-line reading. Zstandard-compressed logs
 * (`.jsonl.zst`, which Codex writes for older rollouts) are decompressed on the
 * fly; they are skipped when the running Node build has no zstd support.
 */
async function openJsonlStream(filePath: string): Promise<(NodeJS.ReadableStream & { destroy?: () => void }) | null> {
  if (!filePath.endsWith(".zst")) return createReadStream(filePath, { encoding: "utf8" });
  const zlib = (await import("node:zlib")) as unknown as {
    createZstdDecompress?: () => NodeJS.ReadWriteStream;
  };
  if (typeof zlib.createZstdDecompress !== "function") return null;
  return createReadStream(filePath).pipe(zlib.createZstdDecompress());
}

/**
 * Parses a Codex CLI JSONL session file, handling `turn_context` model tracking
 * and deduplicating repeated cumulative `token_count` snapshots.
 */
export async function parseCodexJsonlFile(
  filePath: string,
  cutoffMs: number,
  timeZone?: string,
): Promise<Record<string, RawTokenTotals>> {
  const buckets: Record<string, RawTokenTotals> = {};
  let currentModel = "gpt-codex";
  let lastTotalSig = "";
  let prevTotal: CodexUsage | null = null;

  const stream = await openJsonlStream(filePath);
  if (!stream) return buckets;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.includes("token_count") && !line.includes("turn_context")) continue;
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const type = record.type;
      const payload = record.payload as Record<string, unknown> | undefined;
      if (type === "turn_context" && payload) {
        if (typeof payload.model === "string" && payload.model.trim()) {
          currentModel = payload.model.trim();
        }
        continue;
      }
      if (type !== "event_msg" || payload?.type !== "token_count") continue;
      const ts = parseTimestamp(record.timestamp);
      const info = payload.info as Record<string, unknown> | undefined;
      if (!info) continue;

      const totalUsage = readCodexUsage(info.total_token_usage);
      const lastUsage = readCodexUsage(info.last_token_usage);

      let delta: CodexUsage | null = null;
      if (totalUsage) {
        const sig = `${totalUsage.input_tokens}:${totalUsage.cached_input_tokens}:${totalUsage.output_tokens}:${totalUsage.total_tokens}`;
        if (sig === lastTotalSig) continue;
        lastTotalSig = sig;
        if (
          prevTotal &&
          totalUsage.input_tokens >= prevTotal.input_tokens &&
          totalUsage.output_tokens >= prevTotal.output_tokens &&
          totalUsage.cached_input_tokens >= prevTotal.cached_input_tokens
        ) {
          delta = {
            input_tokens: totalUsage.input_tokens - prevTotal.input_tokens,
            cached_input_tokens: totalUsage.cached_input_tokens - prevTotal.cached_input_tokens,
            cache_write_input_tokens: Math.max(
              0,
              totalUsage.cache_write_input_tokens - prevTotal.cache_write_input_tokens,
            ),
            output_tokens: totalUsage.output_tokens - prevTotal.output_tokens,
            reasoning_output_tokens: Math.max(
              0,
              totalUsage.reasoning_output_tokens - prevTotal.reasoning_output_tokens,
            ),
            total_tokens: Math.max(0, totalUsage.total_tokens - prevTotal.total_tokens),
          };
        } else {
          delta = lastUsage || totalUsage;
        }
        prevTotal = totalUsage;
      } else if (lastUsage) {
        delta = lastUsage;
      }

      if (!delta || ts === null || ts < cutoffMs) continue;
      // Codex input_tokens includes cached_input_tokens in OpenAI responses
      const uncachedInput = Math.max(0, delta.input_tokens - delta.cached_input_tokens);
      if (uncachedInput + delta.cached_input_tokens + delta.cache_write_input_tokens + delta.output_tokens === 0) {
        continue;
      }

      addBucket(
        buckets,
        ts,
        inferProviderFamilyFromModel(currentModel, "codex"),
        "Codex",
        currentModel,
        {
          inputTokens: uncachedInput,
          cachedInputTokens: undefined,
          cacheReadTokens: delta.cached_input_tokens,
          cacheWriteTokens: delta.cache_write_input_tokens,
          outputTokens: delta.output_tokens,
          reasoningTokens: Math.min(delta.output_tokens, delta.reasoning_output_tokens),
          requests: 1,
        } as Partial<RawTokenTotals>,
        timeZone,
      );
    }
  } finally {
    rl.close();
    stream.destroy?.();
  }
  return buckets;
}

/** Minimal Pi / OMP session JSONL parser */
export async function parsePiJsonlFile(
  filePath: string,
  cutoffMs: number,
  timeZone?: string,
  agentName = "Pi",
): Promise<Record<string, RawTokenTotals>> {
  const buckets: Record<string, RawTokenTotals> = {};
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.includes('"usage"')) continue;
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const msg = (record.message as Record<string, unknown> | undefined) || record;
      const usage = msg.usage as Record<string, unknown> | undefined;
      if (!usage) continue;
      const ts = parseTimestamp(record.timestamp ?? msg.timestamp);
      if (ts === null || ts < cutoffMs) continue;
      const model = typeof msg.model === "string" ? msg.model : typeof record.model === "string" ? record.model : "";
      if (!model) continue;
      const inputTokens = num(usage.input ?? usage.inputTokens ?? usage.input_tokens);
      const outputTokens = num(usage.output ?? usage.outputTokens ?? usage.output_tokens);
      const cacheReadTokens = num(usage.cacheRead ?? usage.cacheReadTokens ?? usage.cache_read_input_tokens);
      const cacheWriteTokens = num(usage.cacheWrite ?? usage.cacheWriteTokens ?? usage.cache_creation_input_tokens);
      if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens === 0) continue;

      addBucket(
        buckets,
        ts,
        inferProviderFamilyFromModel(model, "pi"),
        agentName,
        model,
        {
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          requests: 1,
        },
        timeZone,
      );
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return buckets;
}

// Lightweight Antigravity protobuf decoder for SQLite conversation blobs
type ProtoFields = Map<number, Array<number | bigint | Uint8Array>>;

function decodeProtoFields(bytes: Uint8Array): ProtoFields {
  const result: ProtoFields = new Map();
  let offset = 0;
  const readVarint = (): number | bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = bytes[offset++];
      if (byte === undefined) throw new Error("Truncated varint");
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value > BigInt(Number.MAX_SAFE_INTEGER) ? value : Number(value);
    }
    throw new Error("Invalid varint");
  };
  while (offset < bytes.length) {
    const tag = readVarint();
    if (typeof tag !== "number" || tag < 8) break;
    const fieldNo = Math.floor(tag / 8);
    const wire = tag % 8;
    let val: number | bigint | Uint8Array;
    if (wire === 0) {
      val = readVarint();
    } else if (wire === 2) {
      const len = readVarint();
      if (typeof len !== "number" || len < 0 || offset + len > bytes.length) break;
      val = bytes.subarray(offset, offset + len);
      offset += len;
    } else if (wire === 1) {
      offset += 8;
      continue;
    } else if (wire === 5) {
      offset += 4;
      continue;
    } else {
      break;
    }
    const list = result.get(fieldNo) ?? [];
    list.push(val);
    result.set(fieldNo, list);
  }
  return result;
}

const protoNum = (f: ProtoFields, key: number): number => {
  const v = f.get(key)?.[0];
  return typeof v === "number" ? v : 0;
};
const protoBytes = (f: ProtoFields, key: number): Uint8Array | undefined => {
  const v = f.get(key)?.[0];
  return v instanceof Uint8Array ? v : undefined;
};
const protoNested = (f: ProtoFields, key: number): ProtoFields => {
  const b = protoBytes(f, key);
  return b ? decodeProtoFields(b) : new Map();
};
const protoText = (f: ProtoFields, key: number): string => {
  const b = protoBytes(f, key);
  if (!b) return "";
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b).trim();
  } catch {
    return "";
  }
};
const protoTs = (f: ProtoFields): number | null => {
  const sec = protoNum(f, 1);
  return sec > 0 ? sec * 1000 + Math.floor(protoNum(f, 2) / 1_000_000) : null;
};

const ANTIGRAVITY_MODELS: Record<number, string> = {
  246: "gemini-2.5-pro",
  312: "gemini-2.5-flash",
  1016: "gemini-3.1-pro",
  1018: "gemini-3-flash-preview",
  1417: "gemini-4-argon",
  1427: "gemini-4-carbon",
  1525: "gemini-4-hydrogen",
  1532: "gemini-4-neon",
  1537: "gemini-pro-orchestrator-neon",
  1667: "gemini-pro-orchestrator",
};

export async function parseAntigravityDb(
  dbPath: string,
  cutoffMs: number,
  fallbackMs: number,
  timeZone?: string,
): Promise<Record<string, RawTokenTotals>> {
  const buckets: Record<string, RawTokenTotals> = {};
  let sqlite: typeof import("node:sqlite");
  try {
    sqlite = await import("node:sqlite");
  } catch {
    return buckets;
  }

  let db: InstanceType<typeof sqlite.DatabaseSync> | null = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    );
    // Legacy layout: generator_metadata / step_metadata, both with a `data` column.
    // Current layout: gen_metadata with `data`, steps with `metadata`.
    const hasGenerator = tables.has("gen_metadata") || tables.has("generator_metadata");
    const hasSteps = tables.has("steps") || tables.has("step_metadata");
    if (!hasGenerator && !hasSteps) return buckets;

    let trajectoryTs: number | null = null;
    if (tables.has("trajectory_metadata_blob")) {
      for (const row of db.prepare("SELECT data FROM trajectory_metadata_blob").all() as Array<{ data: unknown }>) {
        if (row.data instanceof Uint8Array) {
          trajectoryTs ??= protoTs(protoNested(decodeProtoFields(row.data), 2));
        }
      }
    }

    // Table and column names are fixed literals, never user input.
    const selectBlobRows = (table: string, column: string): Array<{ data: unknown }> => {
      if (!tables.has(table)) return [];
      try {
        return db!.prepare(`SELECT ${column} AS data FROM ${table}`).all() as Array<{ data: unknown }>;
      } catch {
        return [];
      }
    };

    const seenUsageKeys = new Set<string>();
    const modelByGenerator = new Map<string, string>();
    const tsByGenerator = new Map<string, number>();
    const tsByUsage = new Map<string, number>();

    const usageKey = (u: ProtoFields): string => protoText(u, 11) || protoText(u, 12) || protoText(u, 7);

    const recordUsage = (u: ProtoFields, ts: number, rawName: string, fallbackKey: string): void => {
      if (ts < cutoffMs) return;
      const dedupeId = usageKey(u) || fallbackKey;
      if (seenUsageKeys.has(dedupeId)) return;
      seenUsageKeys.add(dedupeId);

      const inputTokens = protoNum(u, 2);
      const cacheReadTokens = protoNum(u, 5);
      const cacheWriteTokens = protoNum(u, 4);
      const outputTokens = Math.max(protoNum(u, 3), protoNum(u, 9) + protoNum(u, 10));
      const reasoningTokens = Math.min(outputTokens, protoNum(u, 9));
      if (inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens === 0) return;

      addBucket(
        buckets,
        ts,
        inferProviderFamilyFromModel(rawName, "antigravity"),
        "Antigravity",
        rawName,
        {
          inputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          outputTokens,
          reasoningTokens,
          requests: 1,
        },
        timeZone,
      );
    };

    const generatorRows: Array<{ id: string; data: ProtoFields; fallbackKey: string }> = [];
    for (const table of ["gen_metadata", "generator_metadata"]) {
      const rows = selectBlobRows(table, "data");
      for (const [idx, row] of rows.entries()) {
        if (!(row.data instanceof Uint8Array)) continue;
        const root = decodeProtoFields(row.data);
        const data = protoNested(root, 1);
        const id = protoText(root, 4);
        const name = protoText(data, 19) || protoText(data, 21);
        if (id && name) modelByGenerator.set(id, name);
        generatorRows.push({ id, data, fallbackKey: `${table}:${idx}` });
      }
    }

    // Steps carry per-step timestamps, so they are read first: they give the
    // generator rows that repeat the same usage an exact time and model name.
    for (const table of ["steps", "step_metadata"]) {
      const rows = selectBlobRows(table, table === "steps" ? "metadata" : "data");
      for (const [idx, row] of rows.entries()) {
        if (!(row.data instanceof Uint8Array)) continue;
        const data = decodeProtoFields(row.data);
        const usageBytes = protoBytes(data, 9);
        const retries = (data.get(28) ?? []).filter((r): r is Uint8Array => r instanceof Uint8Array);
        if (!usageBytes && retries.length === 0) continue;

        const ts =
          protoTs(protoNested(data, 8)) ??
          protoTs(protoNested(data, 32)) ??
          protoTs(protoNested(data, 1)) ??
          trajectoryTs ??
          fallbackMs;
        const generatorId = protoText(data, 12);
        const modelScope = protoNested(data, 24);
        const scopeName = protoText(modelScope, 12) || protoText(modelScope, 8);
        const generatorName = generatorId ? modelByGenerator.get(generatorId) || "" : "";
        const scopeModel = ANTIGRAVITY_MODELS[protoNum(modelScope, 1)] || "";

        const usages: ProtoFields[] = [];
        if (usageBytes) usages.push(decodeProtoFields(usageBytes));
        for (const retry of retries) {
          const retryUsage = protoBytes(decodeProtoFields(retry), 2);
          if (retryUsage) usages.push(decodeProtoFields(retryUsage));
        }
        for (const [uIdx, u] of usages.entries()) {
          const id = usageKey(u);
          if (id) {
            tsByUsage.set(id, ts);
            if (generatorId) tsByGenerator.set(generatorId, Math.max(tsByGenerator.get(generatorId) ?? 0, ts));
          }
          const rawName =
            scopeName ||
            generatorName ||
            scopeModel ||
            ANTIGRAVITY_MODELS[protoNum(u, 1)] ||
            "gemini-antigravity";
          recordUsage(u, ts, rawName, `${table}:${idx}:${uIdx}`);
        }
      }
    }

    for (const { id, data, fallbackKey } of generatorRows) {
      const usages: ProtoFields[] = [];
      const usageBytes = protoBytes(data, 4);
      if (usageBytes) usages.push(decodeProtoFields(usageBytes));
      for (const retry of data.get(17) ?? []) {
        if (retry instanceof Uint8Array) {
          const retryUsage = protoBytes(decodeProtoFields(retry), 2);
          if (retryUsage) usages.push(decodeProtoFields(retryUsage));
        }
      }
      if (usages.length === 0) continue;

      const rawName =
        protoText(data, 19) ||
        protoText(data, 21) ||
        (id ? modelByGenerator.get(id) || "" : "") ||
        ANTIGRAVITY_MODELS[protoNum(data, 3)] ||
        "gemini-antigravity";
      const ownTs = protoTs(protoNested(protoNested(data, 9), 4)) ?? trajectoryTs ?? fallbackMs;
      for (const [uIdx, u] of usages.entries()) {
        const usageId = usageKey(u);
        const ts =
          (usageId ? tsByUsage.get(usageId) : undefined) ??
          (id ? tsByGenerator.get(id) : undefined) ??
          ownTs;
        recordUsage(u, ts, rawName, `${fallbackKey}:${uIdx}`);
      }
    }
  } catch {
    // Ignore busy/non-conversation DB files safely
  } finally {
    try {
      db?.close();
    } catch {}
  }
  return buckets;
}

async function collectFiles(
  rootDir: string,
  ext: string | string[],
  cutoffMs: number,
): Promise<Array<{ path: string; mtimeMs: number; size: number }>> {
  const exts = Array.isArray(ext) ? ext : [ext];
  const out: Array<{ path: string; mtimeMs: number; size: number }> = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 6) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && exts.some((e) => entry.name.endsWith(e))) {
        try {
          const s = await stat(full);
          if (s.mtimeMs >= cutoffMs) {
            out.push({ path: full, mtimeMs: s.mtimeMs, size: s.size });
          }
        } catch {}
      }
    }
  }
  await walk(rootDir, 0);
  return out;
}

async function discoverCandidateRoots(
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<{
  claudeDirs: string[];
  codexDirs: string[];
  agDirs: string[];
  piDirs: string[];
  ompDirs: string[];
}> {
  const claudeDirs: string[] = [];
  if (env.CLAUDE_CONFIG_DIR?.trim()) {
    claudeDirs.push(path.join(env.CLAUDE_CONFIG_DIR.trim(), "projects"));
  }
  claudeDirs.push(path.join(home, ".claude", "projects"));
  try {
    for (const entry of await readdir(home, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(".claude.")) {
        claudeDirs.push(path.join(home, entry.name, "projects"));
      }
    }
  } catch {}

  // Archived rollouts keep their token counts, so they are scanned alongside
  // the live sessions.
  const codexHome = env.CODEX_HOME?.trim();
  const codexDirs = [
    ...(codexHome ? [path.join(codexHome, "sessions"), path.join(codexHome, "archived_sessions")] : []),
    path.join(home, ".codex", "sessions"),
    path.join(home, ".codex", "archived_sessions"),
  ];

  const agDirs = [
    ...(env.ANTIGRAVITY_HOME?.trim() ? [path.join(env.ANTIGRAVITY_HOME.trim(), "conversations")] : []),
    path.join(home, ".gemini", "antigravity-cli", "conversations"),
    path.join(home, ".gemini", "antigravity", "conversations"),
    path.join(home, ".antigravity", "conversations"),
  ];

  const piDirs = [
    ...(env.PI_CODING_AGENT_DIR?.trim() ? [path.join(env.PI_CODING_AGENT_DIR.trim(), "sessions")] : []),
    path.join(home, ".pi", "agent", "sessions"),
  ];

  const ompDirs = [path.join(home, ".omp", "agent", "sessions")];

  const dedupe = (list: string[]) => [...new Set(list)];
  return {
    claudeDirs: dedupe(claudeDirs),
    codexDirs: dedupe(codexDirs),
    agDirs: dedupe(agDirs),
    piDirs: dedupe(piDirs),
    ompDirs: dedupe(ompDirs),
  };
}

export interface ScanOptions {
  cacheFile?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  nowMs?: number;
  timeZone?: string;
}

export async function scanLocalTokens(options: ScanOptions = {}): Promise<TokenAggregationResult> {
  const nowMs = options.nowMs ?? Date.now();
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const timeZone = options.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const cutoffMs = nowMs - MAX_AGE_DAYS * 86_400_000;

  const cache: TokenCacheFile = (options.cacheFile
    ? await readJsonFile<TokenCacheFile>(options.cacheFile)
    : null) ?? { version: CACHE_VERSION, files: {} };
  if (cache.version !== CACHE_VERSION || typeof cache.files !== "object") {
    cache.version = CACHE_VERSION;
    cache.files = {};
  }

  const roots = await discoverCandidateRoots(env, home);
  const sources: Array<{
    files: Array<{ path: string; mtimeMs: number; size: number }>;
    parse: (f: { path: string; mtimeMs: number; size: number }) => Promise<Record<string, RawTokenTotals>>;
  }> = [];

  for (const dir of roots.claudeDirs) {
    sources.push({
      files: await collectFiles(dir, ".jsonl", cutoffMs),
      parse: (f) => parseClaudeJsonlFile(f.path, cutoffMs, timeZone),
    });
  }
  for (const dir of roots.codexDirs) {
    sources.push({
      files: await collectFiles(dir, [".jsonl", ".jsonl.zst"], cutoffMs),
      parse: (f) => parseCodexJsonlFile(f.path, cutoffMs, timeZone),
    });
  }
  for (const dir of roots.agDirs) {
    sources.push({
      files: (await collectFiles(dir, ".db", cutoffMs)).filter(
        (f) => !path.basename(f.path).includes("summaries"),
      ),
      parse: (f) => parseAntigravityDb(f.path, cutoffMs, f.mtimeMs, timeZone),
    });
  }
  for (const dir of roots.piDirs) {
    sources.push({
      files: await collectFiles(dir, ".jsonl", cutoffMs),
      parse: (f) => parsePiJsonlFile(f.path, cutoffMs, timeZone, "Pi"),
    });
  }
  for (const dir of roots.ompDirs) {
    sources.push({
      files: await collectFiles(dir, ".jsonl", cutoffMs),
      parse: (f) => parsePiJsonlFile(f.path, cutoffMs, timeZone, "OMP"),
    });
  }

  let cacheDirty = false;
  let scannedFiles = 0;
  const allBuckets: Array<[string, RawTokenTotals]> = [];

  for (const source of sources) {
    for (const file of source.files) {
      scannedFiles += 1;
      const cached = cache.files[file.path];
      let fileBuckets: Record<string, RawTokenTotals>;
      if (cached && cached.mtimeMs === file.mtimeMs && cached.size === file.size && cached.buckets) {
        fileBuckets = cached.buckets;
      } else {
        fileBuckets = await source.parse(file).catch(() => ({}));
        cache.files[file.path] = { mtimeMs: file.mtimeMs, size: file.size, buckets: fileBuckets };
        cacheDirty = true;
      }
      for (const entry of Object.entries(fileBuckets)) {
        allBuckets.push(entry);
      }
    }
  }

  // Prune old cache entries
  const keys = Object.keys(cache.files);
  if (keys.length > CACHE_LIMIT) {
    for (const k of keys.slice(0, keys.length - CACHE_LIMIT)) {
      delete cache.files[k];
      cacheDirty = true;
    }
  }
  if (cacheDirty && options.cacheFile) {
    await writeAtomicJson(options.cacheFile, cache).catch(() => {});
  }

  // Build rolling 7-day calendar window ending today
  const weekDays: Array<{ key: string; label: string }> = [];
  for (let offset = 6; offset >= 0; offset--) {
    const dayMs = nowMs - offset * 86_400_000;
    const key = localDayKey(dayMs, timeZone);
    const label = key.slice(5).replace(/^0/, "").replace("-0", "/").replace("-", "/");
    weekDays.push({ key, label });
  }
  const weekDaySet = new Set(weekDays.map((d) => d.key));
  const todayDay = weekDays[weekDays.length - 1].key;

  const todayRaw = emptyTotals();
  const weekRaw = emptyTotals();
  const todayByProvider: Record<string, { totalTokens: number; requests: number }> = {};
  const weekByProvider: Record<string, { totalTokens: number; requests: number }> = {};
  const activityByProviderMs = new Map<string, { tsMs: number; model: string | null }>();
  const trendMap = new Map<string, { totalTokens: number; requests: number }>(
    weekDays.map((d) => [d.key, { totalTokens: 0, requests: 0 }]),
  );
  const modelMap = new Map<string, { label: string; totalTokens: number; requests: number }>();
  const providerMap = new Map<string, { label: string; totalTokens: number; requests: number }>();
  const agentMap = new Map<string, { label: string; totalTokens: number; requests: number }>();

  const bumpRank = (
    map: Map<string, { label: string; totalTokens: number; requests: number }>,
    key: string,
    label: string,
    tokens: number,
    requests: number,
  ) => {
    const prev = map.get(key) || { label, totalTokens: 0, requests: 0 };
    prev.totalTokens += tokens;
    prev.requests += requests;
    map.set(key, prev);
  };

  for (const [bucketKey, raw] of allBuckets) {
    const [day, provider, agent, model] = bucketKey.split("\n");
    if (!day || !weekDaySet.has(day)) continue;
    const total = sumTokens(raw);
    if (total === 0 && raw.requests === 0) continue;

    addTotals(weekRaw, raw);
    const pWeek = weekByProvider[provider] || { totalTokens: 0, requests: 0 };
    pWeek.totalTokens += total;
    pWeek.requests += raw.requests;
    weekByProvider[provider] = pWeek;

    if (typeof raw.lastTimestampMs === "number" && Number.isFinite(raw.lastTimestampMs) && raw.lastTimestampMs > 0) {
      const prevAct = activityByProviderMs.get(provider);
      if (!prevAct || raw.lastTimestampMs >= prevAct.tsMs) {
        activityByProviderMs.set(provider, {
          tsMs: raw.lastTimestampMs,
          model: model && model !== "unknown" ? model : prevAct?.model ?? null,
        });
      }
    }

    const tEntry = trendMap.get(day);
    if (tEntry) {
      tEntry.totalTokens += total;
      tEntry.requests += raw.requests;
    }

    if (day === todayDay) {
      addTotals(todayRaw, raw);
      const pToday = todayByProvider[provider] || { totalTokens: 0, requests: 0 };
      pToday.totalTokens += total;
      pToday.requests += raw.requests;
      todayByProvider[provider] = pToday;
    }

    bumpRank(modelMap, model.toLowerCase(), model, total, raw.requests);
    bumpRank(providerMap, provider, provider.charAt(0).toUpperCase() + provider.slice(1), total, raw.requests);
    bumpRank(agentMap, agent.toLowerCase(), agent, total, raw.requests);
  }

  const activityByProvider: Record<string, { lastActiveAt: string | null; lastModel: string | null }> = {};
  for (const [prov, act] of activityByProviderMs.entries()) {
    activityByProvider[prov] = {
      lastActiveAt: new Date(act.tsMs).toISOString(),
      lastModel: act.model,
    };
  }

  const topRows = (map: Map<string, { label: string; totalTokens: number; requests: number }>, limit = 8): RankingRow[] =>
    [...map.entries()]
      .map(([id, v]) => ({ id, label: v.label, totalTokens: v.totalTokens, requests: v.requests }))
      .sort((a, b) => b.totalTokens - a.totalTokens)
      .slice(0, limit);

  return {
    observedAt: new Date(nowMs).toISOString(),
    timezone: timeZone,
    todayDay,
    today: toUsageMetrics(todayRaw),
    week: toUsageMetrics(weekRaw),
    todayByProvider,
    weekByProvider,
    activityByProvider,
    trend: weekDays.map((d) => {
      const val = trendMap.get(d.key) || { totalTokens: 0, requests: 0 };
      return { date: d.key, label: d.label, totalTokens: val.totalTokens, requests: val.requests };
    }),
    rankings: {
      models: topRows(modelMap),
      providers: topRows(providerMap),
      agents: topRows(agentMap),
    },
    scannedFiles,
  };
}
