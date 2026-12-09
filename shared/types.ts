import { z } from "zod";

export const ConnectionModeSchema = z.enum(["tailscale", "lan", "custom", "cloud"]);
export type ConnectionMode = z.infer<typeof ConnectionModeSchema>;

export const CloudProviderSchema = z.enum(["github-gist", "webhook"]);
export type CloudProvider = z.infer<typeof CloudProviderSchema>;

export const RefreshStrategySchema = z.enum(["smart", "1m", "2m", "5m"]);
export type RefreshStrategy = z.infer<typeof RefreshStrategySchema>;

export const WidgetModeSchema = z.enum(["remaining", "used"]);
export type WidgetMode = z.infer<typeof WidgetModeSchema>;

export const LanguagePreferenceSchema = z.enum(["auto", "zh-CN", "en"]);
export type LanguagePreference = z.infer<typeof LanguagePreferenceSchema>;

export const UsageToneSchema = z.enum(["default", "ok", "warning", "danger"]);
export type UsageTone = z.infer<typeof UsageToneSchema>;

export const QuotaWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string().optional(),
  remainingPercent: z.number().nullable(),
  usedPercent: z.number().nullable(),
  resetsAt: z.string().nullable(),
  durationSeconds: z.number().nullable().optional(),
  expired: z.boolean().optional(),
  tone: UsageToneSchema.optional(),
});
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

export const UsageMetricsSchema = z.object({
  requests: z.number(),
  errors: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  reasoningTokens: z.number(),
  totalTokens: z.number(),
  cacheHitPercent: z.number().nullable(),
});
export type UsageMetrics = z.infer<typeof UsageMetricsSchema>;

export const CardTodayUsageSchema = z.object({
  today: z.object({
    totalTokens: z.number(),
    requests: z.number(),
  }),
  week: z
    .object({
      totalTokens: z.number(),
      requests: z.number(),
    })
    .optional(),
});
export type CardTodayUsage = z.infer<typeof CardTodayUsageSchema>;

export const CardActivitySchema = z.object({
  state: z.enum(["active", "recent", "idle"]),
  runningCount: z.number().int().min(0),
  lastActiveAt: z.string().nullable(),
  activeModel: z.string().nullable(),
});
export type CardActivity = z.infer<typeof CardActivitySchema>;

export const CardOriginSchema = z.enum(["paseo", "extra-feed"]);
export type CardOrigin = z.infer<typeof CardOriginSchema>;

export const SourcePreferenceSchema = z.enum(["auto", "paseo", "extra-feed", "both"]);
export type SourcePreference = z.infer<typeof SourcePreferenceSchema>;

export const SubscriptionCardSchema = z.object({
  id: z.string(),
  provider: z.string(),
  vendor: z.string(),
  label: z.string(),
  account: z.string().nullable(),
  plan: z.string(),
  status: z.enum(["available", "unavailable", "error"]),
  origin: CardOriginSchema.optional(),
  sourceName: z.string().optional(),
  availableOrigins: z.array(CardOriginSchema).optional(),
  duplicateKey: z.string().optional(),
  error: z.string().nullable().optional(),
  stale: z.boolean(),
  updatedAt: z.string().nullable(),
  windows: z.array(QuotaWindowSchema),
  usage: CardTodayUsageSchema.nullable(),
  usageStale: z.boolean().optional(),
  activity: CardActivitySchema.optional(),
});
export type SubscriptionCard = z.infer<typeof SubscriptionCardSchema>;

export const SourceStatusSchema = z.object({
  state: z.enum(["ok", "stale", "unavailable"]),
  observedAt: z.string().nullable(),
  outdated: z.boolean().optional(),
});
export type SourceStatus = z.infer<typeof SourceStatusSchema>;

export const TrendPointSchema = z.object({
  date: z.string(),
  label: z.string(),
  totalTokens: z.number(),
  requests: z.number(),
});
export type TrendPoint = z.infer<typeof TrendPointSchema>;

export const RankingRowSchema = z.object({
  id: z.string(),
  label: z.string(),
  totalTokens: z.number(),
  requests: z.number(),
});
export type RankingRow = z.infer<typeof RankingRowSchema>;

export const DisplayOptionsSchema = z.object({
  subscriptions: z.array(z.string()),
  subscriptionHidden: z.array(z.string()),
  subscriptionOrder: z.array(z.string()),
  widgetMode: WidgetModeSchema,
  widgetCard: z.string(),
  names: z.record(z.string(), z.string()),
});
export type DisplayOptions = z.infer<typeof DisplayOptionsSchema>;

