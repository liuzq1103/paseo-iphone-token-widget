import {
  type PluginScreenProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Icon,
  ProviderIcon,
  ScrollView,
  TextInput,
  copyText,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import {
  deviceActionRpc,
  getScriptRpc,
  getStatusRpc,
  refreshDataRpc,
  rotatePairingRpc,
  testConnectionRpc,
} from "../shared/rpc";
import { applyOrderIds, computeDragTargetIndex, type DragItemLayout } from "../shared/drag";
import { widgetSettings, type WidgetSettings } from "../shared/settings";
import type {
  CloudProvider,
  ConnectionMode,
  LanguagePreference,
  QuotaWindow,
  RefreshStrategy,
  SourcePreference,
  SubscriptionCard,
} from "../shared/types";
import { useWidgetI18n, type WidgetMessageKey } from "./i18n";

interface WidgetScreenProps extends PluginScreenProps {
  onOpenSettings?: () => void;
}

const MODE_OPTIONS: ReadonlyArray<{ value: ConnectionMode; labelKey: WidgetMessageKey }> = [
  { value: "tailscale", labelKey: "pairing.modeTailscale" },
  { value: "lan", labelKey: "pairing.modeLan" },
  { value: "custom", labelKey: "pairing.modeHttps" },
  { value: "cloud", labelKey: "pairing.modeCloud" },
];

const REFRESH_OPTIONS: ReadonlyArray<{ value: RefreshStrategy; labelKey: WidgetMessageKey }> = [
  { value: "smart", labelKey: "config.smart" },
  { value: "1m", labelKey: "config.m1" },
  { value: "2m", labelKey: "config.m2" },
  { value: "5m", labelKey: "config.m5" },
];

const SOURCE_PREF_OPTIONS: ReadonlyArray<{
  value: SourcePreference;
  labelKey: WidgetMessageKey;
  toastKey: WidgetMessageKey;
}> = [
  { value: "auto", labelKey: "cards.prefAuto", toastKey: "cards.prefToastAuto" },
  { value: "paseo", labelKey: "cards.prefPaseo", toastKey: "cards.prefToastPaseo" },
  { value: "extra-feed", labelKey: "cards.prefExtra", toastKey: "cards.prefToastExtra" },
  { value: "both", labelKey: "cards.prefBoth", toastKey: "cards.prefToastBoth" },
];

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: LanguagePreference; labelKey: WidgetMessageKey }> = [
  { value: "auto", labelKey: "header.langAuto" },
  { value: "zh-CN", labelKey: "header.langZh" },
  { value: "en", labelKey: "header.langEn" },
];

function compactNumber(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return "-";
  if (val >= 1e9) return `${(val / 1e9).toFixed(2).replace(/\.?0+$/, "")}B`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(val));
}

