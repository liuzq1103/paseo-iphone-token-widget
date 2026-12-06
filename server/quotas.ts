import { execCommand, type PluginHandlerContext } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { CardOrigin, QuotaWindow, SourcePreference, SubscriptionCard, UsageTone } from "../shared/types";
import { checkQuotaFeedUrl, isLoopbackIPv4, plainHost } from "./network";

export type PaseoServerApi = PluginHandlerContext["paseo"];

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

function inferKnownFamilyFromText(text: string): { family: string; vendor: string } | null {
  const lower = text.trim().toLowerCase();
  if (!lower) return null;
  if (/\b(chatgpt|openai|codex)\b/.test(lower)) return { family: "codex", vendor: "Codex" };
  if (/\b(zhipu|glm|z\.ai)\b|智谱/.test(lower)) return { family: "glm", vendor: "GLM" };
  if (/minimax/.test(lower)) return { family: "minimax", vendor: "MiniMax" };
  if (/\b(claude|anthropic)\b/.test(lower)) return { family: "claude", vendor: "Claude" };
  if (/\b(antigravity|gemini)\b/.test(lower)) return { family: "antigravity", vendor: "Antigravity" };
  if (/\bcursor\b/.test(lower)) return { family: "cursor", vendor: "Cursor" };
  if (/\bcopilot\b/.test(lower)) return { family: "copilot", vendor: "Copilot" };
  if (/\b(kimi|moonshot)\b/.test(lower)) return { family: "kimi", vendor: "Kimi" };
  if (/\bgrok\b/.test(lower)) return { family: "grok", vendor: "Grok" };
  if (/\bdeepseek\b/.test(lower)) return { family: "deepseek", vendor: "DeepSeek" };
  if (/\bopenrouter\b/.test(lower)) return { family: "openrouter", vendor: "OpenRouter" };
  if (/\bopencode\b/.test(lower)) return { family: "opencode", vendor: "OpenCode" };
  return null;
}

/**
 * Resolves upstream vendor + account identity from multi-vendor Paseo UsageSource labels
 * such as `"Gateway (ChatGPT · alice@example.com)"`, `"Zhipu GLM"`, or `"ChatGPT · 总额度"`.
 */
