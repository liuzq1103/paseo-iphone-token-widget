import os from "node:os";
import type {
  CardActivity,
  DisplayOptions,
  ExternalQuotaFeedStatus,
  ExtraQuotaStatus,
  OverviewPayload,
  RefreshStrategy,
  SubscriptionCard,
} from "../shared/types";
import { resolveEffectiveExtraFeeds, type WidgetSettings } from "../shared/settings";
import { checkQuotaFeedUrl } from "./network";
import {
  fetchExternalQuotaFeed,
  fetchPaseoQuotas,
  mergeQuotaCards,
  type PaseoServerApi,
  type QuotaFetchResult,
} from "./quotas";
import { readJsonFile, resolveFeedToken, writeAtomicJson, type StoredSecrets } from "./state";
import { localDayKey, scanLocalTokens, type TokenAggregationResult } from "./tokens";

export interface LiveProviderActivity {
  runningCount: number;
  lastActiveAt: string | null;
  activeModel: string | null;
}

function hostPortLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).host || rawUrl.slice(0, 28);
  } catch {
    return rawUrl.trim().slice(0, 28);
  }
}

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
  primaryQuotas?: QuotaFetchResult | null;
  extraQuotas?: SubscriptionCard[];
  tokens: TokenAggregationResult | null;
}

export interface CollectorDeps {
  snapshotFile: string;
  tokenCacheFile: string;
  getPaseoApi: () => PaseoServerApi | null;
  getSettings: () => WidgetSettings;
  getSecrets?: () => StoredSecrets;
  hostLabel?: string;
  fetchQuotas?: (
    paseo: PaseoServerApi | null,
    nowMs: number,
    options?: { forceRefresh?: boolean },
  ) => Promise<QuotaFetchResult>;
  fetchExtraFeed?: (url: string, token?: string, nowMs?: number) => Promise<SubscriptionCard[]>;
  scanTokens?: (cacheFile: string, nowMs: number) => Promise<TokenAggregationResult>;
  getLiveActivity?: () => Promise<Record<string, LiveProviderActivity>>;
  onUpdated?: (overview: OverviewPayload) => void;
  clock?: () => number;
}

export function rowOrder(display: DisplayOptions): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const combined = [
    ...(Array.isArray(display.subscriptionOrder) ? display.subscriptionOrder : []),
    ...(Array.isArray(display.subscriptions) ? display.subscriptions : []).filter((entry) => entry !== "*"),
    ...(Array.isArray(display.subscriptionHidden) ? display.subscriptionHidden : []),
  ];
  for (const entry of combined) {
    if (typeof entry !== "string" || !entry || seen.has(entry)) continue;
    seen.add(entry);
    ordered.push(entry);
  }
  return ordered;
}

