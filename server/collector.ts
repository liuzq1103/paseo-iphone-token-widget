import type { PaseoApi } from "@getpaseo/client";
import os from "node:os";
import type {
  DisplayOptions,
  OverviewPayload,
  RefreshStrategy,
  SubscriptionCard,
} from "../shared/types";
import type { WidgetSettings } from "../shared/settings";
import { fetchPaseoQuotas, type QuotaFetchResult } from "./quotas";
import { readJsonFile, writeAtomicJson } from "./state";
import { localDayKey, scanLocalTokens, type TokenAggregationResult } from "./tokens";

export const SNAPSHOT_TTL_MS = 60_000;
const IDLE_AFTER_MS = 10 * 60_000;
const IDLE_STOP_MS = 30 * 60_000;
const IDLE_CHECK_MS = 5 * 60_000;

export const STRATEGY_MS: Record<RefreshStrategy, number> = {
  smart: SNAPSHOT_TTL_MS,
  "1m": 60_000,
  "2m": 120_000,
  "5m": 300_000,
};

interface StoredSnapshot {
  version: 1;
  quotas: QuotaFetchResult | null;
  tokens: TokenAggregationResult | null;
}

export interface CollectorDeps {
  snapshotFile: string;
  tokenCacheFile: string;
  getPaseoApi: () => PaseoApi | null;
  getSettings: () => WidgetSettings;
  hostLabel?: string;
  fetchQuotas?: (paseo: PaseoApi | null, nowMs: number) => Promise<QuotaFetchResult>;
  scanTokens?: (cacheFile: string, nowMs: number) => Promise<TokenAggregationResult>;
  onUpdated?: (overview: OverviewPayload) => void;
  clock?: () => number;
}

export function displayFromSettings(settings: WidgetSettings): DisplayOptions {
  return {
    subscriptions: settings.subscriptions.length ? settings.subscriptions : ["*"],
    subscriptionHidden: settings.subscriptionHidden,
    subscriptionOrder: settings.subscriptionOrder,
    widgetMode: settings.widgetMode,
    widgetCard: settings.widgetCard,
    names: settings.names,
  };
}

export function selectAndOrderCards(
  cards: SubscriptionCard[],
  display: DisplayOptions,
): SubscriptionCard[] {
  const list = display.subscriptions.length ? display.subscriptions : ["*"];
  const hidden = new Set(display.subscriptionHidden);
  const showAll = list.includes("*");
  const pinned = display.subscriptionOrder.length ? display.subscriptionOrder : list.filter((x) => x !== "*");

  const rankOf = (card: SubscriptionCard): number => {
    const idx = pinned.findIndex((entry) => entry === card.id || entry === card.provider);
    if (idx >= 0) return idx;
    return pinned.length;
  };

  const wanted = cards.filter((card) => showAll || list.includes(card.id) || list.includes(card.provider));
  const visible = wanted.filter((card) => !hidden.has(card.id) && !hidden.has(card.provider));
  const final = visible.length > 0 ? visible : wanted;

  return [...final].sort((a, b) => rankOf(a) - rankOf(b));
}

export function sanitizeForCloud(overview: OverviewPayload): OverviewPayload {
  const familyCounter = new Map<string, number>();
  const sanitizedCards = overview.subscriptions.map((card) => {
    const count = (familyCounter.get(card.provider) || 0) + 1;
    familyCounter.set(card.provider, count);
    const hasCustomName = Boolean(overview.display.names[card.id]);
    const label = hasCustomName
      ? card.label
      : card.account
        ? `${card.vendor} #${count}`
        : card.vendor;
    return {
      ...card,
      id: card.account ? `${card.provider}#${count}` : card.id,
      account: null,
      label,
      error: null,
    };
  });

  return {
    ...overview,
    cloudMode: true,
    hostLabel: "Paseo",
    display: {
      ...overview.display,
      subscriptions: ["*"],
      subscriptionHidden: [],
      subscriptionOrder: [],
      names: {},
      widgetCard: overview.display.widgetCard.split("@")[0] || "",
    },
    subscriptions: sanitizedCards,
  };
}

export class UsageCollector {
  private quotas: QuotaFetchResult | null = null;
  private tokens: TokenAggregationResult | null = null;
  private quotasFailed = false;
  private tokensFailed = false;
  private pending: Promise<void> | null = null;
  private lastCollectedAt = 0;
  private lastActivityAt = Date.now();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = true;
  private readonly hostLabel: string;
  private readonly clock: () => number;

  constructor(private readonly deps: CollectorDeps) {
    this.hostLabel = deps.hostLabel || os.hostname() || "Paseo Host";
    this.clock = deps.clock || Date.now;
  }

  noteActivity(): void {
    this.lastActivityAt = this.clock();
  }