export function parseCompositeUsageLabel(rawLabel: string): {
  family: string;
  vendor: string;
  account: string | null;
} | null {
  const trimmed = rawLabel.trim();
  if (!trimmed) return null;
  const wrapped = /^[^()·]+\(([^()]+)\)$/.exec(trimmed);
  const inner = wrapped ? wrapped[1].trim() : trimmed;
  const parts = inner
    .split("·")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const matched = inferKnownFamilyFromText(parts[0]);
  if (!matched) return null;

  let account: string | null = null;
  for (const part of parts.slice(1)) {
    if (/^(?:来自|from)\b/i.test(part)) continue;
    if (part === "总额度" || /^total$/i.test(part)) {
      account = "total";
      break;
    }
    const extracted = extractAccountName(part);
    if (extracted) {
      account = extracted;
      break;
    }
  }
  return { family: matched.family, vendor: matched.vendor, account };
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

  // Extract scope prefix when Paseo includes one (e.g. "Gemini · Weekly", "Claude and GPT · 5h"),
  // but ignore pure time-period prefixes (e.g. "5 小时 · Plus", "每周 · Plus").
  const rawParts = String(rawLabel || "")
    .split("·")
    .map((p) => sanitizeText(p, 24))
    .filter(Boolean);
  let scope = "";
  if (rawParts.length >= 2) {
    const first = rawParts[0].toLowerCase();
    const isPeriodHead =
      /^(?:\d+(?:\.\d+)?\s*(?:h|hr|hrs|hour|hours|d|day|days|小时|天)|weekly|daily|monthly|5-hour|interval|每周|每日|每月)$/i.test(
        first,
      );
    if (first && !isPeriodHead && first !== "general" && first !== "default" && first !== "primary") {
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
  } else if (/\b5\s*(?:h|hr|hrs|hour|hours)\b|5-hour|interval|5\s*小时/i.test(combined)) {
    period = "5h";
  } else if (/\bweek|weekly|7\s*d\b|每周|7\s*天/i.test(combined)) {
    period = "7d";
  } else if (/\bmonth|monthly|30\s*d\b|每月|30\s*天/i.test(combined)) {
    period = "30d";
  } else if (/\bdaily|24\s*h|1\s*d\b|每日|24\s*小时|1\s*天/i.test(combined)) {
    period = "24h";
  } else {
    const hours = /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h|小时)\b/i.exec(combined) || /(\d+(?:\.\d+)?)\s*小时/.exec(combined);
    const days = /(\d+(?:\.\d+)?)\s*(?:days?|d|天)\b/i.exec(combined) || /(\d+(?:\.\d+)?)\s*天/.exec(combined);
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

function buildCards(
  items: RawNormalizedSource[],
  nowMs: number,
  origin: CardOrigin = "paseo",
): SubscriptionCard[] {
  // Reconcile entries sharing the same (family, account): healthy multi-vendor Paseo
  // UsageSource cards rescue failing built-in cards for the same account, and duplicate
  // healthy entries collapse to the first healthy reading.
  const reconciled: RawNormalizedSource[] = [];
  for (const item of items) {
    const { family } = normalizeProviderFamily(item.sourceId);
    const acctKey = item.account ? item.account.toLowerCase() : "";
    const isHealthy = item.status === "available" && item.windows.length > 0;
    if (!acctKey) {
      reconciled.push(item);
      continue;
    }
    const existingIdx = reconciled.findIndex((prev) => {
      const prevFam = normalizeProviderFamily(prev.sourceId).family;
      return prevFam === family && (prev.account || "").toLowerCase() === acctKey;
    });
    if (existingIdx < 0) {
      reconciled.push(item);
      continue;
    }
    const prevHealthy =
      reconciled[existingIdx].status === "available" && reconciled[existingIdx].windows.length > 0;
    if (!prevHealthy && isHealthy) {
      reconciled[existingIdx] = item;
    }
  }

  const familyCounts = new Map<string, number>();
  for (const item of reconciled) {
    const { family } = normalizeProviderFamily(item.sourceId);
    familyCounts.set(family, (familyCounts.get(family) || 0) + 1);
  }

  const seenIds = new Set<string>();
  const cards: SubscriptionCard[] = [];

  for (const item of reconciled) {
    const { family, defaultVendor } = normalizeProviderFamily(item.sourceId);
    const vendor = item.vendor || defaultVendor;
    const multipleInFamily = (familyCounts.get(family) || 0) > 1;

    // Prefer clean sourceId/family when unique; add @account (or ordinal) when multiple cards share a family
    let baseId = family;
    if (multipleInFamily || item.account === "total") {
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

    const accountDisplay = item.account === "total" ? "总额度" : item.account;
    const label =
      accountDisplay && (multipleInFamily || id.includes("@")) ? `${vendor} · ${accountDisplay}` : vendor;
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
      origin,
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
    const knownDirectly = Boolean(KNOWN_FAMILY_MAP[row.providerId.trim().toLowerCase()]);
    const composite = !knownDirectly ? parseCompositeUsageLabel(row.displayName) : null;
    if (composite) {
      return {
        sourceId: composite.family,
        vendor: composite.vendor,
        account: composite.account,
        plan: row.planLabel || "",
        status: row.status,
        error: row.error ? sanitizeText(row.error, 120) : null,
        updatedAt: normalizeIso(row.fetchedAt) || normalizeIso(parsed.fetchedAt),
        windows: normalizeWindows(row.windows, nowMs),
      };
    }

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
    const knownDirectly = Boolean(KNOWN_FAMILY_MAP[entry.sourceId.trim().toLowerCase()]);
    const composite = !knownDirectly ? parseCompositeUsageLabel(entry.account?.label || "") : null;

    const { defaultVendor } = normalizeProviderFamily(composite ? composite.family : entry.sourceId);
    const vendor = composite
      ? composite.vendor
      : sanitizeText(entry.sourceLabel, 28) || defaultVendor;
    const account = composite ? composite.account : extractAccountName(entry.account?.label);
    const sourceId = composite ? composite.family : entry.sourceId;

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
      sourceId,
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
  paseo: PaseoServerApi | null,
  nowMs = Date.now(),
  options: { forceRefresh?: boolean } = {},
): Promise<QuotaFetchResult> {
  if (options.forceRefresh) {
    try {
      const binary = resolvePaseoBinary();
      const { stdout } = await execCommand(binary, ["usage", "ls", "--refresh", "--json"], {
        timeout: 25_000,
      });
      const parsed = JSON.parse(stdout) as unknown;
      return normalizeCliUsageReports(parsed, nowMs);
    } catch {
      // Fall back to SDK if the CLI refresh command fails.
    }
  }

  if (paseo) {
    try {
      const payload = await paseo.providers.listUsage();
      return normalizeSdkUsageResponse(payload, nowMs);
    } catch {
      // Fall through to CLI fallback if the captured handle encountered a transient issue.
    }
  }

  const binary = resolvePaseoBinary();
  const args = options.forceRefresh ? ["usage", "ls", "--refresh", "--json"] : ["usage", "ls", "--json"];
  const { stdout } = await execCommand(binary, args, { timeout: 25_000 });
  const parsed = JSON.parse(stdout) as unknown;
  return normalizeCliUsageReports(parsed, nowMs);
}

function finiteNum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isLoopbackHost(hostname: string): boolean {
  const host = plainHost(hostname);
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    isLoopbackIPv4(host) ||
    host === "::1" ||
    host === "::ffff:127.0.0.1"
  );
}

async function fetchJsonWithTimeout(
  fetcher: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs = 12_000,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, { method: "GET", headers, signal: controller.signal });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        try {
          const parsed = new URL(url);
          if (!isLoopbackHost(parsed.hostname)) {
            const portPart = parsed.port ? `:${parsed.port}` : "";
            const loopbackHint = `http://127.0.0.1${portPart}${parsed.pathname}${parsed.search}`;
            throw new Error(
              `HTTP ${res.status}: 非本机地址需要 Bearer Token 鉴权；若服务运行在本机，请改填 ${loopbackHint} 或填写 Bearer Token。`,
            );
          }
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("HTTP ")) throw err;
        }
        throw new Error(`HTTP ${res.status}: 接口需要鉴权，请填写 Bearer Token。`);
      }
      throw new Error(`HTTP ${res.status}`);
    }
    const text = await res.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("接口返回内容不是合法的 JSON（请确认路径指向配额 JSON 接口，而不是网页）。");
    }
  } finally {
    clearTimeout(timer);
  }
}