function formatClock(iso: string | null | undefined): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "-";
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function WidgetScreen({ theme, host, layout, onOpenSettings }: WidgetScreenProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const settings = useSettings(widgetSettings);
  const languagePref: LanguagePreference =
    settings.status === "ready" ? settings.values.language : "auto";
  const { t } = useWidgetI18n(languagePref);

  const fetchStatus = useRpc(getStatusRpc);
  const callRefresh = useRpc(refreshDataRpc);
  const callRotate = useRpc(rotatePairingRpc);
  const callDevice = useRpc(deviceActionRpc);
  const callTest = useRpc(testConnectionRpc);
  const callGetScript = useRpc(getScriptRpc);

  const [manualToken, setManualToken] = useState<string>("");
  const [testBanner, setTestBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [customUrlDraft, setCustomUrlDraft] = useState<string | null>(null);
  const [gistIdDraft, setGistIdDraft] = useState<string | null>(null);
  const [gistFileDraft, setGistFileDraft] = useState<string | null>(null);
  const [webhookPushDraft, setWebhookPushDraft] = useState<string | null>(null);
  const [webhookPullDraft, setWebhookPullDraft] = useState<string | null>(null);
  const [editingNameId, setEditingNameId] = useState<string | null>(null);
  const [editingNameText, setEditingNameText] = useState<string>("");
  const [showInstallGuide, setShowInstallGuide] = useState<boolean>(false);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragDy, setDragDy] = useState<number>(0);
  const [dragHoverIndex, setDragHoverIndex] = useState<number | null>(null);
  const cardLayoutsRef = useRef<Record<string, DragItemLayout>>({});
  const respondersRef = useRef<Map<string, ReturnType<typeof PanResponder.create>>>(new Map());
  const dragStateRef = useRef<{
    cards: SubscriptionCard[];
    activeId: string | null;
    fromIndex: number;
    hoverIndex: number;
    startPageY: number;
    draggedHeight: number;
    onReorder: (from: number, to: number) => void;
  }>({
    cards: [],
    activeId: null,
    fromIndex: -1,
    hoverIndex: -1,
    startPageY: NaN,
    draggedHeight: 120,
    onReorder: () => {},
  });

  // Serialized settings save queue + reload-on-conflict retry so edits across screens never get dropped
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const revWaitersRef = useRef<Array<() => void>>([]);
  const settingsRevision = settings.status === "ready" ? settings.revision : "";

  useEffect(() => {
    const waiters = revWaitersRef.current.splice(0);
    for (const resolve of waiters) resolve();
  }, [settingsRevision]);

  const queueSettingsPatch = (
    updater: (prev: WidgetSettings) => WidgetSettings,
    successText?: string,
  ): Promise<boolean> => {
    const waitRevisionAdvance = (prevRev: string): Promise<void> =>
      new Promise<void>((resolve) => {
        if (settingsRef.current.status === "ready" && settingsRef.current.revision !== prevRev) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 600);
        revWaitersRef.current.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });

    const task = async (): Promise<boolean> => {
      let snap = settingsRef.current;
      if (snap.status !== "ready") {
        toast.error(t("status.settingsLoading"));
        return false;
      }
      const prevRev = snap.revision;
      let ok = await snap.save(updater(snap.values), prevRev);
      if (!ok) {
        await snap.reload();
        await waitRevisionAdvance(prevRev);
        snap = settingsRef.current;
        if (snap.status === "ready") {
          const retryRev = snap.revision;
          ok = await snap.save(updater(snap.values), retryRev);
          if (ok) await waitRevisionAdvance(retryRev);
        }
      } else {
        await waitRevisionAdvance(prevRev);
      }

      if (ok) {
        if (successText) toast.show(successText, { variant: "success" });
        void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
      } else {
        toast.error(settingsRef.current.saveError || t("status.saveRetryFailed"));
      }
      return ok;
    };

    const run = saveQueueRef.current.then(task, task);
    saveQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const statusQuery = useQuery({
    queryKey: ["widget-status", host.id],
    queryFn: () => fetchStatus({}),
    refetchInterval: 30_000,
  });

  const refreshMutation = useMutation({
    mutationFn: () => callRefresh({ forceQuotas: true }),
    onSuccess: (next) => {
      queryClient.setQueryData(["widget-status", host.id], next);
      toast.show(t("status.refreshedToast"), { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const rotateMutation = useMutation({
    mutationFn: () => callRotate({}),
    onSuccess: (next) => {
      queryClient.setQueryData(["widget-status", host.id], next);
      toast.show(t("pairing.toastRotated"), { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const deviceMutation = useMutation({
    mutationFn: (input: { action: "create" | "revoke" | "delete"; id?: string; name?: string }) =>
      callDevice(input),
    onSuccess: (res, vars) => {
      if (vars.action === "create" && res.createdToken) {
        setManualToken(res.createdToken);
        toast.show(t("devices.toastTokenIssued"), { variant: "success" });
      } else {
        toast.show(t("devices.toastDevicesUpdated"), { variant: "info" });
      }
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const testMutation = useMutation({
    mutationFn: (target: "direct" | "cloud-push" | "cloud-pull") => callTest({ target }),
    onSuccess: (res) => {
      const msg = res.ok
        ? `${res.detail} (${res.latencyMs}ms)`
        : t("pairing.testErrorPrefix", { detail: res.detail, error: res.error || "Failed" });
      setTestBanner({ ok: res.ok, text: msg });
      if (res.ok) toast.show(msg, { variant: "success" });
      else toast.error(msg);
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const copyScriptMutation = useMutation({
    mutationFn: async (input: { kind: "widget" | "setup"; embedConfig: boolean }) => {
      const res = await callGetScript(input);
      await copyText(res.content);
      return res;
    },
    onSuccess: (res) => {
      toast.show(
        res.containsSecret
          ? t("scripts.toastCopiedWidgetSecret", { file: res.filename })
          : t("scripts.toastCopiedWidget", { file: res.filename }),
        { variant: "success" },
      );
    },
    onError: () => toast.error(t("pairing.toastCopyFail")),
  });

  const styles = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: theme.colors.surface0,
        },
        container: {
          padding: layout.compact ? 14 : 20,
          gap: 16,
        },
        headerRow: {
          flexDirection: (layout.compact ? "column" : "row") as "column" | "row",
          justifyContent: "space-between",
          alignItems: (layout.compact ? "flex-start" : "center") as "flex-start" | "center",
          gap: 12,
        },
        titleGroup: {
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 10,
        },
        title: {
          color: theme.colors.foreground,
          fontSize: 20,
          fontWeight: "700",
        },
        statusPill: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        statusDot: {
          width: 7,
          height: 7,
          borderRadius: 4,
        },
        hostBadge: {
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 6,
          backgroundColor: theme.colors.surface2,
        },
        actionsRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
        },
        mainGrid: {
          flexDirection: (layout.compact ? "column" : "row") as "column" | "row",
          gap: 16,
          alignItems: "flex-start",
        },
        primaryPane: {
          flex: layout.compact ? undefined : 1.35,
          width: layout.compact ? "100%" : undefined,
          minWidth: 0,
          gap: 14,
        },
        sideDock: {
          width: layout.compact ? "100%" : 348,
          flexShrink: 0,
          gap: 14,
        },
        surfaceCard: {
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 12,
          padding: 14,
          gap: 12,
        },
        sectionHeader: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        },
        sectionTitle: {
          color: theme.colors.foreground,
          fontSize: 15,
          fontWeight: "600",
        },
        kpiRow: {
          flexDirection: "row",
          gap: 12,
        },
        kpiTile: {
          flex: 1,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 12,
          paddingHorizontal: 14,
          paddingVertical: 12,
          gap: 4,
        },
        kpiValue: {
          color: theme.colors.foreground,
          fontSize: 22,
          fontWeight: "700",
          fontVariant: ["tabular-nums"],
        },
        controlRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        },
        controlLabel: {
          color: theme.colors.foregroundMuted,
          fontSize: 13,
          fontWeight: "500",
        },
        segmentedWrap: {
          flexDirection: "row",
          flexWrap: "wrap",
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          padding: 3,
          gap: 3,
        },
        segmentedItem: {
          paddingHorizontal: 9,
          paddingVertical: 5,
          borderRadius: 6,
        },
        segmentedItemActive: {
          backgroundColor: theme.colors.accent,
        },
        pill: {
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          borderRadius: 999,
          paddingHorizontal: 11,
          paddingVertical: 5,
        },
        pillActive: {
          backgroundColor: theme.colors.accent,
          borderColor: theme.colors.accent,
        },
        subCard: {
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 11,
          padding: 11,
          gap: 8,
        },
        cardsList: {
          gap: 10,
        },
        subCardDragging: {
          borderColor: theme.colors.accent,
          zIndex: 50,
          elevation: 6,
          opacity: 0.96,
        },
        subTopRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        },
        subTitleRow: {
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
          flex: 1,
          minWidth: 0,
        },
        subRightRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          flexShrink: 0,
        },
        pctText: {
          fontSize: 16,
          fontWeight: "700",
          fontVariant: ["tabular-nums"],
          marginRight: 2,
        },
        checkboxBox: {
          width: 18,
          height: 18,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          alignItems: "center",
          justifyContent: "center",
        },
        checkboxBoxChecked: {
          backgroundColor: theme.colors.accent,
          borderColor: theme.colors.accent,
        },
        gripHandle: {
          paddingHorizontal: 5,
          paddingVertical: 5,
          borderRadius: 6,
          backgroundColor: theme.colors.surface2,
          cursor: "pointer",
        },
        activeBadge: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          borderWidth: 1,
          borderColor: theme.colors.statusSuccess,
          backgroundColor: theme.colors.surface2,
          borderRadius: 999,
          paddingHorizontal: 7,
          paddingVertical: 2,
        },
        activeDot: {
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: theme.colors.statusSuccess,
        },
        windowsGrid: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
        },
        windowTile: {
          backgroundColor: theme.colors.surface2,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 7,
          gap: 4,
        },
        windowTileHalf: {
          flexBasis: "48%",
          flexGrow: 1,
          minWidth: 190,
        },
        windowTileFull: {
          width: "100%",
        },
        windowBarTrack: {
          height: 5,
          backgroundColor: theme.colors.surface0,
          borderRadius: 3,
          overflow: "hidden",
        },
        tagChip: {
          backgroundColor: theme.colors.surface2,
          borderRadius: 5,
          paddingHorizontal: 6,
          paddingVertical: 2,
        },
        barTrack: {
          height: 6,
          backgroundColor: theme.colors.surface2,
          borderRadius: 4,
          overflow: "hidden",
        },
        metaRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        },
        duplicateBar: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          paddingTop: 8,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
        },
        renameBar: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingTop: 8,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
        },
        textInput: {
          flex: 1,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.foreground,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 7,
          fontSize: 13,
        },
        inputBlock: {
          backgroundColor: theme.colors.surface2,
          color: theme.colors.foreground,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 7,
          fontSize: 13,
        },
        btnPrimary: {
          backgroundColor: theme.colors.accent,
          paddingHorizontal: 13,
          paddingVertical: 8,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        },
        btnPrimaryText: {
          color: theme.colors.accentForeground,
          fontSize: 13,
          fontWeight: "600",
        },
        btnSecondary: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          paddingHorizontal: 11,
          paddingVertical: 7,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        },
        btnSecondaryText: {
          color: theme.colors.foreground,
          fontSize: 13,
          fontWeight: "500",
        },
        btnMini: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 6,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
        },
        btnMiniAccent: {
          backgroundColor: theme.colors.accent,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 6,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
        },
        qrWrap: {
          backgroundColor: "#ffffff",
          padding: 12,
          borderRadius: 12,
          alignSelf: "center",
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        calloutWarn: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusWarning,
          borderRadius: 8,
          padding: 10,
          gap: 6,
        },
        calloutOk: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusSuccess,
          borderRadius: 8,
          padding: 10,
          gap: 6,
        },
        calloutErr: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusDanger,
          borderRadius: 8,
          padding: 10,
          gap: 6,
        },
        deviceRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingTop: 10,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          gap: 8,
        },
        muted: {
          color: theme.colors.foregroundMuted,
          fontSize: 12,
        },
        bodyText: {
          color: theme.colors.foreground,
          fontSize: 13,
          lineHeight: 19,
        },
      }),
    [theme, layout.compact],
  );

  const formatReset = (win: QuotaWindow): string => {
    if (win.expired) return t("reset.expired");
    if (!win.resetsAt) return t("reset.unknown");
    const mins = Math.ceil((Date.parse(win.resetsAt) - Date.now()) / 60_000);
    if (mins <= 0) return t("reset.expired");
    if (mins < 60) return t("reset.mins", { m: mins });
    if (mins < 1440) return t("reset.hoursMins", { h: Math.floor(mins / 60), m: mins % 60 });
    return t("reset.daysHours", { d: Math.floor(mins / 1440), h: Math.floor((mins % 1440) / 60) });
  };

  const data = statusQuery.data;
  const readyValues = settings.status === "ready" ? settings.values : null;
  const activeMode: ConnectionMode = readyValues?.connectionMode || "tailscale";
  const directPort = readyValues?.directPort ?? data?.direct.port ?? 8792;
  const lanAddress = readyValues?.lanAddress ?? "";
  const effectiveCustomUrl = customUrlDraft ?? (readyValues?.customExternalUrl || "");
  const cloudEnabled = readyValues ? readyValues.cloudEnabled : Boolean(data?.cloud.enabled);
  const cloudProvider: CloudProvider =
    readyValues?.cloudProvider || data?.cloud.provider || "github-gist";
  const cloudPushIntervalSec =
    readyValues?.cloudPushIntervalSec ?? data?.cloud.pushIntervalSec ?? 180;
  const webhookMethod: "POST" | "PUT" = readyValues?.webhookMethod || "POST";
  const effectiveGistId = gistIdDraft ?? (readyValues?.gistId || data?.cloud.gistId || "");
  const effectiveGistFile =
    gistFileDraft ?? (readyValues?.gistFileName || data?.cloud.gistFileName || "paseo-usage-snapshot.json");
  const effectiveWebhookPush =
    webhookPushDraft ?? (readyValues?.webhookPushUrl || data?.cloud.webhookPushUrl || "");
  const effectiveWebhookPull =
    webhookPullDraft ?? (readyValues?.webhookPullUrl || data?.cloud.webhookPullUrl || "");
  const widgetMode =
    readyValues?.widgetMode || data?.overview.display.widgetMode || "remaining";
  const widgetCard =
    readyValues?.widgetCard ?? (data?.overview.display.widgetCard || "");
  const refreshStrategy: RefreshStrategy = readyValues?.refreshStrategy || "smart";
  const subscriptionsChoice =
    readyValues?.subscriptions || data?.overview.display.subscriptions || ["*"];
  const followAll = subscriptionsChoice.includes("*");
  const hiddenIds = new Set(
    readyValues?.subscriptionHidden || data?.overview.display.subscriptionHidden || [],
  );
  const customNames = readyValues?.names || data?.overview.display.names || {};
  const sourcePrefs = readyValues?.sourcePreference || {};

  const serverCards = data?.allSubscriptions || [];
  const serverIdsKey = serverCards.map((c) => c.id).join(",");

  useEffect(() => {
    if (!optimisticOrder) return;
    if (optimisticOrder.join(",") === serverIdsKey) {
      setOptimisticOrder(null);
    }
  }, [serverIdsKey, optimisticOrder]);

  const allCards = useMemo(
    () => applyOrderIds(serverCards, optimisticOrder),
    [serverCards, optimisticOrder],
  );
  const shownIdSet = new Set(data?.shownIds || []);

  const formatRecentAgo = (iso: string | null | undefined): string => {
    if (!iso) return "";
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const mins = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
    if (mins < 2) return t("cards.agoJustNow");
    if (mins < 60) return t("cards.agoMins", { m: mins });
    return t("cards.agoHours", { h: Math.floor(mins / 60) });
  };

  const isCardShown = (card: SubscriptionCard): boolean => {
    if (readyValues) {
      if (hiddenIds.has(card.id) || hiddenIds.has(card.provider)) return false;
      return followAll || subscriptionsChoice.includes(card.id) || subscriptionsChoice.includes(card.provider);
    }
    if (shownIdSet.size > 0) return shownIdSet.has(card.id);
    if (hiddenIds.has(card.id) || hiddenIds.has(card.provider)) return false;
    return followAll || subscriptionsChoice.includes(card.id) || subscriptionsChoice.includes(card.provider);
  };

  const displayedLabel = (card: SubscriptionCard): string => {
    const custom = customNames[card.id]?.trim();
    return custom || card.label;
  };

  const visibleCards = allCards.filter((card) => isCardShown(card));

  async function switchLanguage(nextLang: LanguagePreference, label: string) {
    await queueSettingsPatch(
      (prev) => ({ ...prev, language: nextLang }),
      t("header.toastLangChanged", { label }),
    );
  }

  async function switchMode(nextMode: ConnectionMode) {
    setTestBanner(null);
    await queueSettingsPatch((prev) => ({
      ...prev,
      connectionMode: nextMode,
      cloudEnabled: nextMode === "cloud" ? true : prev.cloudEnabled,
    }));
  }

  async function saveCustomExternalUrl() {
    const trimmed = effectiveCustomUrl.trim();
    const ok = await queueSettingsPatch(
      (prev) => ({ ...prev, customExternalUrl: trimmed }),
      trimmed ? t("pairing.toastCustomSaved", { url: trimmed }) : t("pairing.toastCustomCleared"),
    );
    if (ok) setCustomUrlDraft(null);
  }

  async function saveGistConfig() {
    const nextId = effectiveGistId.trim();
    const nextFile = effectiveGistFile.trim() || "paseo-usage-snapshot.json";
    const ok = await queueSettingsPatch(
      (prev) => ({ ...prev, gistId: nextId, gistFileName: nextFile }),
      nextId ? t("pairing.toastGistSaved", { id: nextId }) : t("pairing.toastGistAuto"),
    );
    if (ok) {
      setGistIdDraft(null);
      setGistFileDraft(null);
    }
  }

  async function saveWebhookConfig() {
    const nextPush = effectiveWebhookPush.trim();
    const nextPull = effectiveWebhookPull.trim();
    const ok = await queueSettingsPatch(
      (prev) => ({ ...prev, webhookPushUrl: nextPush, webhookPullUrl: nextPull }),
      t("pairing.toastWebhookSaved"),
    );
    if (ok) {
      setWebhookPushDraft(null);
      setWebhookPullDraft(null);
    }
  }

  async function changeRefreshStrategy(strategy: RefreshStrategy) {
    const opt = REFRESH_OPTIONS.find((o) => o.value === strategy);
    await queueSettingsPatch(
      (prev) => ({ ...prev, refreshStrategy: strategy }),
      t("config.toastRefresh", { label: opt ? t(opt.labelKey) : strategy }),
    );
  }

  async function changeWidgetDirection(nextMode: "remaining" | "used") {
    await queueSettingsPatch(
      (prev) => ({ ...prev, widgetMode: nextMode }),
      t("config.toastDirection", {
        label: nextMode === "used" ? t("config.used") : t("config.remaining"),
      }),
    );
  }

  async function selectSmallWidgetCard(cardId: string) {
    const picked = allCards.find((c) => c.id === cardId);
    const name = picked ? displayedLabel(picked) : cardId;
    await queueSettingsPatch(
      (prev) => ({ ...prev, widgetCard: cardId }),
      cardId ? t("config.toastSmallPicked", { name }) : t("config.toastSmallAuto"),
    );
  }

  async function toggleFollowAll() {
    const ids = allCards.map((c) => c.id);
    await queueSettingsPatch(
      (prev) => {
        const currentlyFollowing = prev.subscriptions.includes("*");
        if (currentlyFollowing) {
          const picked = ids.filter((id) => !prev.subscriptionHidden.includes(id));
          return {
            ...prev,
            subscriptions: picked.length > 0 ? picked : ids.slice(0, 1),
          };
        }
        return {
          ...prev,
          subscriptions: ["*"],
        };
      },
      followAll ? t("cards.toastManualPick") : t("cards.toastFollowAll"),
    );
  }

  async function toggleCardVisibility(card: SubscriptionCard) {
    const shownNow = isCardShown(card);
    if (shownNow && visibleCards.length <= 1 && allCards.length > 0) {
      toast.error(t("cards.toastNeedOne"));
      return;
    }

    await queueSettingsPatch(
      (prev) => {
        const hiddenSet = new Set(prev.subscriptionHidden);
        const isFollow = prev.subscriptions.includes("*");
        let nextSubs = [...prev.subscriptions];

        if (shownNow) {
          hiddenSet.add(card.id);
          if (!isFollow) {
            nextSubs = nextSubs.filter((entry) => entry !== card.id && entry !== card.provider);
          }
        } else {
          hiddenSet.delete(card.id);
          if (hiddenSet.has(card.provider)) {
            hiddenSet.delete(card.provider);
            for (const other of allCards) {
              if (other.provider === card.provider && other.id !== card.id) {
                hiddenSet.add(other.id);
              }
            }
          }
          if (!isFollow && !nextSubs.includes(card.id)) {
            nextSubs.push(card.id);
          }
        }

        const nextOrder = allCards.map((c) => c.id);
        return {
          ...prev,
          subscriptionHidden: [...hiddenSet],
          subscriptionOrder: prev.subscriptionOrder.length ? prev.subscriptionOrder : nextOrder,
          subscriptions: isFollow ? ["*"] : nextSubs,
        };
      },
      shownNow
        ? t("cards.toastHidden", { name: displayedLabel(card) })
        : t("cards.toastShown", { name: displayedLabel(card) }),
    );
  }

  async function reorderCards(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
    if (fromIndex >= allCards.length || toIndex >= allCards.length) return;

    const reordered = [...allCards];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    const nextOrder = reordered.map((c) => c.id);
    setOptimisticOrder(nextOrder);

    const ok = await queueSettingsPatch((prev) => {
      const isFollow = prev.subscriptions.includes("*");
      const hiddenSet = new Set(prev.subscriptionHidden);
      const shownOrdered = nextOrder.filter((id) => {
        const card = reordered.find((c) => c.id === id);
        if (!card) return false;
        if (hiddenSet.has(id) || hiddenSet.has(card.provider)) return false;
        return isFollow || prev.subscriptions.includes(id) || prev.subscriptions.includes(card.provider);
      });
      return {
        ...prev,
        subscriptionOrder: nextOrder,
        subscriptions: isFollow ? ["*"] : shownOrdered.length ? shownOrdered : nextOrder.slice(0, 1),
      };
    }, t("cards.toastReordered"));
    if (!ok) {
      setOptimisticOrder(null);
    }
  }

  function startEditingName(card: SubscriptionCard) {
    if (editingNameId === card.id) {
      setEditingNameId(null);
      return;
    }
    setEditingNameId(card.id);
    setEditingNameText(customNames[card.id] || "");
  }

  async function saveCustomCardName(card: SubscriptionCard, rawValue: string) {
    const trimmed = rawValue.trim().slice(0, 32);
    const existing = (customNames[card.id] || "").trim();
    if (trimmed === existing) {
      setEditingNameId(null);
      return;
    }

    const ok = await queueSettingsPatch(
      (prev) => {
        const nextNames = { ...prev.names };
        if (trimmed) nextNames[card.id] = trimmed;
        else delete nextNames[card.id];
        return { ...prev, names: nextNames };
      },
      trimmed
        ? t("cards.toastRenamed", { from: card.label, to: trimmed })
        : t("cards.toastNameReset"),
    );
    if (ok) {
      setEditingNameId(null);
    }
  }

  async function changeSourcePreference(dupKey: string, pref: SourcePreference, toastText: string) {
    await queueSettingsPatch((prev) => {
      const nextPref = { ...prev.sourcePreference };
      if (pref === "auto") delete nextPref[dupKey];
      else nextPref[dupKey] = pref;
      return { ...prev, sourcePreference: nextPref };
    }, t("cards.toastPrefChanged", { pref: toastText }));
  }

  dragStateRef.current.cards = allCards;
  dragStateRef.current.onReorder = (from: number, to: number) => {
    void reorderCards(from, to);
  };

  const getDragResponder = (cardId: string) => {
    let existing = respondersRef.current.get(cardId);
    if (existing) return existing;

    const finishDrag = (commit: boolean) => {
      const ds = dragStateRef.current;
      const from = ds.fromIndex;
      const to = ds.hoverIndex;
      ds.activeId = null;
      ds.fromIndex = -1;
      ds.hoverIndex = -1;
      ds.startPageY = NaN;
      setDraggingId(null);
      setDragDy(0);
      setDragHoverIndex(null);
      if (commit && from >= 0 && to >= 0 && to !== from) {
        ds.onReorder(from, to);
      }
    };

    existing = PanResponder.create({
      onStartShouldSetPanResponder: () => dragStateRef.current.cards.length > 1,
      onStartShouldSetPanResponderCapture: () => dragStateRef.current.cards.length > 1,
      onMoveShouldSetPanResponder: () => dragStateRef.current.cards.length > 1,
      onMoveShouldSetPanResponderCapture: () => dragStateRef.current.cards.length > 1,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (evt) => {
        const ds = dragStateRef.current;
        const idx = ds.cards.findIndex((c) => c.id === cardId);
        if (idx < 0 || ds.cards.length <= 1) return;
        const pageY = evt?.nativeEvent?.pageY;
        ds.activeId = cardId;
        ds.fromIndex = idx;
        ds.hoverIndex = idx;
        ds.startPageY = typeof pageY === "number" && Number.isFinite(pageY) ? pageY : NaN;
        ds.draggedHeight = cardLayoutsRef.current[cardId]?.height || 120;
        setDraggingId(cardId);
        setDragDy(0);
        setDragHoverIndex(idx);
      },
      onPanResponderMove: (evt, gs) => {
        const ds = dragStateRef.current;
        if (ds.activeId !== cardId || ds.fromIndex < 0) return;
        const pageY = evt?.nativeEvent?.pageY;
        const dy =
          typeof pageY === "number" && Number.isFinite(pageY) && Number.isFinite(ds.startPageY)
            ? pageY - ds.startPageY
            : gs.dy;
        const orderedIds = ds.cards.map((c) => c.id);
        const target = computeDragTargetIndex(orderedIds, cardLayoutsRef.current, ds.fromIndex, dy, 10);
        ds.hoverIndex = target;
        setDragDy(dy);
        setDragHoverIndex(target);
      },
      onPanResponderRelease: () => finishDrag(true),
      onPanResponderTerminate: () => finishDrag(false),
    });

    respondersRef.current.set(cardId, existing);
    return existing;
  };

  const renderProgressFill = (win: QuotaWindow | undefined, compactBar = false) => {
    const pct = win ? (widgetMode === "used" ? win.usedPercent : win.remainingPercent) : null;
    const consumed = pct == null ? 0 : widgetMode === "used" ? pct : 100 - pct;
    const fillColor =
      consumed >= 90
        ? theme.colors.statusDanger
        : consumed >= 75
          ? theme.colors.statusWarning
          : theme.colors.accent;
    const widthPct = `${Math.max(0, Math.min(100, pct ?? 0))}%` as `${number}%`;
    return (
      <View style={compactBar ? styles.windowBarTrack : styles.barTrack}>
        <View style={{ height: compactBar ? 5 : 6, width: widthPct, backgroundColor: fillColor }} />
      </View>
    );
  };

  const statusReady =
    activeMode === "cloud" ? Boolean(data?.cloud.configured) : Boolean(data?.direct.running);
  const statusColor = statusReady ? theme.colors.statusSuccess : theme.colors.statusWarning;
  const statusText =
    activeMode === "cloud"
      ? data?.cloud.configured
        ? t("header.cloudReady")
        : t("header.cloudSetup")
      : data?.direct.running
        ? t("header.directReady")
        : t("header.directNotReady");

  return (
    <ScrollView
      scrollEnabled={draggingId === null}
      style={styles.root}
      contentContainerStyle={styles.container}
    >
      {/* Compact Header with Language Switcher */}
      <View style={styles.headerRow}>
        <View style={styles.titleGroup}>
          <Text style={styles.title}>{t("header.title")}</Text>
          <View style={styles.statusPill}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500" }}>
              {statusText}
            </Text>
          </View>
          <View style={styles.hostBadge}>
            <Text style={styles.muted}>{host.label}</Text>
          </View>
        </View>

        <View style={styles.actionsRow}>
          <View style={styles.segmentedWrap}>
            {LANGUAGE_OPTIONS.map((opt) => {
              const active = languagePref === opt.value;
              const lbl = t(opt.labelKey);
              return (
                <Pressable
                  key={opt.value}
                  accessibilityRole="button"
                  style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                  onPress={() => void switchLanguage(opt.value, lbl)}
                >
                  <Text
                    style={{
                      color: active ? theme.colors.accentForeground : theme.colors.foreground,
                      fontSize: 12,
                      fontWeight: active ? "600" : "500",
                    }}
                  >
                    {lbl}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Pressable
            accessibilityRole="button"
            style={styles.btnSecondary}
            onPress={() => refreshMutation.mutate()}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.btnSecondaryText}>
              {refreshMutation.isPending ? t("header.refreshing") : t("header.refresh")}
            </Text>
          </Pressable>
          {onOpenSettings && (
            <Pressable
              accessibilityRole="button"
              style={styles.btnSecondary}
              onPress={onOpenSettings}
            >
              <Icon name="Settings" size={14} color={theme.colors.foreground} />
              <Text style={styles.btnSecondaryText}>{t("header.settings")}</Text>
            </Pressable>
          )}
        </View>
      </View>

      {statusQuery.isError && (
        <View style={styles.calloutErr}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
            {t("status.readFailed", {
              error:
                statusQuery.error instanceof Error
                  ? statusQuery.error.message
                  : String(statusQuery.error),
            })}
          </Text>
        </View>
      )}

      <View style={styles.mainGrid}>
        {/* Primary Pane: Token metrics, widget layout controls, subscription cards */}
        <View style={styles.primaryPane}>
          {/* 2-tile Token summary */}
          <View style={styles.kpiRow}>
            <View style={styles.kpiTile}>
              <Text style={styles.muted}>{t("kpi.todayTitle")}</Text>
              <Text style={styles.kpiValue}>{compactNumber(data?.overview.usage.today?.totalTokens)}</Text>
              <Text style={styles.muted}>
                {data?.overview.usage.today
                  ? t("kpi.todayMeta", {
                      requests: data.overview.usage.today.requests,
                      hit:
                        data.overview.usage.today.cacheHitPercent != null
                          ? `${data.overview.usage.today.cacheHitPercent}%`
                          : "-",
                    })
                  : t("kpi.noSessionToday")}
              </Text>
            </View>
            <View style={styles.kpiTile}>
              <Text style={styles.muted}>{t("kpi.weekTitle")}</Text>
              <Text style={styles.kpiValue}>{compactNumber(data?.overview.usage.week?.totalTokens)}</Text>
              <Text style={styles.muted}>
                {t("kpi.updatedAt", { time: formatClock(data?.overview.sources.quotas.observedAt) })}
              </Text>
            </View>
          </View>

          {/* Unified compact widget display controls */}
          <View style={styles.surfaceCard}>
            <Text style={styles.sectionTitle}>{t("config.title")}</Text>

            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>{t("config.directionLabel")}</Text>
              <View style={styles.segmentedWrap}>
                {(
                  [
                    { value: "remaining", label: t("config.remaining") },
                    { value: "used", label: t("config.used") },
                  ] as const
                ).map((opt) => {
                  const active = widgetMode === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="button"
                      style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                      onPress={() => void changeWidgetDirection(opt.value)}
                    >
                      <Text
                        style={{
                          color: active ? theme.colors.accentForeground : theme.colors.foreground,
                          fontSize: 12,
                          fontWeight: active ? "600" : "500",
                        }}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>{t("config.refreshLabel")}</Text>
              <View style={styles.segmentedWrap}>
                {REFRESH_OPTIONS.map((opt) => {
                  const active = refreshStrategy === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="button"
                      style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                      onPress={() => void changeRefreshStrategy(opt.value)}
                    >
                      <Text
                        style={{
                          color: active ? theme.colors.accentForeground : theme.colors.foreground,
                          fontSize: 12,
                          fontWeight: active ? "600" : "500",
                        }}
                      >
                        {t(opt.labelKey)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 8 }}>
              <Text style={styles.controlLabel}>{t("config.smallCardLabel")}</Text>
              <View style={styles.actionsRow}>
                <Pressable
                  accessibilityRole="button"
                  style={[styles.pill, !widgetCard && styles.pillActive]}
                  onPress={() => void selectSmallWidgetCard("")}
                >
                  <Text
                    style={{
                      color: !widgetCard ? theme.colors.accentForeground : theme.colors.foreground,
                      fontSize: 12,
                      fontWeight: !widgetCard ? "600" : "500",
                    }}
                  >
                    {t("config.smallCardAuto")}
                  </Text>
                </Pressable>
                {visibleCards.map((card) => {
                  const active = widgetCard === card.id;
                  return (
                    <Pressable
                      key={card.id}
                      accessibilityRole="button"
                      style={[styles.pill, active && styles.pillActive]}
                      onPress={() => void selectSmallWidgetCard(card.id)}
                    >
                      <Text
                        style={{
                          color: active ? theme.colors.accentForeground : theme.colors.foreground,
                          fontSize: 12,
                          fontWeight: active ? "600" : "500",
                        }}
                      >
                        {displayedLabel(card)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>

          {/* Subscription cards section with clear Medium / Large scope label */}
          <View style={{ gap: 4 }}>
            <View style={styles.sectionHeader}>
              <View style={styles.actionsRow}>
                <Text style={styles.sectionTitle}>{t("cards.title")}</Text>
                <View style={styles.tagChip}>
                  <Text style={styles.muted}>
                    {t("cards.shownCount", { shown: visibleCards.length, total: allCards.length })}
                  </Text>
                </View>
              </View>

              <Pressable
                accessibilityRole="button"
                style={[styles.pill, followAll && styles.pillActive]}
                onPress={() => void toggleFollowAll()}
              >
                <Text
                  style={{
                    color: followAll ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 12,
                    fontWeight: "600",
                  }}
                >
                  {followAll ? t("cards.followAll") : t("cards.manualPick")}
                </Text>
              </Pressable>
            </View>
            <Text style={styles.muted}>{t("cards.scopeSubtitle")}</Text>
          </View>

          {data?.extraQuota.extraFeedError ? (
            <View style={styles.calloutWarn}>
              <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                {t("cards.extraFeedErrorBanner", { error: data.extraQuota.extraFeedError })}
              </Text>
            </View>
          ) : null}

          {allCards.length ? (
            <View style={styles.cardsList}>
              {allCards.map((card, idx) => {
                const primary = card.windows[0];
                const shown = isCardShown(card);
                const pct = primary
                  ? widgetMode === "used"
                    ? primary.usedPercent
                    : primary.remainingPercent
                  : null;
                const consumed = pct == null ? 0 : widgetMode === "used" ? pct : 100 - pct;
                const pctColor =
                  consumed >= 90
                    ? theme.colors.statusDanger
                    : consumed >= 75
                      ? theme.colors.statusWarning
                      : theme.colors.foreground;

                const titleText = displayedLabel(card);
                const savedCustom = (customNames[card.id] || "").trim();
                const isEditingName = editingNameId === card.id;
                const dragResponder = getDragResponder(card.id);
                const isDragging = draggingId === card.id;
                const dragFrom = dragStateRef.current.fromIndex;
                const shiftUnit = dragStateRef.current.draggedHeight + 10;
                let siblingShift = 0;
                if (draggingId && !isDragging && dragFrom >= 0 && dragHoverIndex !== null) {
                  if (dragFrom < dragHoverIndex && idx > dragFrom && idx <= dragHoverIndex) {
                    siblingShift = -shiftUnit;
                  } else if (dragFrom > dragHoverIndex && idx < dragFrom && idx >= dragHoverIndex) {
                    siblingShift = shiftUnit;
                  }
                }

                const hasDuplicateChoice = Boolean(
                  card.availableOrigins && card.availableOrigins.length > 1 && card.duplicateKey,
                );
                const currentPref: SourcePreference =
                  (card.duplicateKey && sourcePrefs[card.duplicateKey]) ||
                  sourcePrefs[card.provider] ||
                  "auto";

                const act = card.activity;
                const isLive = act?.state === "active";
                const recentText =
                  act?.state === "recent" && act.lastActiveAt
                    ? t("cards.recentAt", { ago: formatRecentAgo(act.lastActiveAt) })
                    : "";
                const useHalfTiles = !layout.compact && card.windows.length > 1;

                return (
                  <View
                    key={card.id}
                    onLayout={(e) => {
                      const { y, height } = e.nativeEvent.layout;
                      if (height > 20) {
                        cardLayoutsRef.current[card.id] = { y, height };
                      }
                    }}
                    style={[
                      styles.subCard,
                      !shown && !isDragging && { opacity: 0.5 },
                      isDragging
                        ? [styles.subCardDragging, { transform: [{ translateY: dragDy }] }]
                        : siblingShift !== 0
                          ? { transform: [{ translateY: siblingShift }] }
                          : null,
                    ]}
                  >
                    <View style={styles.subTopRow}>
                      <View style={styles.subTitleRow}>
                        <View {...dragResponder.panHandlers} style={styles.gripHandle}>
                          <Icon name="GripVertical" size={14} color={theme.colors.foregroundMuted} />
                        </View>

                        <Pressable
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: shown }}
                          style={[styles.checkboxBox, shown && styles.checkboxBoxChecked]}
                          onPress={() => void toggleCardVisibility(card)}
                        >
                          {shown ? (
                            <Icon name="Check" size={11} color={theme.colors.accentForeground} />
                          ) : null}
                        </Pressable>

                        <ProviderIcon provider={card.provider} size={16} color={theme.colors.foreground} />
                        <Text
                          selectable={false}
                          numberOfLines={1}
                          style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600", flexShrink: 1 }}
                        >
                          {titleText}
                        </Text>

                        {isLive ? (
                          <View style={styles.activeBadge}>
                            <View style={styles.activeDot} />
                            <Text
                              selectable={false}
                              numberOfLines={1}
                              style={{ color: theme.colors.statusSuccess, fontSize: 11, fontWeight: "600" }}
                            >
                              {act.runningCount > 1
                                ? t("cards.activeCount", { count: act.runningCount })
                                : t("cards.activeNow")}
                              {act.activeModel ? ` · ${act.activeModel}` : ""}
                            </Text>
                          </View>
                        ) : null}

                        {card.plan ? (
                          <View style={styles.tagChip}>
                            <Text selectable={false} style={styles.muted}>
                              {card.plan}
                            </Text>
                          </View>
                        ) : null}

                        {card.origin === "extra-feed" ? (
                          <View style={styles.tagChip}>
                            <Text
                              selectable={false}
                              style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}
                            >
                              {card.sourceName
                                ? t("cards.originExtraNamed", { source: card.sourceName })
                                : t("cards.originExtra")}
                            </Text>
                          </View>
                        ) : null}
                      </View>

                      <View style={styles.subRightRow}>
                        <Text selectable={false} style={[styles.pctText, { color: pctColor }]}>
                          {pct == null
                            ? "-"
                            : `${widgetMode === "used" ? t("cards.usedPrefix") : ""}${Math.round(pct)}%`}
                        </Text>

                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("cards.renameBtn")}
                          style={styles.btnMini}
                          onPress={() => startEditingName(card)}
                        >
                          <Icon name="Pencil" size={11} color={theme.colors.foregroundMuted} />
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          style={[styles.btnMini, idx === 0 && { opacity: 0.35 }]}
                          disabled={idx === 0}
                          onPress={() => void reorderCards(idx, idx - 1)}
                        >
                          <Icon name="ArrowUp" size={12} color={theme.colors.foreground} />
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          style={[styles.btnMini, idx === allCards.length - 1 && { opacity: 0.35 }]}
                          disabled={idx === allCards.length - 1}
                          onPress={() => void reorderCards(idx, idx + 1)}
                        >
                          <Icon name="ArrowDown" size={12} color={theme.colors.foreground} />
                        </Pressable>
                      </View>
                    </View>

                    {card.windows.length > 0 ? (
                      <View style={styles.windowsGrid}>
                        {card.windows.map((win, wIdx) => {
                          const wPct =
                            widgetMode === "used" ? win.usedPercent : win.remainingPercent;
                          const wConsumed =
                            wPct == null ? 0 : widgetMode === "used" ? wPct : 100 - wPct;
                          const wColor =
                            wConsumed >= 90
                              ? theme.colors.statusDanger
                              : wConsumed >= 75
                                ? theme.colors.statusWarning
                                : theme.colors.foreground;
                          return (
                            <View
                              key={`${win.id}-${wIdx}`}
                              style={[
                                styles.windowTile,
                                useHalfTiles ? styles.windowTileHalf : styles.windowTileFull,
                              ]}
                            >
                              <View style={styles.metaRow}>
                                <Text
                                  selectable={false}
                                  numberOfLines={1}
                                  style={{
                                    color: theme.colors.foreground,
                                    fontSize: 12,
                                    fontWeight: "500",
                                    flexShrink: 1,
                                  }}
                                >
                                  {win.label}
                                </Text>
                                <Text
                                  selectable={false}
                                  style={{
                                    color: wColor,
                                    fontSize: 12,
                                    fontWeight: "700",
                                    fontVariant: ["tabular-nums"],
                                  }}
                                >
                                  {wPct == null
                                    ? "-"
                                    : `${widgetMode === "used" ? t("cards.usedPrefix") : ""}${Math.round(wPct)}%`}
                                </Text>
                              </View>
                              {renderProgressFill(win, true)}
                              <Text selectable={false} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                                {formatReset(win)}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    ) : (
                      <Text selectable={false} style={styles.muted}>
                        {t("cards.noWindows")}
                      </Text>
                    )}

                    <View style={styles.metaRow}>
                      <View style={styles.actionsRow}>
                        {card.usage?.today ? (
                          <Text selectable={false} style={styles.muted}>
                            {t("cards.todayTokens", {
                              tokens: compactNumber(card.usage.today.totalTokens),
                              requests: card.usage.today.requests,
                            })}
                          </Text>
                        ) : null}
                        {card.usage?.week ? (
                          <Text selectable={false} style={styles.muted}>
                            {t("cards.weekTokens", {
                              tokens: compactNumber(card.usage.week.totalTokens),
                            })}
                          </Text>
                        ) : null}
                        {!isLive && recentText ? (
                          <Text selectable={false} style={styles.muted}>
                            {recentText}
                            {act?.activeModel ? ` · ${act.activeModel}` : ""}
                          </Text>
                        ) : null}
                        {card.stale ? (
                          <Text selectable={false} style={{ color: theme.colors.statusWarning, fontSize: 11 }}>
                            {t("cards.staleBadge")}
                          </Text>
                        ) : null}
                      </View>

                      <Pressable
                        accessibilityRole="button"
                        style={styles.tagChip}
                        onPress={() =>
                          void copyText(card.id)
                            .then(() =>
                              toast.show(t("cards.paramIdCopied", { id: card.id }), {
                                variant: "success",
                              }),
                            )
                            .catch(() => toast.error(t("pairing.toastCopyFail")))
                        }
                      >
                        <Text selectable={false} style={styles.muted}>
                          {t("cards.paramIdChip", { id: card.id })}
                        </Text>
                      </Pressable>
                    </View>

                    {card.error ? (
                      <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                        {card.error}
                        {card.provider === "codex" && /fetch failed/i.test(card.error)
                          ? ` ${t("cards.codexProxyHint")}`
                          : ""}
                      </Text>
                    ) : null}

                    {hasDuplicateChoice && card.duplicateKey ? (
                      <View style={styles.duplicateBar}>
                        <Text style={styles.muted}>{t("cards.dupSourceLabel")}</Text>
                        <View style={styles.segmentedWrap}>
                          {SOURCE_PREF_OPTIONS.map((opt) => {
                            const active = currentPref === opt.value;
                            return (
                              <Pressable
                                key={opt.value}
                                accessibilityRole="button"
                                style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                                onPress={() =>
                                  void changeSourcePreference(
                                    card.duplicateKey!,
                                    opt.value,
                                    t(opt.toastKey),
                                  )
                                }
                              >
                                <Text
                                  style={{
                                    color: active
                                      ? theme.colors.accentForeground
                                      : theme.colors.foreground,
                                    fontSize: 12,
                                    fontWeight: active ? "600" : "500",
                                  }}
                                >
                                  {t(opt.labelKey)}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>
                    ) : null}

                    {isEditingName ? (
                      <View style={styles.renameBar}>
                        <TextInput
                          style={styles.textInput}
                          value={editingNameText}
                          maxLength={32}
                          autoFocus
                          placeholder={t("cards.renamePlaceholder", { defaultName: card.label })}
                          placeholderTextColor={theme.colors.foregroundMuted}
                          returnKeyType="done"
                          onChangeText={setEditingNameText}
                          onSubmitEditing={() => void saveCustomCardName(card, editingNameText)}
                        />
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMiniAccent}
                          onPress={() => void saveCustomCardName(card, editingNameText)}
                        >
                          <Text
                            style={{
                              color: theme.colors.accentForeground,
                              fontSize: 12,
                              fontWeight: "600",
                            }}
                          >
                            {t("cards.saveBtn")}
                          </Text>
                        </Pressable>
                        {savedCustom ? (
                          <Pressable
                            accessibilityRole="button"
                            style={styles.btnMini}
                            onPress={() => void saveCustomCardName(card, "")}
                          >
                            <Text style={styles.muted}>{t("cards.resetNameBtn")}</Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => setEditingNameId(null)}
                        >
                          <Text style={styles.muted}>{t("cards.cancelBtn")}</Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={styles.surfaceCard}>
              <Text style={styles.muted}>{t("cards.emptyState")}</Text>
            </View>
          )}
        </View>

        {/* Companion Dock: QR Pairing, Scriptable scripts, Paired Devices */}
        <View style={styles.sideDock}>
          {/* Pairing Card */}
          <View style={styles.surfaceCard}>
            <Text style={styles.sectionTitle}>{t("pairing.title")}</Text>

            <View style={styles.segmentedWrap}>
              {MODE_OPTIONS.map((opt) => {
                const active = activeMode === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="button"
                    style={[
                      styles.segmentedItem,
                      { flex: 1, alignItems: "center" },
                      active && styles.segmentedItemActive,
                    ]}
                    onPress={() => void switchMode(opt.value)}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: active ? "600" : "500",
                      }}
                    >
                      {t(opt.labelKey)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {activeMode === "tailscale" && (
              <Text style={styles.muted}>
                {data?.direct.tailscale.connected
                  ? `${data.direct.tailscale.ip}:${directPort}${
                      data.direct.tailscale.dnsName ? ` · ${data.direct.tailscale.dnsName}` : ""
                    }`
                  : data?.direct.tailscale.error || t("pairing.tailscaleWait", { port: directPort })}
              </Text>
            )}

            {activeMode === "lan" && (
              <View style={{ gap: 8 }}>
                <Text style={styles.controlLabel}>{t("pairing.lanNicLabel", { port: directPort })}</Text>
                <View style={styles.actionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.pill, !lanAddress && styles.pillActive]}
                    onPress={() =>
                      void queueSettingsPatch(
                        (prev) => ({ ...prev, lanAddress: "" }),
                        t("pairing.toastLanAuto"),
                      )
                    }
                  >
                    <Text
                      style={{
                        color: !lanAddress ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: !lanAddress ? "600" : "500",
                      }}
                    >
                      {t("pairing.lanAuto")}
                    </Text>
                  </Pressable>
                  {(data?.direct.lanCandidates || []).flatMap((iface) =>
                    iface.addresses.map((addr) => {
                      const active = lanAddress === addr;
                      return (
                        <Pressable
                          key={`${iface.name}-${addr}`}
                          accessibilityRole="button"
                          style={[styles.pill, active && styles.pillActive]}
                          onPress={() =>
                            void queueSettingsPatch(
                              (prev) => ({ ...prev, lanAddress: addr }),
                              t("pairing.toastLanPicked", { addr }),
                            )
                          }
                        >
                          <Text
                            style={{
                              color: active ? theme.colors.accentForeground : theme.colors.foreground,
                              fontSize: 12,
                              fontWeight: active ? "600" : "500",
                            }}
                          >
                            {addr}
                          </Text>
                        </Pressable>
                      );
                    }),
                  )}
                </View>
              </View>
            )}

            {activeMode === "custom" && (
              <View style={{ gap: 6 }}>
                <View style={styles.actionsRow}>
                  <TextInput
                    style={styles.textInput}
                    value={effectiveCustomUrl}
                    placeholder={t("pairing.customUrlPlaceholder")}
                    placeholderTextColor={theme.colors.foregroundMuted}
                    onChangeText={setCustomUrlDraft}
                    onSubmitEditing={() => void saveCustomExternalUrl()}
                  />
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMiniAccent}
                    onPress={() => void saveCustomExternalUrl()}
                  >
                    <Text
                      style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}
                    >
                      {t("pairing.saveBtn")}
                    </Text>
                  </Pressable>
                </View>
                <Text style={styles.muted}>{t("pairing.customUrlHint", { port: directPort })}</Text>
              </View>
            )}

            {activeMode === "cloud" && (
              <View style={{ gap: 10 }}>
                <View style={styles.controlRow}>
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.pill, cloudEnabled && styles.pillActive]}
                    onPress={() =>
                      void queueSettingsPatch(
                        (prev) => ({ ...prev, cloudEnabled: !prev.cloudEnabled }),
                        !cloudEnabled ? t("pairing.toastCloudOn") : t("pairing.toastCloudOff"),
                      )
                    }
                  >
                    <Text
                      style={{
                        color: cloudEnabled ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {cloudEnabled ? t("pairing.cloudEnabled") : t("pairing.cloudPaused")}
                    </Text>
                  </Pressable>

                  <View style={styles.segmentedWrap}>
                    {(
                      [
                        { sec: 60, labelKey: "pairing.interval1m" },
                        { sec: 180, labelKey: "pairing.interval3m" },
                        { sec: 300, labelKey: "pairing.interval5m" },
                        { sec: 600, labelKey: "pairing.interval10m" },
                      ] as const
                    ).map((opt) => {
                      const active = cloudPushIntervalSec === opt.sec;
                      const lbl = t(opt.labelKey);
                      return (
                        <Pressable
                          key={opt.sec}
                          accessibilityRole="button"
                          style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                          onPress={() =>
                            void queueSettingsPatch(
                              (prev) => ({ ...prev, cloudPushIntervalSec: opt.sec }),
                              t("pairing.toastCloudInterval", { label: lbl }),
                            )
                          }
                        >
                          <Text
                            style={{
                              color: active
                                ? theme.colors.accentForeground
                                : theme.colors.foreground,
                              fontSize: 12,
                              fontWeight: active ? "600" : "500",
                            }}
                          >
                            {lbl}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={styles.segmentedWrap}>
                  {(
                    [
                      { value: "github-gist", labelKey: "pairing.providerGist" },
                      { value: "webhook", labelKey: "pairing.providerWebhook" },
                    ] as const
                  ).map((prov) => {
                    const active = cloudProvider === prov.value;
                    const lbl = t(prov.labelKey);
                    return (
                      <Pressable
                        key={prov.value}
                        accessibilityRole="button"
                        style={[
                          styles.segmentedItem,
                          { flex: 1, alignItems: "center" },
                          active && styles.segmentedItemActive,
                        ]}
                        onPress={() =>
                          void queueSettingsPatch(
                            (prev) => ({ ...prev, cloudProvider: prov.value }),
                            t("pairing.toastCloudProvider", { label: lbl }),
                          )
                        }
                      >
                        <Text
                          style={{
                            color: active
                              ? theme.colors.accentForeground
                              : theme.colors.foreground,
                            fontSize: 12,
                            fontWeight: active ? "600" : "500",
                          }}
                        >
                          {lbl}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {cloudProvider === "github-gist" ? (
                  <View style={{ gap: 8 }}>
                    <Text style={styles.muted}>{t("pairing.gistNotice")}</Text>
                    <TextInput
                      style={styles.inputBlock}
                      value={effectiveGistId}
                      placeholder={t("pairing.gistIdPlaceholder")}
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setGistIdDraft}
                    />
                    <View style={styles.actionsRow}>
                      <TextInput
                        style={styles.textInput}
                        value={effectiveGistFile}
                        placeholder={t("pairing.gistFilePlaceholder")}
                        placeholderTextColor={theme.colors.foregroundMuted}
                        onChangeText={setGistFileDraft}
                        onSubmitEditing={() => void saveGistConfig()}
                      />
                      <Pressable
                        accessibilityRole="button"
                        style={styles.btnMiniAccent}
                        onPress={() => void saveGistConfig()}
                      >
                        <Text
                          style={{
                            color: theme.colors.accentForeground,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t("pairing.saveBtn")}
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.controlRow}>
                      <Text style={styles.muted}>
                        {t("pairing.githubTokenStatus", {
                          state: data?.cloud.hasPushToken
                            ? t("pairing.savedStatus")
                            : t("pairing.unsetStatus"),
                        })}
                      </Text>
                      {onOpenSettings && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={onOpenSettings}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                            {t("pairing.configTokenBtn")}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                ) : (
                  <View style={{ gap: 8 }}>
                    <TextInput
                      style={styles.inputBlock}
                      value={effectiveWebhookPush}
                      placeholder={t("pairing.webhookPushPlaceholder")}
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setWebhookPushDraft}
                    />
                    <TextInput
                      style={styles.inputBlock}
                      value={effectiveWebhookPull}
                      placeholder={t("pairing.webhookPullPlaceholder")}
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setWebhookPullDraft}
                    />
                    <View style={styles.controlRow}>
                      <View style={styles.segmentedWrap}>
                        {(["POST", "PUT"] as const).map((m) => {
                          const active = webhookMethod === m;
                          return (
                            <Pressable
                              key={m}
                              accessibilityRole="button"
                              style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                              onPress={() =>
                                void queueSettingsPatch(
                                  (prev) => ({ ...prev, webhookMethod: m }),
                                  t("pairing.toastWebhookMethod", { method: m }),
                                )
                              }
                            >
                              <Text
                                style={{
                                  color: active
                                    ? theme.colors.accentForeground
                                    : theme.colors.foreground,
                                  fontSize: 12,
                                  fontWeight: active ? "600" : "500",
                                }}
                              >
                                {m}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        style={styles.btnMiniAccent}
                        onPress={() => void saveWebhookConfig()}
                      >
                        <Text
                          style={{
                            color: theme.colors.accentForeground,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t("pairing.saveBtn")}
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.controlRow}>
                      <Text style={styles.muted}>
                        {t("pairing.webhookTokenStatus", {
                          push: data?.cloud.hasPushToken
                            ? t("pairing.tokenOk")
                            : t("pairing.tokenUnset"),
                          pull: data?.cloud.hasPullToken
                            ? t("pairing.tokenOk")
                            : t("pairing.tokenUnset"),
                        })}
                      </Text>
                      {onOpenSettings && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={onOpenSettings}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                            {t("pairing.configTokenBtn")}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                )}
              </View>
            )}

            {data?.qrSvg ? (
              <View style={styles.qrWrap}>
                <Icon icon={{ svg: data.qrSvg }} size={168} />
              </View>
            ) : (
              <View style={styles.calloutWarn}>
                <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                  {data?.qrTargetLabel || t("pairing.qrNotReady")}
                </Text>
                {activeMode === "cloud" &&
                  cloudProvider === "github-gist" &&
                  !data?.cloud.hasPushToken &&
                  onOpenSettings && (
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.btnPrimary, { alignSelf: "flex-start" }]}
                      onPress={onOpenSettings}
                    >
                      <Text style={styles.btnPrimaryText}>{t("pairing.goSetTokenBtn")}</Text>
                    </Pressable>
                  )}
              </View>
            )}

            {data?.qrTargetLabel ? (
              <Text selectable numberOfLines={2} style={styles.muted}>
                {data.qrTargetLabel}
                {activeMode !== "cloud" && data.direct.pairingCodeExpiresInSec > 0
                  ? ` · ${Math.floor(data.direct.pairingCodeExpiresInSec / 60)}:${String(
                      data.direct.pairingCodeExpiresInSec % 60,
                    ).padStart(2, "0")}`
                  : ""}
              </Text>
            ) : null}

            {data?.qrContainsSecret ? (
              <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                {t("pairing.qrSecretWarn")}
              </Text>
            ) : null}

            <View style={styles.actionsRow}>
              {activeMode !== "cloud" ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => rotateMutation.mutate()}
                  >
                    <Icon name="QrCode" size={13} color={theme.colors.foreground} />
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {t("pairing.rotateBtn")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => testMutation.mutate("direct")}
                  >
                    <Icon name="Activity" size={13} color={theme.colors.foreground} />
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {t("pairing.testBtn")}
                    </Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMiniAccent}
                    onPress={() => testMutation.mutate("cloud-push")}
                  >
                    <Icon name="UploadCloud" size={13} color={theme.colors.accentForeground} />
                    <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>
                      {t("pairing.pushNowBtn")}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => testMutation.mutate("cloud-pull")}
                  >
                    <Icon name="DownloadCloud" size={13} color={theme.colors.foreground} />
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {t("pairing.testPullBtn")}
                    </Text>
                  </Pressable>
                </>
              )}

              {data?.pairingPayload ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.btnMini}
                  onPress={() =>
                    void copyText(data.pairingPayload)
                      .then(() => toast.show(t("pairing.toastCopiedLink"), { variant: "success" }))
                      .catch(() => toast.error(t("pairing.toastCopyFail")))
                  }
                >
                  <Icon name="Copy" size={13} color={theme.colors.foreground} />
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                    {t("pairing.copyLinkBtn")}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {testBanner && (
              <View style={testBanner.ok ? styles.calloutOk : styles.calloutErr}>
                <Text
                  style={{
                    color: testBanner.ok ? theme.colors.statusSuccess : theme.colors.statusDanger,
                    fontSize: 12,
                  }}
                >
                  {testBanner.text}
                </Text>
              </View>
            )}
          </View>

          {/* Scriptable scripts card with collapsible install guide */}
          <View style={styles.surfaceCard}>
            <Text style={styles.sectionTitle}>{t("scripts.title")}</Text>
            <Pressable
              accessibilityRole="button"
              style={styles.btnPrimary}
              onPress={() => copyScriptMutation.mutate({ kind: "widget", embedConfig: true })}
            >
              <Icon name="Copy" size={14} color={theme.colors.accentForeground} />
              <Text style={styles.btnPrimaryText}>{t("scripts.copyWidgetBtn")}</Text>
            </Pressable>
            <View style={styles.actionsRow}>
              <Pressable
                accessibilityRole="button"
                style={[styles.btnSecondary, { flex: 1 }]}
                onPress={() => copyScriptMutation.mutate({ kind: "setup", embedConfig: false })}
              >
                <Icon name="FileCode" size={13} color={theme.colors.foreground} />
                <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                  {t("scripts.copySetupBtn")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.btnSecondary}
                onPress={() => setShowInstallGuide((prev) => !prev)}
              >
                <Text style={styles.muted}>
                  {showInstallGuide ? t("scripts.hideSteps") : t("scripts.showSteps")}
                </Text>
              </Pressable>
            </View>

            {showInstallGuide && <Text style={styles.bodyText}>{t("scripts.guideBody")}</Text>}
          </View>

          {/* Devices or Cloud status card */}
          <View style={styles.surfaceCard}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>
                {activeMode === "cloud" ? t("devices.cloudStatusTitle") : t("devices.title")}
              </Text>
              {activeMode !== "cloud" && (
                <Pressable
                  accessibilityRole="button"
                  style={styles.btnMini}
                  onPress={() => deviceMutation.mutate({ action: "create", name: "iPhone" })}
                >
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                    {t("devices.issueTokenBtn")}
                  </Text>
                </Pressable>
              )}
            </View>

            {activeMode === "cloud" ? (
              <View style={{ gap: 6 }}>
                <Text style={styles.bodyText}>
                  {data?.cloud.provider === "github-gist"
                    ? t("devices.cloudStatusGist")
                    : t("devices.cloudStatusWebhook")}
                </Text>
                <Text style={styles.muted}>
                  {t("devices.lastPush", {
                    time: data?.cloud.lastPushAt
                      ? formatClock(data.cloud.lastPushAt)
                      : t("devices.notPushedYet"),
                  })}
                  {data?.cloud.lastPushOk === true
                    ? t("devices.pushOk")
                    : data?.cloud.lastPushOk === false
                      ? t("devices.pushFail", { error: data.cloud.lastPushError })
                      : ""}
                </Text>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                {manualToken ? (
                  <View style={styles.calloutOk}>
                    <Text style={{ color: theme.colors.statusSuccess, fontSize: 12, fontWeight: "600" }}>
                      {t("devices.newTokenTitle")}
                    </Text>
                    <Text selectable style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {manualToken}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.btnMini, { alignSelf: "flex-start" }]}
                      onPress={() =>
                        void copyText(manualToken).then(() =>
                          toast.show(t("devices.toastTokenCopied"), { variant: "success" }),
                        )
                      }
                    >
                      <Text style={styles.muted}>{t("devices.copyTokenBtn")}</Text>
                    </Pressable>
                  </View>
                ) : null}

                {data?.devices.length ? (
                  data.devices.map((dev) => (
                    <View key={dev.id} style={styles.deviceRow}>
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{
                            color: dev.revokedAt ? theme.colors.foregroundMuted : theme.colors.foreground,
                            fontSize: 13,
                            fontWeight: "500",
                          }}
                        >
                          {dev.name} {dev.revokedAt ? t("devices.revokedTag") : ""}
                        </Text>
                        <Text style={styles.muted}>
                          {t("devices.devMeta", {
                            created: formatClock(dev.createdAt),
                            last: formatClock(dev.lastAccessAt),
                          })}
                        </Text>
                      </View>
                      {!dev.revokedAt ? (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => deviceMutation.mutate({ action: "revoke", id: dev.id })}
                        >
                          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                            {t("devices.revokeBtn")}
                          </Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => deviceMutation.mutate({ action: "delete", id: dev.id })}
                        >
                          <Text style={styles.muted}>{t("devices.deleteBtn")}</Text>
                        </Pressable>
                      )}
                    </View>
                  ))
                ) : (
                  <Text style={styles.muted}>{t("devices.nonePaired")}</Text>
                )}
              </View>
            )}
          </View>
        </View>
      </View>
    </ScrollView>
  );
}