  async load(): Promise<void> {
    const saved = await readJsonFile<StoredSnapshot>(this.deps.snapshotFile);
    if (saved && saved.version === 1) {
      this.quotas = saved.quotas;
      this.tokens = saved.tokens;
      // Loaded from disk -> mark stale until a live read completes.
      if (this.quotas) this.quotasFailed = true;
      if (this.tokens) this.tokensFailed = true;
    }
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.scheduleTimer();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  reschedule(): void {
    if (this.stopped) return;
    this.scheduleTimer();
  }

  private scheduleTimer(): void {
    if (this.timer) clearInterval(this.timer);
    const strategy = this.deps.getSettings().refreshStrategy;
    const tickMs = strategy === "smart" ? 60_000 : STRATEGY_MS[strategy];
    this.timer = setInterval(() => {
      if (this.stopped) return;
      const now = this.clock();
      const idleMs = now - this.lastActivityAt;
      if (strategy === "smart") {
        if (idleMs >= IDLE_STOP_MS) return;
        if (idleMs >= IDLE_AFTER_MS && now - this.lastCollectedAt < IDLE_CHECK_MS) return;
      }
      void this.refresh(false);
    }, tickMs);
    this.timer.unref?.();
  }

  async refresh(forceQuotas = false): Promise<void> {
    if (this.pending) {
      return this.pending;
    }
    const run = (async () => {
      const now = this.clock();
      const quotaFn = this.deps.fetchQuotas ?? ((api, ts) => fetchPaseoQuotas(api, ts));
      const tokenFn =
        this.deps.scanTokens ??
        ((cacheFile, ts) => scanLocalTokens({ cacheFile, nowMs: ts }));

      const [quotaRes, tokenRes] = await Promise.allSettled([
        quotaFn(forceQuotas ? this.deps.getPaseoApi() : this.deps.getPaseoApi(), now),
        tokenFn(this.deps.tokenCacheFile, now),
      ]);

      if (quotaRes.status === "fulfilled") {
        this.quotas = quotaRes.value;
        this.quotasFailed = false;
      } else {
        this.quotasFailed = true;
      }

      if (tokenRes.status === "fulfilled") {
        this.tokens = tokenRes.value;
        this.tokensFailed = false;
      } else {
        this.tokensFailed = true;
      }

      this.lastCollectedAt = this.clock();
      await writeAtomicJson(this.deps.snapshotFile, {
        version: 1,
        quotas: this.quotas,
        tokens: this.tokens,
      } satisfies StoredSnapshot).catch(() => {});

      if (!this.stopped && this.deps.onUpdated) {
        this.deps.onUpdated(this.projectOverview());
      }
    })();

    this.pending = run.finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  async ensureFresh(maxWaitMs = 2_500): Promise<OverviewPayload> {
    this.noteActivity();
    const age = this.clock() - this.lastCollectedAt;
    if (!this.lastCollectedAt || age >= SNAPSHOT_TTL_MS) {
      const work = this.refresh(false);
      await Promise.race([
        work,
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, maxWaitMs);
          t.unref?.();
        }),
      ]);
    }
    return this.projectOverview();
  }

  allSubscriptions(): SubscriptionCard[] {
    const now = this.clock();
    const settings = this.deps.getSettings();
    const display = displayFromSettings(settings);
    const todayDay = localDayKey(now, this.tokens?.timezone);
    const todayOutdated = Boolean(this.tokens && this.tokens.todayDay !== todayDay);
    const todayByProvider = todayOutdated ? {} : this.tokens?.todayByProvider || {};

    return (this.quotas?.cards || []).map((card) => {
      const customName = display.names[card.id]?.trim();
      const label = customName || card.label;
      const usageEntry = todayByProvider[card.provider] || null;
      return {
        ...card,
        label,
        stale: card.stale || this.quotasFailed,
        usage: usageEntry ? { today: usageEntry } : null,
        usageStale: this.tokensFailed || todayOutdated,
        windows: card.windows.map((w) => ({
          ...w,
          expired: Boolean(w.resetsAt && Date.parse(w.resetsAt) <= now),
        })),
      };
    });
  }

  projectOverview(): OverviewPayload {
    const now = this.clock();
    const settings = this.deps.getSettings();
    const display = displayFromSettings(settings);
    const timeZone = this.tokens?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const todayDay = localDayKey(now, timeZone);
    const todayOutdated = Boolean(this.tokens && this.tokens.todayDay !== todayDay);

    const allCards = this.allSubscriptions();
    const shownCards = selectAndOrderCards(allCards, display);

    const quotaState = !this.quotas
      ? "unavailable"
      : this.quotasFailed || now - Date.parse(this.quotas.observedAt) > 180_000
        ? "stale"
        : "ok";
    const tokenState = !this.tokens
      ? "unavailable"
      : this.tokensFailed || now - Date.parse(this.tokens.observedAt) > 180_000
        ? "stale"
        : "ok";

    return {
      schemaVersion: 1,
      source: "paseo",
      generatedAt: new Date(now).toISOString(),
      timezone: timeZone,
      hostLabel: this.hostLabel,
      sources: {
        quotas: { state: quotaState, observedAt: this.quotas?.observedAt || null },
        today: {
          state: todayOutdated && tokenState === "ok" ? "stale" : tokenState,
          observedAt: this.tokens?.observedAt || null,
          outdated: todayOutdated,
        },
        week: { state: tokenState, observedAt: this.tokens?.observedAt || null },
      },
      display,
      subscriptions: shownCards,
      usage: {
        today: todayOutdated ? null : this.tokens?.today || null,
        week: this.tokens?.week || null,
      },
      trend: this.tokens?.trend || [],
      rankings: this.tokens?.rankings || { models: [], providers: [], agents: [] },
    };
  }
}
