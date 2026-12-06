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
import { widgetSettings, type WidgetSettings } from "../shared/settings";
import type {
  CloudProvider,
  ConnectionMode,
  QuotaWindow,
  RefreshStrategy,
  SourcePreference,
  SubscriptionCard,
} from "../shared/types";

interface WidgetScreenProps extends PluginScreenProps {
  onOpenSettings?: () => void;
}

const MODE_OPTIONS: ReadonlyArray<{ value: ConnectionMode; label: string }> = [
  { value: "tailscale", label: "Tailscale" },
  { value: "lan", label: "局域网" },
  { value: "custom", label: "HTTPS" },
  { value: "cloud", label: "云端" },
];

const REFRESH_OPTIONS: ReadonlyArray<{ value: RefreshStrategy; label: string }> = [
  { value: "smart", label: "智能" },
  { value: "1m", label: "1m" },
  { value: "2m", label: "2m" },
  { value: "5m", label: "5m" },
];

const SOURCE_PREF_OPTIONS: ReadonlyArray<{ value: SourcePreference; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "paseo", label: "Paseo" },
  { value: "extra-feed", label: "外部源" },
  { value: "both", label: "都保留" },
];

const SOURCE_PREF_TEXT: Record<SourcePreference, string> = {
  auto: "自动（Paseo 优先，异常时兜底）",
  paseo: "仅保留 Paseo",
  "extra-feed": "仅保留外部源",
  both: "同时保留两张卡片",
};

function compactNumber(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return "-";
  if (val >= 1e9) return `${(val / 1e9).toFixed(2).replace(/\.?0+$/, "")}B`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(val));
}