function hasQuotaListPayload(raw: unknown): boolean {
  if (Array.isArray(raw)) return true;
  if (!raw || typeof raw !== "object") return false;
  const root = raw as Record<string, unknown>;
  return Array.isArray(root.data) || Array.isArray(root.subscriptions) || Array.isArray(root.providers);
}

function discoverSameOriginQuotaUrl(raw: unknown, baseUrl: string): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const apis = (raw as Record<string, unknown>).apis;
  if (!Array.isArray(apis)) return null;
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  for (const entry of apis) {
    if (typeof entry !== "string") continue;
    if (!entry.startsWith("/") || entry.includes("{") || entry.includes("}")) continue;
    if (!/\/quotas$/i.test(entry)) continue;
    try {
      const candidate = new URL(entry, base);
      if (candidate.origin === base.origin) {
        return candidate.toString();
      }
    } catch {
      // Ignore malformed candidate entry
    }
  }
  return null;
}

/**
 * Normalizes an arbitrary gateway / external JSON quota list into Paseo SubscriptionCards.
 * Accepts `[...]`, `{ data: [...] }`, `{ subscriptions: [...] }`, or `{ providers: [...] }`.
 */
export function normalizeExternalQuotaFeed(raw: unknown, nowMs = Date.now()): SubscriptionCard[] {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const rows = Array.isArray(raw)
    ? raw
    : root && Array.isArray(root.data)
      ? root.data
      : root && Array.isArray(root.subscriptions)
        ? root.subscriptions
        : root && Array.isArray(root.providers)
          ? root.providers
          : [];

  const items: RawNormalizedSource[] = [];
  for (const rowRaw of rows) {
    if (!rowRaw || typeof rowRaw !== "object" || Array.isArray(rowRaw)) continue;
    const row = rowRaw as Record<string, unknown>;
    const rawProvider = sanitizeText(row.provider ?? row.sourceId ?? row.id ?? "", 40);
    if (!rawProvider) continue;

    const { defaultVendor } = normalizeProviderFamily(rawProvider);
    const vendor = sanitizeText(row.vendor ?? row.name ?? row.label ?? defaultVendor, 28) || defaultVendor;
    const rawAccount =
      row.user ??
      (row.account && typeof row.account === "object" && !Array.isArray(row.account)
        ? (row.account as Record<string, unknown>).label
        : row.account);
    const account = extractAccountName(rawAccount);
    const plan = sanitizeText(row.plan ?? row.planLabel ?? "", 24);
    const updatedAt = normalizeIso(row.readAt ?? row.updatedAt ?? row.fetchedAt ?? row.observedAt);

    const rawWindows = Array.isArray(row.windows) ? row.windows : [];
    const windows: QuotaWindow[] = [];
    for (let i = 0; i < rawWindows.length; i++) {
      const wRaw = rawWindows[i];
      if (!wRaw || typeof wRaw !== "object" || Array.isArray(wRaw)) continue;
      const w = wRaw as Record<string, unknown>;
      const rawName = sanitizeText(w.label ?? w.name ?? "Quota", 32) || "Quota";
      const label = normalizeWindowLabel(
        rawName,
        typeof w.shortLabel === "string" ? w.shortLabel : undefined,
        typeof w.durationSeconds === "number" ? w.durationSeconds : undefined,
      );
      let usedPct = finiteNum(w.usedPct ?? w.usedPercent ?? w.used_percent ?? w.used);
      let remainingPct = finiteNum(w.remainingPct ?? w.remainingPercent ?? w.remaining_percent ?? w.remaining);
      if (usedPct !== null) usedPct = clampPct(usedPct);
      if (remainingPct !== null) remainingPct = clampPct(remainingPct);
      if (remainingPct === null && usedPct !== null) remainingPct = clampPct(100 - usedPct);
      if (usedPct === null && remainingPct !== null) usedPct = clampPct(100 - remainingPct);
      if (usedPct === null && remainingPct === null) continue;

      const resetsAt = normalizeIso(w.resetsAt ?? w.resets_at);
      const expired = Boolean(resetsAt && Date.parse(resetsAt) <= nowMs);
      const consumed = usedPct ?? 0;
      const tone: UsageTone = consumed >= 90 ? "danger" : consumed >= 75 ? "warning" : "ok";
      const id = sanitizeText(w.id ?? `${label}-${i + 1}`, 48) || `window-${i + 1}`;
      windows.push({
        id,
        label,
        shortLabel: typeof w.shortLabel === "string" ? sanitizeText(w.shortLabel, 24) : undefined,
        remainingPercent: remainingPct,
        usedPercent: usedPct,
        resetsAt,
        durationSeconds: finiteNum(w.durationSeconds),
        expired,
        tone,
      });
    }

    const sortedWindows = windows.sort((a, b) => windowPriority(a) - windowPriority(b));
    items.push({
      sourceId: rawProvider,
      vendor,
      account,
      plan,
      status: sortedWindows.length > 0 ? "available" : "unavailable",
      error: typeof row.error === "string" ? sanitizeText(row.error, 120) : null,
      updatedAt,
      windows: sortedWindows,
    });
  }

  return buildCards(items, nowMs, "extra-feed");
}