export function orderAllCards(cards: SubscriptionCard[], display: DisplayOptions): SubscriptionCard[] {
  const order = rowOrder(display);
  if (order.length === 0) return [...cards];

  const rankOf = (card: SubscriptionCard): number => {
    const exact = order.indexOf(card.id);
    if (exact >= 0) return exact;
    const byFamily = order.indexOf(card.provider);
    if (byFamily >= 0) return byFamily;
    return order.length;
  };

  return cards
    .map((card, index) => ({ card, index, rank: rankOf(card) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
    .map((entry) => entry.card);
}

export function selectAndOrderCards(
  cards: SubscriptionCard[],
  display: DisplayOptions,
): SubscriptionCard[] {
  const ordered = orderAllCards(cards, display);
  const list = display.subscriptions.length ? display.subscriptions : ["*"];
  const hidden = new Set(display.subscriptionHidden);
  const followAll = list.includes("*");

  const isShown = (card: SubscriptionCard): boolean => {
    if (hidden.has(card.id) || hidden.has(card.provider)) return false;
    if (followAll) return true;
    return list.includes(card.id) || list.includes(card.provider);
  };

  const visible = ordered.filter(isShown);
  if (visible.length > 0) return visible;
  return ordered.length > 0 ? [ordered[0]] : [];
}

export function sanitizeForCloud(overview: OverviewPayload): OverviewPayload {
  const familyCounter = new Map<string, number>();
  const idMap = new Map<string, string>();
  const sanitizedCards = overview.subscriptions.map((card) => {
    const count = (familyCounter.get(card.provider) || 0) + 1;
    familyCounter.set(card.provider, count);
    const hasCustomName = Boolean(overview.display.names[card.id]);
    const label = hasCustomName
      ? card.label
      : card.account
        ? `${card.vendor} #${count}`
        : card.vendor;
    const nextId = card.account ? `${card.provider}#${count}` : card.id;
    idMap.set(card.id, nextId);
    const {
      availableOrigins: _ao,
      duplicateKey: _dk,
      activity: _act,
      sourceName: _sn,
      ...restCard
    } = card;
    return {
      ...restCard,
      id: nextId,
      account: null,
      label,
      error: null,
    };
  });

  const rawCard = overview.display.widgetCard || "";
  const remappedWidgetCard = idMap.get(rawCard) ?? (rawCard.split("@")[0] || "");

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
      widgetCard: remappedWidgetCard,
    },
    subscriptions: sanitizedCards,
  };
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

export class UsageCollector {
  private quotas: QuotaFetchResult | null = null;
  private primaryQuotas: QuotaFetchResult | null = null;
  private extraQuotas: SubscriptionCard[] = [];
  private tokens: TokenAggregationResult | null = null;
  private quotasFailed = false;
  private tokensFailed = false;
  private extraFeedError = "";
  private extraFeedCount = 0;
  private extraFeedResults = new Map<string, { count: number; error: string }>();
  private liveActivity: Record<string, LiveProviderActivity> = {};
  private lastAutoRetryAt = 0;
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
      this.primaryQuotas =
        saved.primaryQuotas ??
        (saved.quotas
          ? {
              observedAt: saved.quotas.observedAt,
              via: saved.quotas.via,
              cards: saved.quotas.cards.filter(
                (c) => c.origin !== "extra-feed" && !c.id.endsWith("@extra"),
              ),
            }
          : null);
      this.extraQuotas =
        saved.extraQuotas ??
        (saved.quotas ? saved.quotas.cards.filter((c) => c.origin === "extra-feed") : []);
      this.tokens = saved.tokens;
      // Loaded from disk -> mark stale until a live read completes.
      if (this.quotas) this.quotasFailed = true;
      if (this.tokens) this.tokensFailed = true;
    }
  }

  remerge(): void {
    if (!this.primaryQuotas && this.extraQuotas.length === 0 && !this.quotas) return;
    const now = this.clock();
    const settings = this.deps.getSettings();
    const previousCards = this.quotas?.cards || [];
    const basePrimary =
      this.primaryQuotas?.cards ||
      previousCards.filter((c) => c.origin !== "extra-feed" && !c.id.endsWith("@extra"));
    this.quotas = {
      observedAt: this.primaryQuotas?.observedAt || this.quotas?.observedAt || new Date(now).toISOString(),
      via: this.primaryQuotas?.via || this.quotas?.via || "sdk",
      cards: mergeQuotaCards(
        basePrimary,
        this.extraQuotas,
        previousCards,
        now,
        settings.sourcePreference,
      ),
    };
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

  extraQuotaStatus(): ExtraQuotaStatus {
    const settings = this.deps.getSettings();
    const secrets = this.deps.getSecrets?.() ?? {};
    const effective = resolveEffectiveExtraFeeds(settings);
    const feeds: ExternalQuotaFeedStatus[] = effective.map((feed) => {
      const checked = checkQuotaFeedUrl(feed.url);
      const res = this.extraFeedResults.get(feed.id);
      const hasToken = Boolean(resolveFeedToken(secrets, feed.id, effective.length === 1));
      return {
        id: feed.id,
        name: feed.name.trim(),
        url: checked.ok && !checked.empty ? checked.url : feed.url.trim(),
        enabled: feed.enabled,
        hasToken,
        count: res?.count ?? 0,
        error: res?.error ?? "",
      };
    });
    const firstEnabled = feeds.find((f) => f.enabled && f.url);
    return {
      extraFeedConfigured: Boolean(firstEnabled),
      extraFeedUrl: firstEnabled?.url || settings.extraQuotaUrl.trim(),
      hasExtraFeedToken:
        feeds.some((f) => f.hasToken) || Boolean(secrets.extraQuotaToken?.trim()),
      extraFeedError: this.extraFeedError,
      extraFeedCount: this.extraFeedCount,
      feeds,
    };
  }

  async refresh(forceQuotas = false): Promise<void> {
    if (this.pending) {
      return this.pending;
    }
    const run = (async () => {
      const now = this.clock();
      const settings = this.deps.getSettings();
      const secrets = this.deps.getSecrets?.() ?? {};
      const previousCards = this.quotas?.cards || [];

      const quotaFn =
        this.deps.fetchQuotas ??
        ((api, ts, opts) => fetchPaseoQuotas(api, ts, opts));
      const tokenFn =
        this.deps.scanTokens ??
        ((cacheFile, ts) => scanLocalTokens({ cacheFile, nowMs: ts }));
      const liveFn: () => Promise<Record<string, LiveProviderActivity>> =
        this.deps.getLiveActivity ?? (async () => ({}));

      const feeds = resolveEffectiveExtraFeeds(settings);
      const activeIds = new Set(feeds.map((f) => f.id));
      for (const existingId of this.extraFeedResults.keys()) {
        if (!activeIds.has(existingId)) this.extraFeedResults.delete(existingId);
      }

      const runExtraFeeds = async (): Promise<SubscriptionCard[]> => {
        if (feeds.length === 0) {
          this.extraFeedError = "";
          this.extraFeedCount = 0;
          return [];
        }
        const fn =
          this.deps.fetchExtraFeed ??
          ((u, tok, ts) => fetchExternalQuotaFeed(u, tok, fetch, ts));

        const results = await Promise.allSettled(
          feeds.map(async (feed, index) => {
            if (!feed.enabled || !feed.url.trim()) {
              this.extraFeedResults.set(feed.id, { count: 0, error: "" });
              return [] as SubscriptionCard[];
            }
            const feedCheck = checkQuotaFeedUrl(feed.url);
            if (!feedCheck.ok) {
              throw new Error(feedCheck.error);
            }
            if (feedCheck.empty) {
              this.extraFeedResults.set(feed.id, { count: 0, error: "" });
              return [] as SubscriptionCard[];
            }
            const token = resolveFeedToken(secrets, feed.id, feeds.length === 1);
            const rawCards = await fn(feedCheck.url, token, now);
            const sourceLabel = feed.name.trim() || hostPortLabel(feedCheck.url) || `#${index + 1}`;
            const tagged = rawCards.map((c) => ({ ...c, sourceName: sourceLabel }));
            this.extraFeedResults.set(feed.id, { count: tagged.length, error: "" });
            return tagged;
          }),
        );

        const combinedCards: SubscriptionCard[] = [];
        const errors: string[] = [];
        results.forEach((res, idx) => {
          const feed = feeds[idx];
          if (res.status === "fulfilled") {
            combinedCards.push(...res.value);
          } else {
            const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
            this.extraFeedResults.set(feed.id, { count: 0, error: msg });
            const label = feed.name.trim() || hostPortLabel(feed.url) || `#${idx + 1}`;
            errors.push(`${label}: ${msg}`);
          }
        });

        this.extraFeedCount = combinedCards.length;
        this.extraFeedError = errors.join(" | ");
        return combinedCards;
      };

      const [quotaRes, tokenRes, extraRes, liveRes] = await Promise.allSettled([
        quotaFn(this.deps.getPaseoApi(), now, { forceRefresh: forceQuotas }),
        tokenFn(this.deps.tokenCacheFile, now),
        runExtraFeeds(),
        liveFn(),
      ]);

      if (liveRes.status === "fulfilled" && liveRes.value && typeof liveRes.value === "object") {
        this.liveActivity = liveRes.value;
      }

      const supplementalCards: SubscriptionCard[] = [];
      if (extraRes.status === "fulfilled") {
        supplementalCards.push(...extraRes.value);
      } else {
        this.extraFeedError =
          extraRes.reason instanceof Error ? extraRes.reason.message : String(extraRes.reason);
      }
      this.extraQuotas = supplementalCards;

      if (quotaRes.status === "fulfilled") {
        let paseoResult = quotaRes.value;
        const hasErrorCard = paseoResult.cards.some(
          (c) => c.status === "error" || (c.status === "available" && c.windows.length === 0),
        );
        if (!forceQuotas && hasErrorCard && now - this.lastAutoRetryAt >= 90_000) {
          this.lastAutoRetryAt = now;
          try {
            const retried = await quotaFn(this.deps.getPaseoApi(), now, { forceRefresh: true });
            const prevAvail = paseoResult.cards.filter((c) => c.status === "available").length;
            const nextAvail = retried.cards.filter((c) => c.status === "available").length;
            if (nextAvail >= prevAvail) {
              paseoResult = retried;
            }
          } catch {
            // Keep first result if background refresh retry fails
          }
        }
        this.primaryQuotas = paseoResult;
        this.quotas = {
          observedAt: paseoResult.observedAt,
          via: paseoResult.via,
          cards: mergeQuotaCards(
            paseoResult.cards,
            supplementalCards,
            previousCards,
            now,
            settings.sourcePreference,
          ),
        };
        this.quotasFailed = false;
      } else {
        this.quotasFailed = true;
        if (supplementalCards.length > 0 || previousCards.length > 0) {
          const fallbackPrimary =
            this.primaryQuotas?.cards ||
            previousCards.filter((c) => c.origin !== "extra-feed" && !c.id.endsWith("@extra"));
          this.quotas = {
            observedAt: this.quotas?.observedAt || new Date(now).toISOString(),
            via: this.quotas?.via || "sdk",
            cards: mergeQuotaCards(
              fallbackPrimary,
              supplementalCards,
              previousCards,
              now,
              settings.sourcePreference,
            ),
          };
        }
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
        primaryQuotas: this.primaryQuotas,
        extraQuotas: this.extraQuotas,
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
    const weekByProvider = this.tokens?.weekByProvider || {};
    const tokenActivityByProvider = this.tokens?.activityByProvider || {};

    return (this.quotas?.cards || []).map((card) => {
      const customName = display.names[card.id]?.trim();
      const label = customName || card.label;
      const todayEntry = todayByProvider[card.provider] || null;
      const weekEntry = weekByProvider[card.provider] || null;
      const usage =
        todayEntry || weekEntry
          ? {
              today: todayEntry || { totalTokens: 0, requests: 0 },
              ...(weekEntry ? { week: weekEntry } : {}),
            }
          : null;

      const live = this.liveActivity[card.provider];
      const tokAct = tokenActivityByProvider[card.provider];
      const liveMs = live?.lastActiveAt ? Date.parse(live.lastActiveAt) : 0;
      const tokMs = tokAct?.lastActiveAt ? Date.parse(tokAct.lastActiveAt) : 0;
      const validLiveMs = Number.isFinite(liveMs) ? liveMs : 0;
      const validTokMs = Number.isFinite(tokMs) ? tokMs : 0;
      const lastMs = Math.max(validLiveMs, validTokMs);
      const lastActiveAt = lastMs > 0 ? new Date(lastMs).toISOString() : null;
      const runningCount = live?.runningCount || 0;
      const activeModel =
        runningCount > 0 && live?.activeModel
          ? live.activeModel
          : validLiveMs >= validTokMs && live?.activeModel
            ? live.activeModel
            : tokAct?.lastModel || live?.activeModel || null;
      const state: CardActivity["state"] =
        runningCount > 0 || (lastMs > 0 && now - lastMs <= 5 * 60_000)
          ? "active"
          : lastMs > 0 && now - lastMs <= 24 * 60 * 60_000
            ? "recent"
            : "idle";

      return {
        ...card,
        label,
        stale: card.stale || this.quotasFailed,
        usage,
        usageStale: this.tokensFailed || todayOutdated,
        activity: {
          state,
          runningCount,
          lastActiveAt,
          activeModel,
        },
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