function formatReset(win: QuotaWindow): string {
  if (win.expired) return "已到期";
  if (!win.resetsAt) return "未知重置";
  const mins = Math.ceil((Date.parse(win.resetsAt) - Date.now()) / 60_000);
  if (mins <= 0) return "已到期";
  if (mins < 60) return `${mins}分后重置`;
  if (mins < 1440) return `${Math.floor(mins / 60)}时${mins % 60}分后`;
  return `${Math.floor(mins / 1440)}天${Math.floor((mins % 1440) / 60)}时后`;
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
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragHoverIndex, setDragHoverIndex] = useState<number | null>(null);
  const rowHeightsRef = useRef<Record<string, number>>({});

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
        toast.error("设置仍在加载中，请稍候");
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
        toast.error(settingsRef.current.saveError || "保存设置失败，请重试");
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
      toast.show("已刷新最新配额与 Token 数据", { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const rotateMutation = useMutation({
    mutationFn: () => callRotate({}),
    onSuccess: (next) => {
      queryClient.setQueryData(["widget-status", host.id], next);
      toast.show("已生成新配对码", { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const deviceMutation = useMutation({
    mutationFn: (input: { action: "create" | "revoke" | "delete"; id?: string; name?: string }) =>
      callDevice(input),
    onSuccess: (res, vars) => {
      if (vars.action === "create" && res.createdToken) {
        setManualToken(res.createdToken);
        toast.show("已生成只读令牌（仅显示一次）", { variant: "success" });
      } else {
        toast.show("设备列表已更新", { variant: "info" });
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
        : `${res.detail}: ${res.error || "Failed"}`;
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
          ? `已复制 ${res.filename}（含云端凭据，请勿分享）`
          : `已复制 ${res.filename}`,
        { variant: "success" },
      );
    },
    onError: () => toast.error("复制失败，请检查剪贴板权限"),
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
          paddingHorizontal: 10,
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
          borderRadius: 12,
          padding: 14,
          gap: 10,
        },
        subCardDragging: {
          borderColor: theme.colors.accent,
        },
        subCardDropTarget: {
          borderColor: theme.colors.statusWarning,
        },
        subTopRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
        },
        subTitleRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          flex: 1,
          minWidth: 0,
        },
        subRightRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
        },
        pctText: {
          fontSize: 18,
          fontWeight: "700",
          fontVariant: ["tabular-nums"],
          marginRight: 2,
        },
        checkboxBox: {
          width: 20,
          height: 20,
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
          paddingHorizontal: 4,
          paddingVertical: 4,
          borderRadius: 6,
          backgroundColor: theme.colors.surface2,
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

  const allCards = data?.allSubscriptions || [];
  const shownIdSet = new Set(data?.shownIds || []);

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
      trimmed ? `已保存 HTTPS 地址：${trimmed}` : "已清空自定义地址",
    );
    if (ok) setCustomUrlDraft(null);
  }

  async function saveGistConfig() {
    const nextId = effectiveGistId.trim();
    const nextFile = effectiveGistFile.trim() || "paseo-usage-snapshot.json";
    const ok = await queueSettingsPatch(
      (prev) => ({ ...prev, gistId: nextId, gistFileName: nextFile }),
      nextId ? `已保存 Gist 配置：${nextId}` : "已保存 Gist 配置（首次推送自动创建）",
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
      "已保存 Webhook 配置",
    );
    if (ok) {
      setWebhookPushDraft(null);
      setWebhookPullDraft(null);
    }
  }

  async function changeRefreshStrategy(strategy: RefreshStrategy) {
    await queueSettingsPatch(
      (prev) => ({ ...prev, refreshStrategy: strategy }),
      `已切换刷新间隔：${REFRESH_OPTIONS.find((o) => o.value === strategy)?.label || strategy}`,
    );
  }

  async function changeWidgetDirection(nextMode: "remaining" | "used") {
    await queueSettingsPatch(
      (prev) => ({ ...prev, widgetMode: nextMode }),
      `小组件已切换为显示「${nextMode === "used" ? "已用 %" : "剩余 %"}」`,
    );
  }

  async function selectSmallWidgetCard(cardId: string) {
    const picked = allCards.find((c) => c.id === cardId);
    const name = picked ? displayedLabel(picked) : cardId;
    await queueSettingsPatch(
      (prev) => ({ ...prev, widgetCard: cardId }),
      cardId ? `小号卡片已指定：${name}` : "小号卡片已设为自动",
    );
  }

  async function toggleFollowAll() {
    const ids = allCards.map((c) => c.id);
    await queueSettingsPatch((prev) => {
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
    }, followAll ? "已切换为手动筛选显示" : "已切换为跟随 Paseo 全部订阅");
  }

  async function toggleCardVisibility(card: SubscriptionCard) {
    const shownNow = isCardShown(card);
    if (shownNow && visibleCards.length <= 1 && allCards.length > 0) {
      toast.error("至少保留一张订阅卡片显示");
      return;
    }

    await queueSettingsPatch((prev) => {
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
    }, shownNow ? `已隐藏「${displayedLabel(card)}」` : `已显示「${displayedLabel(card)}」`);
  }

  async function reorderCards(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
    if (fromIndex >= allCards.length || toIndex >= allCards.length) return;

    const reordered = [...allCards];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    const nextOrder = reordered.map((c) => c.id);

    await queueSettingsPatch((prev) => {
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
    }, "已更新卡片排序");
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
      trimmed ? `已将「${card.label}」重命名为「${trimmed}」` : "已恢复默认显示名称",
    );
    if (ok) {
      setEditingNameId(null);
    }
  }

  async function changeSourcePreference(dupKey: string, pref: SourcePreference) {
    await queueSettingsPatch((prev) => {
      const nextPref = { ...prev.sourcePreference };
      if (pref === "auto") delete nextPref[dupKey];
      else nextPref[dupKey] = pref;
      return { ...prev, sourcePreference: nextPref };
    }, `重复源策略：${SOURCE_PREF_TEXT[pref]}`);
  }

  const createDragResponder = (card: SubscriptionCard, index: number) =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => allCards.length > 1,
      onMoveShouldSetPanResponder: (_, gs) => allCards.length > 1 && Math.abs(gs.dy) > 4,
      onPanResponderGrant: () => {
        setDraggingId(card.id);
        setDragHoverIndex(index);
      },
      onPanResponderMove: (_, gs) => {
        const h = rowHeightsRef.current[card.id] || 96;
        const deltaSteps = Math.round(gs.dy / h);
        const target = Math.max(0, Math.min(allCards.length - 1, index + deltaSteps));
        setDragHoverIndex(target);
      },
      onPanResponderRelease: (_, gs) => {
        const h = rowHeightsRef.current[card.id] || 96;
        const deltaSteps = Math.round(gs.dy / h);
        const target = Math.max(0, Math.min(allCards.length - 1, index + deltaSteps));
        setDraggingId(null);
        setDragHoverIndex(null);
        if (target !== index) {
          void reorderCards(index, target);
        }
      },
      onPanResponderTerminate: () => {
        setDraggingId(null);
        setDragHoverIndex(null);
      },
    });

  const renderProgressFill = (win: QuotaWindow | undefined) => {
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
      <View style={styles.barTrack}>
        <View style={{ height: 6, width: widthPct, backgroundColor: fillColor }} />
      </View>
    );
  };

  const statusReady =
    activeMode === "cloud" ? Boolean(data?.cloud.configured) : Boolean(data?.direct.running);
  const statusColor = statusReady ? theme.colors.statusSuccess : theme.colors.statusWarning;
  const statusText =
    activeMode === "cloud"
      ? data?.cloud.configured
        ? "云端就绪"
        : "云端待配置"
      : data?.direct.running
        ? "直连就绪"
        : "直连未就绪";

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.container}>
      {/* Compact Header */}
      <View style={styles.headerRow}>
        <View style={styles.titleGroup}>
          <Text style={styles.title}>iPhone 额度小组件</Text>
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
          <Pressable
            accessibilityRole="button"
            style={styles.btnSecondary}
            onPress={() => refreshMutation.mutate()}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.btnSecondaryText}>
              {refreshMutation.isPending ? "刷新中..." : "刷新"}
            </Text>
          </Pressable>
          {onOpenSettings && (
            <Pressable
              accessibilityRole="button"
              style={styles.btnSecondary}
              onPress={onOpenSettings}
            >
              <Icon name="Settings" size={14} color={theme.colors.foreground} />
              <Text style={styles.btnSecondaryText}>设置</Text>
            </Pressable>
          )}
        </View>
      </View>

      {statusQuery.isError && (
        <View style={styles.calloutErr}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
            状态读取失败：{statusQuery.error instanceof Error ? statusQuery.error.message : String(statusQuery.error)}
          </Text>
        </View>
      )}

      <View style={styles.mainGrid}>
        {/* Primary Pane: Token metrics, widget layout controls, subscription cards */}
        <View style={styles.primaryPane}>
          {/* 2-tile Token summary */}
          <View style={styles.kpiRow}>
            <View style={styles.kpiTile}>
              <Text style={styles.muted}>今日真实 Token</Text>
              <Text style={styles.kpiValue}>{compactNumber(data?.overview.usage.today?.totalTokens)}</Text>
              <Text style={styles.muted}>
                {data?.overview.usage.today
                  ? `${data.overview.usage.today.requests} 次 · 命中 ${
                      data.overview.usage.today.cacheHitPercent != null
                        ? `${data.overview.usage.today.cacheHitPercent}%`
                        : "-"
                    }`
                  : "暂无今日会话"}
              </Text>
            </View>
            <View style={styles.kpiTile}>
              <Text style={styles.muted}>近 7 日 Token</Text>
              <Text style={styles.kpiValue}>{compactNumber(data?.overview.usage.week?.totalTokens)}</Text>
              <Text style={styles.muted}>更新于 {formatClock(data?.overview.sources.quotas.observedAt)}</Text>
            </View>
          </View>

          {/* Unified compact widget display controls */}
          <View style={styles.surfaceCard}>
            <Text style={styles.sectionTitle}>小组件配置</Text>

            <View style={styles.controlRow}>
              <Text style={styles.controlLabel}>显示口径</Text>
              <View style={styles.segmentedWrap}>
                {(
                  [
                    { value: "remaining", label: "剩余 %" },
                    { value: "used", label: "已用 %" },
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
              <Text style={styles.controlLabel}>刷新节奏</Text>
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
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 8 }}>
              <Text style={styles.controlLabel}>小号默认卡片</Text>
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
                    自动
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

          {/* Subscription cards section */}
          <View style={styles.sectionHeader}>
            <View style={styles.actionsRow}>
              <Text style={styles.sectionTitle}>订阅卡片</Text>
              <View style={styles.tagChip}>
                <Text style={styles.muted}>
                  显示 {visibleCards.length}/{allCards.length}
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
                {followAll ? "跟随全部 ✓" : "手动勾选"}
              </Text>
            </Pressable>
          </View>

          {data?.extraQuota.extraFeedError ? (
            <View style={styles.calloutWarn}>
              <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                外部配额源异常：{data.extraQuota.extraFeedError}
              </Text>
            </View>
          ) : null}

          {allCards.length ? (
            allCards.map((card, idx) => {
              const primary = card.windows[0];
              const secondary = card.windows[1];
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
              const dragResponder = createDragResponder(card, idx);
              const isDragging = draggingId === card.id;
              const isDropTarget = dragHoverIndex === idx && draggingId !== null && !isDragging;
              const hasDuplicateChoice = Boolean(
                card.availableOrigins && card.availableOrigins.length > 1 && card.duplicateKey,
              );
              const currentPref: SourcePreference =
                (card.duplicateKey && sourcePrefs[card.duplicateKey]) ||
                sourcePrefs[card.provider] ||
                "auto";

              return (
                <View
                  key={card.id}
                  onLayout={(e) => {
                    const h = e.nativeEvent.layout.height;
                    if (h > 40) rowHeightsRef.current[card.id] = h + 14;
                  }}
                  style={[
                    styles.subCard,
                    !shown && { opacity: 0.5 },
                    isDragging && styles.subCardDragging,
                    isDropTarget && styles.subCardDropTarget,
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
                          <Icon name="Check" size={12} color={theme.colors.accentForeground} />
                        ) : null}
                      </Pressable>

                      <ProviderIcon provider={card.provider} size={17} color={theme.colors.foreground} />
                      <Text
                        numberOfLines={1}
                        style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "600", flexShrink: 1 }}
                      >
                        {titleText}
                      </Text>

                      {card.plan ? (
                        <View style={styles.tagChip}>
                          <Text style={styles.muted}>{card.plan}</Text>
                        </View>
                      ) : null}

                      {card.origin === "extra-feed" ? (
                        <View style={styles.tagChip}>
                          <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                            外部源
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.subRightRow}>
                      <Text style={[styles.pctText, { color: pctColor }]}>
                        {pct == null ? "-" : `${widgetMode === "used" ? "用 " : ""}${Math.round(pct)}%`}
                      </Text>

                      <Pressable
                        accessibilityRole="button"
                        style={styles.btnMini}
                        onPress={() => startEditingName(card)}
                      >
                        <Icon name="Pencil" size={11} color={theme.colors.foregroundMuted} />
                        <Text style={styles.muted}>改名</Text>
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

                  {renderProgressFill(primary)}

                  <View style={styles.metaRow}>
                    <Text style={styles.muted}>
                      {primary ? `${primary.label} · ${formatReset(primary)}` : "暂无可用窗口"}
                      {card.stale ? " · 缓存" : ""}
                    </Text>
                    <Text style={styles.muted}>
                      {secondary
                        ? `${secondary.label} ${
                            widgetMode === "used"
                              ? Math.round(secondary.usedPercent ?? 0)
                              : Math.round(secondary.remainingPercent ?? 0)
                          }%`
                        : ""}
                      {card.usage?.today
                        ? `${secondary ? " · " : ""}今日 ${compactNumber(card.usage.today.totalTokens)}`
                        : ""}
                    </Text>
                  </View>

                  {card.error ? (
                    <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                      {card.error}
                      {card.provider === "codex" && /fetch failed/i.test(card.error)
                        ? "（若开启代理，请为 Paseo 设置 NODE_USE_ENV_PROXY=1）"
                        : ""}
                    </Text>
                  ) : null}

                  {hasDuplicateChoice && card.duplicateKey ? (
                    <View style={styles.duplicateBar}>
                      <Text style={styles.muted}>重复来源保留</Text>
                      <View style={styles.segmentedWrap}>
                        {SOURCE_PREF_OPTIONS.map((opt) => {
                          const active = currentPref === opt.value;
                          return (
                            <Pressable
                              key={opt.value}
                              accessibilityRole="button"
                              style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                              onPress={() => void changeSourcePreference(card.duplicateKey!, opt.value)}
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
                                {opt.label}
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
                        placeholder={`输入显示名称（默认 ${card.label}）`}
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
                          保存
                        </Text>
                      </Pressable>
                      {savedCustom ? (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => void saveCustomCardName(card, "")}
                        >
                          <Text style={styles.muted}>还原</Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        style={styles.btnMini}
                        onPress={() => setEditingNameId(null)}
                      >
                        <Text style={styles.muted}>取消</Text>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              );
            })
          ) : (
            <View style={styles.surfaceCard}>
              <Text style={styles.muted}>
                暂未获取到订阅配额。请点击右上角「刷新」，或在「设置」中接入外部配额 JSON 源。
              </Text>
            </View>
          )}
        </View>

        {/* Companion Dock: QR Pairing, Scriptable scripts, Paired Devices */}
        <View style={styles.sideDock}>
          {/* Pairing Card */}
          <View style={styles.surfaceCard}>
            <Text style={styles.sectionTitle}>手机配对</Text>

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
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {activeMode === "tailscale" && (
              <Text style={styles.muted}>
                {data?.direct.tailscale.connected
                  ? `${data.direct.tailscale.ip}:${directPort}${data.direct.tailscale.dnsName ? ` · ${data.direct.tailscale.dnsName}` : ""}`
                  : data?.direct.tailscale.error || `等待检测 Tailscale · 端口 ${directPort}`}
              </Text>
            )}

            {activeMode === "lan" && (
              <View style={{ gap: 8 }}>
                <Text style={styles.controlLabel}>监听网卡（端口 {directPort}）</Text>
                <View style={styles.actionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.pill, !lanAddress && styles.pillActive]}
                    onPress={() =>
                      void queueSettingsPatch((prev) => ({ ...prev, lanAddress: "" }), "已切换为自动选择网卡")
                    }
                  >
                    <Text
                      style={{
                        color: !lanAddress ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: !lanAddress ? "600" : "500",
                      }}
                    >
                      自动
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
                              `已绑定局域网地址 ${addr}`,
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
                    placeholder="https://usage.example.com"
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
                      保存
                    </Text>
                  </Pressable>
                </View>
                <Text style={styles.muted}>需反向代理至本机 127.0.0.1:{directPort}</Text>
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
                        !cloudEnabled ? "已开启云端定时推送" : "已关闭云端定时推送",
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
                      {cloudEnabled ? "定时推送 ✓" : "推送已暂停"}
                    </Text>
                  </Pressable>

                  <View style={styles.segmentedWrap}>
                    {(
                      [
                        { sec: 60, label: "1m" },
                        { sec: 180, label: "3m" },
                        { sec: 300, label: "5m" },
                        { sec: 600, label: "10m" },
                      ] as const
                    ).map((opt) => {
                      const active = cloudPushIntervalSec === opt.sec;
                      return (
                        <Pressable
                          key={opt.sec}
                          accessibilityRole="button"
                          style={[styles.segmentedItem, active && styles.segmentedItemActive]}
                          onPress={() =>
                            void queueSettingsPatch(
                              (prev) => ({ ...prev, cloudPushIntervalSec: opt.sec }),
                              `推送间隔已设为 ${opt.label}`,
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
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                <View style={styles.segmentedWrap}>
                  {(
                    [
                      { value: "github-gist", label: "Secret Gist" },
                      { value: "webhook", label: "HTTPS Webhook" },
                    ] as const
                  ).map((prov) => {
                    const active = cloudProvider === prov.value;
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
                            `云端通道已切换为 ${prov.label}`,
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
                          {prov.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {cloudProvider === "github-gist" ? (
                  <View style={{ gap: 8 }}>
                    <Text style={styles.muted}>
                      Secret Gist 为未列出链接，凭链接可读脱敏快照。
                    </Text>
                    <TextInput
                      style={styles.inputBlock}
                      value={effectiveGistId}
                      placeholder="Gist ID（留空首次推送自动创建）"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setGistIdDraft}
                    />
                    <View style={styles.actionsRow}>
                      <TextInput
                        style={styles.textInput}
                        value={effectiveGistFile}
                        placeholder="paseo-usage-snapshot.json"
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
                          保存
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.controlRow}>
                      <Text style={styles.muted}>
                        GitHub Token：{data?.cloud.hasPushToken ? "已保存" : "未设置"}
                      </Text>
                      {onOpenSettings && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={onOpenSettings}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                            配置 Token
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
                      placeholder="Push URL (https://...)"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setWebhookPushDraft}
                    />
                    <TextInput
                      style={styles.inputBlock}
                      value={effectiveWebhookPull}
                      placeholder="Pull URL（留空复用 Push URL）"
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
                                  `Push 方法已设为 ${m}`,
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
                          保存
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.controlRow}>
                      <Text style={styles.muted}>
                        Token：Push {data?.cloud.hasPushToken ? "✓" : "未设"} · Pull{" "}
                        {data?.cloud.hasPullToken ? "✓" : "未设"}
                      </Text>
                      {onOpenSettings && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={onOpenSettings}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                            配置 Token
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
                  {data?.qrTargetLabel || "尚未生成配对二维码"}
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
                      <Text style={styles.btnPrimaryText}>前往设置 GitHub Token</Text>
                    </Pressable>
                  )}
              </View>
            )}

            {data?.qrTargetLabel ? (
              <Text selectable numberOfLines={2} style={styles.muted}>
                {data.qrTargetLabel}
                {activeMode !== "cloud" && data.direct.pairingCodeExpiresInSec > 0
                  ? ` · ${Math.floor(data.direct.pairingCodeExpiresInSec / 60)}分${
                      data.direct.pairingCodeExpiresInSec % 60
                    }秒`
                  : ""}
              </Text>
            ) : null}

            {data?.qrContainsSecret ? (
              <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                二维码含只读凭据，请勿公开分享。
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
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>换码</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => testMutation.mutate("direct")}
                  >
                    <Icon name="Activity" size={13} color={theme.colors.foreground} />
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>测试</Text>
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
                      立即推送
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => testMutation.mutate("cloud-pull")}
                  >
                    <Icon name="DownloadCloud" size={13} color={theme.colors.foreground} />
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>测试拉取</Text>
                  </Pressable>
                </>
              )}

              {data?.pairingPayload ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.btnMini}
                  onPress={() =>
                    void copyText(data.pairingPayload)
                      .then(() => toast.show("已复制配对链接", { variant: "success" }))
                      .catch(() => toast.error("复制失败"))
                  }
                >
                  <Icon name="Copy" size={13} color={theme.colors.foreground} />
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>复制链接</Text>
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
            <Text style={styles.sectionTitle}>Scriptable 脚本</Text>
            <Pressable
              accessibilityRole="button"
              style={styles.btnPrimary}
              onPress={() => copyScriptMutation.mutate({ kind: "widget", embedConfig: true })}
            >
              <Icon name="Copy" size={14} color={theme.colors.accentForeground} />
              <Text style={styles.btnPrimaryText}>复制 UsageWidget.js (含当前配置)</Text>
            </Pressable>
            <View style={styles.actionsRow}>
              <Pressable
                accessibilityRole="button"
                style={[styles.btnSecondary, { flex: 1 }]}
                onPress={() => copyScriptMutation.mutate({ kind: "setup", embedConfig: false })}
              >
                <Icon name="FileCode" size={13} color={theme.colors.foreground} />
                <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>复制 Setup 脚本</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.btnSecondary}
                onPress={() => setShowInstallGuide((prev) => !prev)}
              >
                <Text style={styles.muted}>
                  {showInstallGuide ? "收起步骤 ▾" : "安装步骤 ▸"}
                </Text>
              </Pressable>
            </View>

            {showInstallGuide && (
              <Text style={styles.bodyText}>
                1. 在 iPhone 安装免费 App Scriptable。{"\n"}
                2. 点击上方「复制 UsageWidget.js」粘贴新建同名脚本（推荐）。{"\n"}
                3. 运行一次（或扫码运行 Setup 脚本）写入 iOS Keychain。{"\n"}
                4. 主屏幕添加 Scriptable 组件选 UsageWidget 即可，显示内容跟随左侧同步。
              </Text>
            )}
          </View>

          {/* Devices or Cloud status card */}
          <View style={styles.surfaceCard}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>
                {activeMode === "cloud" ? "云端推送状态" : "已配对设备"}
              </Text>
              {activeMode !== "cloud" && (
                <Pressable
                  accessibilityRole="button"
                  style={styles.btnMini}
                  onPress={() => deviceMutation.mutate({ action: "create", name: "iPhone" })}
                >
                  <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>签发令牌</Text>
                </Pressable>
              )}
            </View>

            {activeMode === "cloud" ? (
              <View style={{ gap: 6 }}>
                <Text style={styles.bodyText}>
                  {data?.cloud.provider === "github-gist"
                    ? "GitHub Secret Gist（未列出）"
                    : "自定义 HTTPS Webhook"}
                </Text>
                <Text style={styles.muted}>
                  上次推送：{data?.cloud.lastPushAt ? formatClock(data.cloud.lastPushAt) : "尚未推送"}
                  {data?.cloud.lastPushOk === true
                    ? " · 成功"
                    : data?.cloud.lastPushOk === false
                      ? ` · 失败 (${data.cloud.lastPushError})`
                      : ""}
                </Text>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                {manualToken ? (
                  <View style={styles.calloutOk}>
                    <Text style={{ color: theme.colors.statusSuccess, fontSize: 12, fontWeight: "600" }}>
                      新只读令牌（仅显示一次）：
                    </Text>
                    <Text selectable style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {manualToken}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.btnMini, { alignSelf: "flex-start" }]}
                      onPress={() =>
                        void copyText(manualToken).then(() => toast.show("已复制令牌", { variant: "success" }))
                      }
                    >
                      <Text style={styles.muted}>复制令牌</Text>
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
                          {dev.name} {dev.revokedAt ? "(已撤销)" : ""}
                        </Text>
                        <Text style={styles.muted}>
                          配对 {formatClock(dev.createdAt)} · 访问 {formatClock(dev.lastAccessAt)}
                        </Text>
                      </View>
                      {!dev.revokedAt ? (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => deviceMutation.mutate({ action: "revoke", id: dev.id })}
                        >
                          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>撤销</Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => deviceMutation.mutate({ action: "delete", id: dev.id })}
                        >
                          <Text style={styles.muted}>删除</Text>
                        </Pressable>
                      )}
                    </View>
                  ))
                ) : (
                  <Text style={styles.muted}>暂无已配对 iPhone</Text>
                )}
              </View>
            )}
          </View>
        </View>
      </View>
    </ScrollView>
  );
}