export const OverviewPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  source: z.literal("paseo"),
  cloudMode: z.boolean().optional(),
  generatedAt: z.string(),
  timezone: z.string(),
  hostLabel: z.string(),
  sources: z.object({
    quotas: SourceStatusSchema,
    today: SourceStatusSchema,
    week: SourceStatusSchema,
  }),
  display: DisplayOptionsSchema,
  subscriptions: z.array(SubscriptionCardSchema),
  usage: z.object({
    today: UsageMetricsSchema.nullable(),
    week: UsageMetricsSchema.nullable(),
  }),
  trend: z.array(TrendPointSchema),
  rankings: z.object({
    models: z.array(RankingRowSchema),
    providers: z.array(RankingRowSchema),
    agents: z.array(RankingRowSchema),
  }),
});
export type OverviewPayload = z.infer<typeof OverviewPayloadSchema>;

export const DeviceSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  createdAt: z.string().nullable(),
  lastAccessAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
});
export type DeviceSummary = z.infer<typeof DeviceSummarySchema>;

export const TailscalePeerSchema = z.object({
  name: z.string(),
  ips: z.array(z.string()),
  path: z.string(),
  online: z.boolean(),
});
export type TailscalePeer = z.infer<typeof TailscalePeerSchema>;

export const LanCandidateSchema = z.object({
  name: z.string(),
  kind: z.string(),
  addresses: z.array(z.string()),
});
export type LanCandidate = z.infer<typeof LanCandidateSchema>;

export const DirectStatusSchema = z.object({
  running: z.boolean(),
  listenHost: z.string(),
  port: z.number(),
  serviceUrl: z.string(),
  pairingUrl: z.string(),
  pairingCodeExpiresInSec: z.number(),
  tailscale: z.object({
    installed: z.boolean(),
    connected: z.boolean(),
    ip: z.string(),
    dnsName: z.string(),
    iosPeers: z.array(TailscalePeerSchema),
    error: z.string(),
  }),
  lanCandidates: z.array(LanCandidateSchema),
  error: z.string(),
});
export type DirectStatus = z.infer<typeof DirectStatusSchema>;

export const CloudStatusSchema = z.object({
  enabled: z.boolean(),
  provider: CloudProviderSchema,
  configured: z.boolean(),
  gistId: z.string(),
  gistFileName: z.string(),
  gistRawUrl: z.string(),
  webhookPushUrl: z.string(),
  webhookPullUrl: z.string(),
  hasPushToken: z.boolean(),
  hasPullToken: z.boolean(),
  pushIntervalSec: z.number(),
  lastPushAt: z.string().nullable(),
  lastPushOk: z.boolean().nullable(),
  lastPushError: z.string(),
  lastPushHash: z.string(),
});
export type CloudStatus = z.infer<typeof CloudStatusSchema>;

export const ExternalQuotaFeedConfigSchema = z.object({
  id: z.string().min(1).max(32),
  name: z.string().max(32).default(""),
  url: z.string().default(""),
  enabled: z.boolean().default(true),
});
export type ExternalQuotaFeedConfig = z.infer<typeof ExternalQuotaFeedConfigSchema>;

export const ExternalQuotaFeedStatusSchema = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  enabled: z.boolean(),
  hasToken: z.boolean(),
  count: z.number(),
  error: z.string(),
});
export type ExternalQuotaFeedStatus = z.infer<typeof ExternalQuotaFeedStatusSchema>;

export const ExtraQuotaStatusSchema = z.object({
  extraFeedConfigured: z.boolean(),
  extraFeedUrl: z.string(),
  hasExtraFeedToken: z.boolean(),
  extraFeedError: z.string(),
  extraFeedCount: z.number(),
  feeds: z.array(ExternalQuotaFeedStatusSchema).default([]),
});
export type ExtraQuotaStatus = z.infer<typeof ExtraQuotaStatusSchema>;

export const WidgetStatusPayloadSchema = z.object({
  overview: OverviewPayloadSchema,
  allSubscriptions: z.array(SubscriptionCardSchema),
  shownIds: z.array(z.string()),
  direct: DirectStatusSchema,
  cloud: CloudStatusSchema,
  extraQuota: ExtraQuotaStatusSchema,
  devices: z.array(DeviceSummarySchema),
  qrSvg: z.string(),
  qrTargetLabel: z.string(),
  qrContainsSecret: z.boolean(),
  pairingPayload: z.string(),
});
export type WidgetStatusPayload = z.infer<typeof WidgetStatusPayloadSchema>;
