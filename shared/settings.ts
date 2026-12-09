import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import {
  CloudProviderSchema,
  ConnectionModeSchema,
  ExternalQuotaFeedConfigSchema,
  type ExternalQuotaFeedConfig,
  LanguagePreferenceSchema,
  RefreshStrategySchema,
  SourcePreferenceSchema,
  WidgetModeSchema,
} from "./types";

export const DEFAULT_DIRECT_PORT = 8792;
export const DEFAULT_GIST_FILENAME = "paseo-usage-snapshot.json";

export const WidgetSettingsSchema = z.object({
  connectionMode: ConnectionModeSchema.default("tailscale"),
  directPort: z.number().int().min(1024).max(65535).default(DEFAULT_DIRECT_PORT),
  lanAddress: z.string().default(""),
  customExternalUrl: z.string().default(""),
  refreshStrategy: RefreshStrategySchema.default("smart"),
  widgetMode: WidgetModeSchema.default("remaining"),
  language: LanguagePreferenceSchema.default("auto"),
  widgetCard: z.string().default(""),
  subscriptions: z.array(z.string()).default(["*"]),
  subscriptionHidden: z.array(z.string()).default([]),
  subscriptionOrder: z.array(z.string()).default([]),
  names: z.record(z.string(), z.string()).default({}),
  sourcePreference: z.record(z.string(), SourcePreferenceSchema).default({}),
  cloudEnabled: z.boolean().default(false),
  cloudProvider: CloudProviderSchema.default("github-gist"),
  gistId: z.string().default(""),
  gistFileName: z.string().default(DEFAULT_GIST_FILENAME),
  webhookPushUrl: z.string().default(""),
  webhookPullUrl: z.string().default(""),
  webhookMethod: z.enum(["POST", "PUT"]).default("POST"),
  cloudPushIntervalSec: z.number().int().min(60).max(3600).default(180),
  extraQuotaUrl: z.string().default(""),
  extraQuotaFeeds: z.array(ExternalQuotaFeedConfigSchema).default([]),
});

export type WidgetSettings = z.infer<typeof WidgetSettingsSchema>;

export function resolveEffectiveExtraFeeds(
  settings: Pick<WidgetSettings, "extraQuotaFeeds" | "extraQuotaUrl">,
): ExternalQuotaFeedConfig[] {
  if (settings.extraQuotaFeeds.length > 0) {
    return settings.extraQuotaFeeds;
  }
  const legacyUrl = settings.extraQuotaUrl.trim();
  if (legacyUrl) {
    return [{ id: "legacy", name: "", url: legacyUrl, enabled: true }];
  }
  return [];
}

export const widgetSettings = defineSettings({
  id: "widget",
  scope: "host",
  version: 1,
  schema: WidgetSettingsSchema,
});
