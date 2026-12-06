import type { PaseoApi } from "@getpaseo/client";
import { execCommand } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { QuotaWindow, SubscriptionCard, UsageTone } from "../shared/types";

const ProviderUsageWindowSchema = z.object({
  id: z.string(),
  label: z.string().default("Quota"),
  shortLabel: z.string().optional(),
  summary: z.boolean().optional(),
  usedPct: z.number().nullable().optional(),
  remainingPct: z.number().nullable().optional(),
  resetsAt: z.string().nullable().optional(),
  durationSeconds: z.number().optional(),
  tone: z.enum(["default", "ok", "warning", "danger"]).optional(),
});

const ProviderUsageRowSchema = z.object({
  providerId: z.string(),
  displayName: z.string().default(""),
  status: z.enum(["available", "unavailable", "error"]),
  planLabel: z.string().nullable().optional(),
  sourceLabel: z.string().nullable().optional(),
  fetchedAt: z.string().nullable().optional(),
  windows: z.array(ProviderUsageWindowSchema).default([]),
  error: z.string().nullable().optional(),
});

const ProviderUsageListSchema = z.object({
  fetchedAt: z.string().optional(),
  providers: z.array(ProviderUsageRowSchema).default([]),
});

const UsageReportEntryCliSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceLabel: z.string().default(""),
  account: z
    .object({
      label: z.string().optional(),
    })
    .optional(),
  fetchedAt: z.string().optional(),
  successfulAt: z.string().optional(),
  report: z.object({
    status: z.enum(["available", "unavailable", "error", "not_fetched"]).catch("error"),
    planLabel: z.string().nullable().optional(),
    observedAt: z.string().optional(),
    windows: z.array(ProviderUsageWindowSchema).optional(),
    error: z.string().optional(),
  }),
});

export interface QuotaFetchResult {
  observedAt: string;
  cards: SubscriptionCard[];
  via: "sdk" | "cli";
}

const KNOWN_FAMILY_MAP: Record<string, { family: string; vendor: string }> = {
  claude: { family: "claude", vendor: "Claude" },
  codex: { family: "codex", vendor: "Codex" },
  antigravity: { family: "antigravity", vendor: "Antigravity" },
  "better-paseo-antigravity": { family: "antigravity", vendor: "Antigravity" },
  "antigravity-plus": { family: "antigravity", vendor: "Antigravity" },
  minimax: { family: "minimax", vendor: "MiniMax" },
  "minimax-cn": { family: "minimax", vendor: "MiniMax" },
  zai: { family: "glm", vendor: "GLM" },
  "z.ai": { family: "glm", vendor: "GLM" },
  zhipu: { family: "glm", vendor: "GLM" },
  glm: { family: "glm", vendor: "GLM" },
  cursor: { family: "cursor", vendor: "Cursor" },
  copilot: { family: "copilot", vendor: "Copilot" },
  kimi: { family: "kimi", vendor: "Kimi" },
  grok: { family: "grok", vendor: "Grok" },
  "opencode-go": { family: "opencode", vendor: "OpenCode" },
  opencode: { family: "opencode", vendor: "OpenCode" },
  openrouter: { family: "openrouter", vendor: "OpenRouter" },
  deepseek: { family: "deepseek", vendor: "DeepSeek" },
};

const FAMILY_ORDER = ["claude", "codex", "antigravity", "minimax", "glm", "cursor", "copilot", "kimi", "grok"];
const ACCOUNT_SAFE_RE = /^[A-Za-z0-9._-]{1,32}$/;

function sanitizeText(value: unknown, max = 40): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/·/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/**
 * Strips `@domain` from emails and sanitizes account labels so raw addresses
 * never reach disk caches, phone endpoints, or cloud snapshots.
 */