export async function fetchExternalQuotaFeed(
  url: string,
  token?: string,
  fetcher: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<SubscriptionCard[]> {
  const checked = checkQuotaFeedUrl(url);
  if (!checked.ok) throw new Error(checked.error);
  if (checked.empty) throw new Error("External quota feed URL is empty.");

  const headers: Record<string, string> = { Accept: "application/json" };
  if (token?.trim()) headers.Authorization = `Bearer ${token.trim()}`;
  let json = await fetchJsonWithTimeout(fetcher, checked.url, headers);
  if (!hasQuotaListPayload(json)) {
    const discovered = discoverSameOriginQuotaUrl(json, checked.url);
    if (discovered) {
      json = await fetchJsonWithTimeout(fetcher, discovered, headers);
    }
  }
  if (!hasQuotaListPayload(json)) {
    throw new Error(
      "接口返回的 JSON 不含配额列表（缺少顶层数组或 data/subscriptions/providers 字段）。请填写完整的配额 JSON 路径，或指向包含 /quotas 的 API 索引路径。",
    );
  }
  return normalizeExternalQuotaFeed(json, nowMs);
}

/**
 * Merges Paseo primary cards with supplemental cards and preserves last-good
 * windows on any card experiencing a transient error (`fetch failed`, etc.).
 */
export function mergeQuotaCards(
  primary: SubscriptionCard[],
  extras: SubscriptionCard[],
  previous: SubscriptionCard[],
  nowMs = Date.now(),
  sourcePreference: Record<string, SourcePreference> = {},
): SubscriptionCard[] {
  const primaryFamilyCount = new Map<string, number>();
  for (const card of primary) {
    primaryFamilyCount.set(card.provider, (primaryFamilyCount.get(card.provider) || 0) + 1);
  }
  const extraFamilyCount = new Map<string, number>();
  for (const card of extras) {
    extraFamilyCount.set(card.provider, (extraFamilyCount.get(card.provider) || 0) + 1);
  }

  const usedExtras = new Set<number>();
  const keptDuplicateExtras: Array<{ baseCardId: string; extra: SubscriptionCard; dupKey: string }> = [];
  const merged: SubscriptionCard[] = primary.map((pCard) => ({ ...pCard, origin: pCard.origin || "paseo" }));

  for (let pIdx = 0; pIdx < merged.length; pIdx++) {
    const pCard = merged[pIdx];
    const pAcct = (pCard.account || "").toLowerCase();

    let matchIdx = extras.findIndex((eCard, idx) => {
      if (usedExtras.has(idx) || eCard.provider !== pCard.provider) return false;
      const eAcct = (eCard.account || "").toLowerCase();
      return Boolean(pAcct && eAcct && pAcct === eAcct);
    });

    if (matchIdx < 0) {
      matchIdx = extras.findIndex((eCard, idx) => {
        if (usedExtras.has(idx) || eCard.provider !== pCard.provider) return false;
        const eAcct = (eCard.account || "").toLowerCase();
        if (pAcct && eAcct && pAcct !== eAcct) return false;
        return (primaryFamilyCount.get(pCard.provider) || 0) === 1 && (extraFamilyCount.get(pCard.provider) || 0) === 1;
      });
    }

    if (matchIdx >= 0) {
      usedExtras.add(matchIdx);
      const extra = extras[matchIdx];
      const dupKey = pCard.id;
      const availableOrigins: CardOrigin[] = ["paseo", "extra-feed"];
      const pref = sourcePreference[dupKey] || sourcePreference[pCard.provider] || "auto";
      const pHealthy = pCard.status === "available" && pCard.windows.length > 0;
      const eHealthy = extra.status === "available" && extra.windows.length > 0;

      if (pref === "extra-feed") {
        merged[pIdx] = {
          ...pCard,
          vendor: extra.vendor || pCard.vendor,
          label: extra.label || pCard.label,
          account: extra.account || pCard.account,
          plan: extra.plan || pCard.plan,
          status: extra.status,
          error: extra.error ?? null,
          stale: extra.stale,
          origin: extra.origin || "extra-feed",
          availableOrigins,
          duplicateKey: dupKey,
          updatedAt: extra.updatedAt || pCard.updatedAt,
          windows: extra.windows,
        };
      } else if (pref === "both") {
        merged[pIdx] = {
          ...pCard,
          availableOrigins,
          duplicateKey: dupKey,
        };
        keptDuplicateExtras.push({ baseCardId: pCard.id, extra, dupKey });
      } else if (pref === "paseo") {
        merged[pIdx] = {
          ...pCard,
          origin: pCard.origin || "paseo",
          availableOrigins,
          duplicateKey: dupKey,
        };
      } else {
        merged[pIdx] =
          !pHealthy && eHealthy
            ? {
                ...pCard,
                status: "available",
                error: null,
                stale: false,
                origin: extra.origin || "extra-feed",
                availableOrigins,
                duplicateKey: dupKey,
                plan: pCard.plan || extra.plan,
                updatedAt: extra.updatedAt || pCard.updatedAt,
                windows: extra.windows,
              }
            : {
                ...pCard,
                availableOrigins,
                duplicateKey: dupKey,
              };
      }
    }
  }

  const seenIds = new Set(merged.map((c) => c.id));
  const combinedFamilyCounts = new Map(primaryFamilyCount);
  extras.forEach((eCard, idx) => {
    if (!usedExtras.has(idx)) {
      combinedFamilyCounts.set(eCard.provider, (combinedFamilyCounts.get(eCard.provider) || 0) + 1);
    }
  });

  extras.forEach((eCard, idx) => {
    if (usedExtras.has(idx)) return;
    const multipleInFamily = (combinedFamilyCounts.get(eCard.provider) || 0) > 1;
    let baseId = eCard.provider;
    if (multipleInFamily) {
      baseId = eCard.account ? `${eCard.provider}@${eCard.account}` : eCard.id;
    }
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    seenIds.add(id);

    const label =
      eCard.account && (multipleInFamily || id.includes("@"))
        ? `${eCard.vendor} · ${eCard.account}`
        : eCard.label || eCard.vendor;

    merged.push({
      ...eCard,
      id,
      label,
      origin: eCard.origin || "extra-feed",
    });
  });

  for (const item of keptDuplicateExtras) {
    const baseId = `${item.baseCardId}@extra`;
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    seenIds.add(id);

    const eCard = item.extra;
    const label =
      eCard.account && !(eCard.label || "").includes(eCard.account)
        ? `${eCard.vendor} · ${eCard.account}`
        : eCard.label || eCard.vendor;

    merged.push({
      ...eCard,
      id,
      label,
      origin: eCard.origin || "extra-feed",
      availableOrigins: ["paseo", "extra-feed"],
      duplicateKey: item.dupKey,
    });
  }

  // Disambiguate base labels when multiple accounts in the same family exist (keeping IDs stable)
  const finalFamilyCounts = new Map<string, number>();
  for (const card of merged) {
    finalFamilyCounts.set(card.provider, (finalFamilyCounts.get(card.provider) || 0) + 1);
  }
  for (let i = 0; i < merged.length; i++) {
    const card = merged[i];
    if ((finalFamilyCounts.get(card.provider) || 0) > 1 && card.account && !card.label.includes(card.account)) {
      merged[i] = { ...card, label: `${card.vendor} · ${card.account}` };
    }
  }

  // Preserve last-known good windows per card if current read failed or returned empty
  const restored = merged.map((card) => {
    if (card.status === "available" && card.windows.length > 0) {
      return card;
    }
    const acct = (card.account || "").toLowerCase();
    const prev =
      previous.find((p) => p.id === card.id && p.windows.length > 0) ||
      previous.find(
        (p) =>
          p.provider === card.provider &&
          (p.account || "").toLowerCase() === acct &&
          p.windows.length > 0,
      );
    if (!prev) return card;

    return {
      ...card,
      stale: true,
      plan: card.plan || prev.plan,
      updatedAt: card.updatedAt || prev.updatedAt,
      windows: prev.windows.map((w) => ({
        ...w,
        expired: Boolean(w.resetsAt && Date.parse(w.resetsAt) <= nowMs),
      })),
    };
  });

  return sortCards(restored);
}