export function extractAccountName(rawLabel: unknown): string | null {
  if (typeof rawLabel !== "string") return null;
  const trimmed = rawLabel.trim();
  if (!trimmed) return null;
  const local = trimmed.includes("@") ? trimmed.split("@")[0] : trimmed;
  const cleaned = local.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 32);
  return ACCOUNT_SAFE_RE.test(cleaned) ? cleaned : null;
}

export function normalizeProviderFamily(rawId: string): { family: string; defaultVendor: string } {
  const lower = rawId.trim().toLowerCase();
  const known = KNOWN_FAMILY_MAP[lower];
  if (known) return { family: known.family, defaultVendor: known.vendor };
  const safe = lower.replace(/[^a-z0-9._-]/g, "").slice(0, 24) || "custom";
  return { family: safe, defaultVendor: safe.charAt(0).toUpperCase() + safe.slice(1) };
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

function normalizeIso(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function normalizeWindowLabel(rawLabel: string, shortLabel?: string, durationSeconds?: number): string {
  const text = sanitizeText(rawLabel, 32);
  const short = sanitizeText(shortLabel || "", 24);
  const combined = `${text} ${short}`.toLowerCase();

  // Extract scope prefix when Paseo includes one (e.g. "Gemini · Weekly", "Claude and GPT · 5h", "general · Interval")
  const rawParts = String(rawLabel || "")
    .split("·")
    .map((p) => sanitizeText(p, 24))
    .filter(Boolean);
  let scope = "";
  if (rawParts.length >= 2) {
    const first = rawParts[0].toLowerCase();
    if (first && first !== "general" && first !== "default" && first !== "primary") {
      scope = rawParts[0]
        .replace(/claude and gpt/i, "3P")
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  let period = "";
  if (typeof durationSeconds === "number" && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    if (durationSeconds === 18000 || Math.round(durationSeconds / 3600) === 5) period = "5h";
    else if (durationSeconds === 604800 || Math.round(durationSeconds / 86400) === 7) period = "7d";
    else if (durationSeconds < 86400) period = `${Math.max(1, Math.round(durationSeconds / 3600))}h`;
    else period = `${Math.max(1, Math.round(durationSeconds / 86400))}d`;
  } else if (/\b5\s*(?:h|hr|hrs|hour|hours)\b|5-hour|interval/i.test(combined)) {
    period = "5h";
  } else if (/\bweek|weekly|7\s*d\b/i.test(combined)) {
    period = "7d";
  } else if (/\bmonth|monthly|30\s*d\b/i.test(combined)) {
    period = "30d";
  } else if (/\bdaily|24\s*h|1\s*d\b/i.test(combined)) {
    period = "24h";
  } else {
    const hours = /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/i.exec(combined);
    const days = /(\d+(?:\.\d+)?)\s*(?:days?|d)\b/i.exec(combined);
    if (hours) period = `${hours[1]}h`;
    else if (days) period = `${days[1]}d`;
  }

  if (scope && period) return `${scope} ${period}`.slice(0, 24);
  if (period) return period;
  return short || text || "Quota";
}

function windowPriority(w: QuotaWindow): number {
  const lower = `${w.id} ${w.label}`.toLowerCase();
  let score = 0;
  if (/video|image|media|audio/.test(lower)) score += 1000;
  if (/3p|claude and gpt/.test(lower)) score += 200;
  if (typeof w.durationSeconds === "number" && w.durationSeconds > 0) {
    score += w.durationSeconds / 3600;
  } else if (/5h|interval|hour/.test(lower)) {
    score += 5;
  } else if (/24h|daily/.test(lower)) {
    score += 24;
  } else if (/7d|week/.test(lower)) {
    score += 168;
  } else if (/30d|month/.test(lower)) {
    score += 720;
  } else {
    score += 50;
  }
  return score;
}

function normalizeWindows(rawWindows: z.output<typeof ProviderUsageWindowSchema>[], nowMs: number): QuotaWindow[] {
  const mapped: QuotaWindow[] = rawWindows.map((w) => {
    let usedPct = typeof w.usedPct === "number" && Number.isFinite(w.usedPct) ? clampPct(w.usedPct) : null;
    let remainingPct =
      typeof w.remainingPct === "number" && Number.isFinite(w.remainingPct) ? clampPct(w.remainingPct) : null;
    if (remainingPct === null && usedPct !== null) remainingPct = clampPct(100 - usedPct);
    if (usedPct === null && remainingPct !== null) usedPct = clampPct(100 - remainingPct);
    const resetsAt = normalizeIso(w.resetsAt);
    const expired = Boolean(resetsAt && Date.parse(resetsAt) <= nowMs);
    const tone: UsageTone | undefined = w.tone;
    return {
      id: sanitizeText(w.id, 48) || "quota",
      label: normalizeWindowLabel(w.label, w.shortLabel, w.durationSeconds),
      shortLabel: w.shortLabel ? sanitizeText(w.shortLabel, 24) : undefined,
      remainingPercent: remainingPct,
      usedPercent: usedPct,
      resetsAt,
      durationSeconds: w.durationSeconds ?? null,
      expired,
      tone,
    };
  });
  return mapped.sort((a, b) => windowPriority(a) - windowPriority(b));
}

function sortCards(cards: SubscriptionCard[]): SubscriptionCard[] {
  return [...cards].sort((a, b) => {
    const idxA = FAMILY_ORDER.indexOf(a.provider);
    const idxB = FAMILY_ORDER.indexOf(b.provider);
    const rankA = idxA < 0 ? FAMILY_ORDER.length : idxA;
    const rankB = idxB < 0 ? FAMILY_ORDER.length : idxB;
    if (rankA !== rankB) return rankA - rankB;
    return a.id.localeCompare(b.id);
  });
}

function parseProviderDisplayParts(displayName: string, sourceLabel: string, fallbackVendor: string): {
  vendor: string;
  account: string | null;
} {
  const parenMatch = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(displayName);
  const rawVendor = sourceLabel || (parenMatch ? parenMatch[1] : displayName) || fallbackVendor;
  const vendor = sanitizeText(rawVendor, 28) || fallbackVendor;
  const account = parenMatch ? extractAccountName(parenMatch[2]) : null;
  return { vendor, account };
}

interface RawNormalizedSource {
  sourceId: string;
  vendor: string;
  account: string | null;
  plan: string;
  status: "available" | "unavailable" | "error";
  error: string | null;
  updatedAt: string | null;
  windows: QuotaWindow[];
}

function buildCards(items: RawNormalizedSource[], nowMs: number): SubscriptionCard[] {
  const familyCounts = new Map<string, number>();
  for (const item of items) {
    const { family } = normalizeProviderFamily(item.sourceId);
    familyCounts.set(family, (familyCounts.get(family) || 0) + 1);
  }

  const seenIds = new Set<string>();
  const cards: SubscriptionCard[] = [];

  for (const item of items) {
    const { family, defaultVendor } = normalizeProviderFamily(item.sourceId);
    const vendor = item.vendor || defaultVendor;
    const multipleInFamily = (familyCounts.get(family) || 0) > 1;

    // Prefer clean sourceId/family when unique; add @account (or ordinal) when multiple cards share a family
    let baseId = family;
    if (multipleInFamily) {
      if (item.account) {
        baseId = `${family}@${item.account}`;
      } else if (item.sourceId.toLowerCase() !== family) {
        baseId = item.sourceId.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 24) || family;
      }
    }
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    seenIds.add(id);

    const label = item.account && (multipleInFamily || id.includes("@")) ? `${vendor} · ${item.account}` : vendor;
    const updatedAt = item.updatedAt;
    const stale =
      item.status !== "available" || (updatedAt !== null && nowMs - Date.parse(updatedAt) > 15 * 60_000);

    cards.push({
      id,
      provider: family,
      vendor,
      label,
      account: item.account,
      plan: sanitizeText(item.plan, 24),
      status: item.status,
      error: item.error,
      stale,
      updatedAt,
      windows: item.windows,
      usage: null,
    });
  }

  return sortCards(cards);
}

export function normalizeSdkUsageResponse(raw: unknown, nowMs = Date.now()): QuotaFetchResult {
  const parsed = ProviderUsageListSchema.parse(raw ?? {});
  const items: RawNormalizedSource[] = parsed.providers.map((row) => {
    const { defaultVendor } = normalizeProviderFamily(row.providerId);
    const { vendor, account } = parseProviderDisplayParts(
      row.displayName,
      row.sourceLabel || "",
      defaultVendor,
    );
    return {
      sourceId: row.providerId,
      vendor,
      account,
      plan: row.planLabel || "",
      status: row.status,
      error: row.error ? sanitizeText(row.error, 120) : null,
      updatedAt: normalizeIso(row.fetchedAt) || normalizeIso(parsed.fetchedAt),
      windows: normalizeWindows(row.windows, nowMs),
    };
  });

  return {
    observedAt: normalizeIso(parsed.fetchedAt) || new Date(nowMs).toISOString(),
    cards: buildCards(items, nowMs),
    via: "sdk",
  };
}

export function normalizeCliUsageReports(raw: unknown, nowMs = Date.now()): QuotaFetchResult {
  const array = Array.isArray(raw) ? raw : [];
  const items: RawNormalizedSource[] = [];
  let latestAt: string | null = null;

  for (const entryRaw of array) {
    const res = UsageReportEntryCliSchema.safeParse(entryRaw);
    if (!res.success) continue;
    const entry = res.data;
    const { defaultVendor } = normalizeProviderFamily(entry.sourceId);
    const vendor = sanitizeText(entry.sourceLabel, 28) || defaultVendor;
    const account = extractAccountName(entry.account?.label);
    const updatedAt =
      normalizeIso(entry.report.observedAt) ||
      normalizeIso(entry.successfulAt) ||
      normalizeIso(entry.fetchedAt);
    if (updatedAt && (!latestAt || Date.parse(updatedAt) > Date.parse(latestAt))) {
      latestAt = updatedAt;
    }
    const status =
      entry.report.status === "available"
        ? "available"
        : entry.report.status === "unavailable"
          ? "unavailable"
          : "error";

    items.push({
      sourceId: entry.sourceId,
      vendor,
      account,
      plan: entry.report.planLabel || "",
      status,
      error: entry.report.error ? sanitizeText(entry.report.error, 120) : null,
      updatedAt,
      windows: normalizeWindows(entry.report.windows || [], nowMs),
    });
  }

  return {
    observedAt: latestAt || new Date(nowMs).toISOString(),
    cards: buildCards(items, nowMs),
    via: "cli",
  };
}

export function resolvePaseoBinary(env: NodeJS.ProcessEnv = process.env): string {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA || "";
    const programFiles = env.ProgramFiles || "C:\\Program Files";
    if (localAppData) candidates.push(path.join(localAppData, "Programs", "Paseo", "resources", "bin", "paseo.cmd"));
    candidates.push(path.join(programFiles, "Paseo", "resources", "bin", "paseo.cmd"));
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Paseo.app/Contents/Resources/bin/paseo");
  } else {
    candidates.push("/usr/local/bin/paseo", "/usr/bin/paseo");
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "paseo";
}

export async function fetchPaseoQuotas(
  paseo: PaseoApi | null,
  nowMs = Date.now(),
): Promise<QuotaFetchResult> {
  if (paseo) {
    try {
      const payload = await paseo.providers.listUsage();
      return normalizeSdkUsageResponse(payload, nowMs);
    } catch {
      // Fall through to CLI fallback if the captured handle encountered a transient issue.
    }
  }

  const binary = resolvePaseoBinary();
  const { stdout } = await execCommand(binary, ["usage", "ls", "--json"], { timeout: 20_000 });
  const parsed = JSON.parse(stdout) as unknown;
  return normalizeCliUsageReports(parsed, nowMs);
}
