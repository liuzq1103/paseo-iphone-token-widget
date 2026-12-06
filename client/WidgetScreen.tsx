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
import type { CloudProvider, ConnectionMode, QuotaWindow, RefreshStrategy, SubscriptionCard } from "../shared/types";

interface WidgetScreenProps extends PluginScreenProps {
  onOpenSettings?: () => void;
}

const MODE_OPTIONS: ReadonlyArray<{ value: ConnectionMode; label: string; hint: string }> = [
  { value: "tailscale", label: "Tailscale 直连", hint: "推荐 · 尾网加密" },
  { value: "lan", label: "局域网直连", hint: "同 Wi-Fi 内网" },
  { value: "custom", label: "自定义 HTTPS", hint: "反代 / 域名" },
  { value: "cloud", label: "云端快照", hint: "无需 Tailscale" },
];

const REFRESH_OPTIONS: ReadonlyArray<{ value: RefreshStrategy; label: string }> = [
  { value: "smart", label: "智能更新" },
  { value: "1m", label: "每 1 分钟" },
  { value: "2m", label: "每 2 分钟" },
  { value: "5m", label: "每 5 分钟" },
];

const ORIGIN_BADGE: Record<string, string> = {
  "extra-feed": "外部配额源",
};

function compactNumber(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return "—";
  if (val >= 1e9) return `${(val / 1e9).toFixed(2).replace(/\.?0+$/, "")}B`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(val));
}

function formatReset(win: QuotaWindow): string {
  if (win.expired) return "已到期";
  if (!win.resetsAt) return "重置时间未知";
  const mins = Math.ceil((Date.parse(win.resetsAt) - Date.now()) / 60_000);
  if (mins <= 0) return "已到期";
  if (mins < 60) return `${mins} 分后重置`;
  if (mins < 1440) return `${Math.floor(mins / 60)}时${mins % 60}分后重置`;
  return `${Math.floor(mins / 1440)}天${Math.floor((mins % 1440) / 60)}时后重置`;
}

function formatClock(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

function defaultCardLabel(card: SubscriptionCard): string {
  return card.account ? `${card.vendor} · ${card.account}` : card.vendor;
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
  const [saveNote, setSaveNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [customUrlDraft, setCustomUrlDraft] = useState<string | null>(null);
  const [gistIdDraft, setGistIdDraft] = useState<string | null>(null);
  const [gistFileDraft, setGistFileDraft] = useState<string | null>(null);
  const [webhookPushDraft, setWebhookPushDraft] = useState<string | null>(null);
  const [webhookPullDraft, setWebhookPullDraft] = useState<string | null>(null);
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragHoverIndex, setDragHoverIndex] = useState<number | null>(null);
  const rowHeightsRef = useRef<Record<string, number>>({});

  // Serialized save queue + revision synchronization so rapid desktop toggles never collide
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
    const task = async (): Promise<boolean> => {
      const snap = settingsRef.current;
      if (snap.status !== "ready") return false;
      const prevRev = snap.revision;
      const next = updater(snap.values);
      const ok = await snap.save(next, prevRev);
      if (ok) {
        if (successText) setSaveNote({ ok: true, text: successText });
        await new Promise<void>((resolve) => {
          if (settingsRef.current.status === "ready" && settingsRef.current.revision !== prevRev) {
            resolve();
            return;
          }
          const timer = setTimeout(resolve, 450);
          revWaitersRef.current.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
      } else if (settingsRef.current.saveError) {
        setSaveNote({ ok: false, text: settingsRef.current.saveError });
        toast.error(settingsRef.current.saveError);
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
      toast.show("已强制刷新 Paseo 订阅配额与本地 Token 用量", { variant: "success" });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const rotateMutation = useMutation({
    mutationFn: () => callRotate({}),
    onSuccess: (next) => {
      queryClient.setQueryData(["widget-status", host.id], next);
      toast.show("已生成新的一次性配对码", { variant: "success" });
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
          ? `已复制 ${res.filename}（含云端配置与令牌，请妥善保管）`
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
          padding: layout.compact ? 14 : 22,
          gap: 16,
        },
        headerRow: {
          flexDirection: (layout.compact ? "column" : "row") as "column" | "row",
          justifyContent: "space-between",
          alignItems: (layout.compact ? "flex-start" : "center") as "flex-start" | "center",
          gap: 12,
        },
        title: {
          color: theme.colors.foreground,
          fontSize: layout.compact ? 20 : 22,
          fontWeight: "600",
        },
        subtitle: {
          color: theme.colors.foregroundMuted,
          fontSize: 13,
          marginTop: 2,
        },
        actionsRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
        },
        btnPrimary: {
          backgroundColor: theme.colors.accent,
          paddingHorizontal: 14,
          paddingVertical: 8,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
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
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
        },
        btnSecondaryText: {
          color: theme.colors.foreground,
          fontSize: 13,
          fontWeight: "500",
        },
        btnMini: {
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 6,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
        },
        grid: {
          flexDirection: (layout.compact ? "column" : "row") as "column" | "row",
          gap: 16,
          alignItems: "stretch",
        },
        column: {
          flex: 1,
          gap: 16,
        },
        card: {
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 12,
          padding: 16,
          gap: 12,
        },
        cardTitleRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        },
        cardTitle: {
          color: theme.colors.foreground,
          fontSize: 15,
          fontWeight: "600",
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
        modeGrid: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
        },
        modeChip: {
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 7,
        },
        modeChipActive: {
          backgroundColor: theme.colors.accent,
          borderColor: theme.colors.accent,
        },
        pill: {
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 6,
        },
        pillActive: {
          backgroundColor: theme.colors.accent,
          borderColor: theme.colors.accent,
        },
        qrBox: {
          backgroundColor: "#ffffff",
          padding: 12,
          borderRadius: 12,
          alignSelf: "center",
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        bannerOk: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusSuccess,
          borderRadius: 8,
          padding: 10,
        },
        bannerWarn: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusWarning,
          borderRadius: 8,
          padding: 10,
        },
        bannerErr: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.statusDanger,
          borderRadius: 8,
          padding: 10,
        },
        metricRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          gap: 12,
        },
        metricBox: {
          flex: 1,
          backgroundColor: theme.colors.surface2,
          borderRadius: 8,
          padding: 10,
          gap: 4,
        },
        metricValue: {
          color: theme.colors.foreground,
          fontSize: 18,
          fontWeight: "600",
        },
        controlBlock: {
          backgroundColor: theme.colors.surface2,
          borderRadius: 8,
          padding: 10,
          gap: 8,
        },
        subCard: {
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 10,
          padding: 12,
          gap: 8,
        },
        subCardDragging: {
          borderColor: theme.colors.accent,
        },
        subCardDropTarget: {
          borderColor: theme.colors.statusWarning,
        },
        subHeader: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        },
        subLeftControls: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flex: 1,
          minWidth: 180,
        },
        checkboxBox: {
          width: 20,
          height: 20,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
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
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        badgeTag: {
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 5,
          paddingHorizontal: 6,
          paddingVertical: 2,
        },
        renameRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        },
        renameInput: {
          flex: 1,
          backgroundColor: theme.colors.surface1,
          color: theme.colors.foreground,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 5,
          fontSize: 12,
        },
        barTrack: {
          height: 5,
          backgroundColor: theme.colors.border,
          borderRadius: 3,
          overflow: "hidden",
        },
        deviceRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingVertical: 8,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          gap: 8,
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
  const effectiveGistId =
    gistIdDraft ?? (readyValues?.gistId || data?.cloud.gistId || "");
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
  const allCards = data?.allSubscriptions || [];
  const shownIdSet = new Set(data?.shownIds || []);

  const isCardShown = (card: SubscriptionCard): boolean => {
    if (shownIdSet.size > 0) return shownIdSet.has(card.id);
    if (hiddenIds.has(card.id) || hiddenIds.has(card.provider)) return false;
    return followAll || subscriptionsChoice.includes(card.id) || subscriptionsChoice.includes(card.provider);
  };

  const visibleCards = allCards.filter((card) => isCardShown(card));
  const pickedMissing =
    Boolean(widgetCard) &&
    visibleCards.length > 0 &&
    !visibleCards.some(
      (c) =>
        c.id === widgetCard ||
        c.provider === widgetCard ||
        (c.account || "").toLowerCase() === widgetCard.toLowerCase(),
    );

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
      trimmed ? `已保存自定义 HTTPS 地址：${trimmed}` : "已清空自定义 HTTPS 地址",
    );
    if (ok) setCustomUrlDraft(null);
  }

  async function saveGistConfig() {
    const nextId = effectiveGistId.trim();
    const nextFile = effectiveGistFile.trim() || "paseo-usage-snapshot.json";
    const ok = await queueSettingsPatch(
      (prev) => ({ ...prev, gistId: nextId, gistFileName: nextFile }),
      nextId ? `已保存 Gist 配置：${nextId}` : "已保存 Gist 配置（首次推送将自动创建未列出 Gist）",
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
      "已保存 HTTPS Webhook 地址配置",
    );
    if (ok) {
      setWebhookPushDraft(null);
      setWebhookPullDraft(null);
    }
  }

  async function changeRefreshStrategy(strategy: RefreshStrategy) {
    await queueSettingsPatch(
      (prev) => ({ ...prev, refreshStrategy: strategy }),
      `更新节奏已切换为「${REFRESH_OPTIONS.find((o) => o.value === strategy)?.label || strategy}」，下次生效`,
    );
  }

  async function changeWidgetDirection(nextMode: "remaining" | "used") {
    await queueSettingsPatch(
      (prev) => ({ ...prev, widgetMode: nextMode }),
      `已切换为显示「${nextMode === "used" ? "已用 %" : "剩余 %"}」，三种尺寸组件同步生效`,
    );
  }

  async function selectSmallWidgetCard(cardId: string) {
    await queueSettingsPatch(
      (prev) => ({ ...prev, widgetCard: cardId }),
      cardId ? `小号组件已指定显示：${cardId}` : "小号组件已恢复为「自动（跟着第一个有数的）」",
    );
  }

  async function toggleFollowAll() {
    const ids = allCards.map((c) => c.id);
    await queueSettingsPatch((prev) => {
      const currentlyFollowing = prev.subscriptions.includes("*");
      if (currentlyFollowing) {
        const picked = ids.filter(
          (id) => !prev.subscriptionHidden.includes(id),
        );
        return {
          ...prev,
          subscriptions: picked.length > 0 ? picked : ids.slice(0, 1),
        };
      }
      return {
        ...prev,
        subscriptions: ["*"],
      };
    }, followAll ? "已切换为仅显示勾选的订阅（不再自动跟随新增）" : "已切换为跟随 Paseo 全部订阅");
  }

  async function toggleCardVisibility(card: SubscriptionCard) {
    const shownNow = isCardShown(card);
    if (shownNow && visibleCards.length <= 1 && allCards.length > 0) {
      toast.error("至少保留一张订阅卡片显示，小组件才不会空白");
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
    }, "已更新订阅显示设置，iPhone 下次刷新生效");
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
    }, "已更新排列顺序，iPhone 与网页端将同步按新顺序显示");
  }

  async function saveCustomCardName(card: SubscriptionCard, rawValue: string) {
    const trimmed = rawValue.trim();
    if (trimmed.includes("·")) {
      toast.error("自定义名称不能包含分隔符 ·");
      return;
    }
    const existing = (customNames[card.id] || "").trim();
    if (trimmed === existing) return;

    await queueSettingsPatch((prev) => {
      const nextNames = { ...prev.names };
      if (trimmed) nextNames[card.id] = trimmed.slice(0, 32);
      else delete nextNames[card.id];
      return { ...prev, names: nextNames };
    }, trimmed ? `已将显示名称修改为「${trimmed.slice(0, 32)}」` : "已恢复默认显示名称");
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
        const h = rowHeightsRef.current[card.id] || 110;
        const deltaSteps = Math.round(gs.dy / h);
        const target = Math.max(0, Math.min(allCards.length - 1, index + deltaSteps));
        setDragHoverIndex(target);
      },
      onPanResponderRelease: (_, gs) => {
        const h = rowHeightsRef.current[card.id] || 110;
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
        <View style={{ height: 5, width: widthPct, backgroundColor: fillColor }} />
      </View>
    );
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.container}>
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.title}>iPhone 额度小组件</Text>
          <Text style={styles.subtitle}>
            宿主 {host.label} · 桌面端控制 iPhone 显示卡片、排序与别名，实时查看 Paseo 配额与本地 Token
          </Text>
        </View>
        <View style={styles.actionsRow}>
          <Pressable
            accessibilityRole="button"
            style={styles.btnSecondary}
            onPress={() => refreshMutation.mutate()}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={styles.btnSecondaryText}>
              {refreshMutation.isPending ? "强制刷新中..." : "刷新数据"}
            </Text>
          </Pressable>
          {onOpenSettings && (
            <Pressable
              accessibilityRole="button"
              style={styles.btnSecondary}
              onPress={onOpenSettings}
            >
              <Icon name="Settings" size={14} color={theme.colors.foreground} />
              <Text style={styles.btnSecondaryText}>插件设置</Text>
            </Pressable>
          )}
        </View>
      </View>

      {statusQuery.isError && (
        <View style={styles.bannerErr}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
            加载状态失败：{statusQuery.error instanceof Error ? statusQuery.error.message : String(statusQuery.error)}
          </Text>
        </View>
      )}

      <View style={styles.grid}>
        {/* Left column: Connection mode, QR pairing, Scriptable guide */}
        <View style={styles.column}>
          <View style={styles.card}>
            <View style={styles.cardTitleRow}>
              <Text style={styles.cardTitle}>1. 连接模式与扫码配对</Text>
              <Text style={styles.muted}>
                {activeMode === "cloud" ? "HTTPS 云端快照" : data?.direct.running ? "直连服务运行中" : "直连未就绪"}
              </Text>
            </View>

            <View style={styles.modeGrid}>
              {MODE_OPTIONS.map((opt) => {
                const active = activeMode === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="button"
                    style={[styles.modeChip, active && styles.modeChipActive]}
                    onPress={() => void switchMode(opt.value)}
                  >
                    <Text
                      style={{
                        color: active ? theme.colors.accentForeground : theme.colors.foreground,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {opt.label}
                    </Text>
                    <Text
                      style={{
                        color: active ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                        fontSize: 10,
                      }}
                    >
                      {opt.hint}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Mode-contextual inline settings (zero duplication with Plugin Settings) */}
            {activeMode === "tailscale" && (
              <View style={styles.controlBlock}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  Tailscale 直连参数
                </Text>
                <Text style={styles.muted}>
                  {data?.direct.tailscale.connected
                    ? `已绑定 Tailscale：${data.direct.tailscale.ip}${data.direct.tailscale.dnsName ? ` (${data.direct.tailscale.dnsName})` : ""} · 端口 ${directPort}`
                    : `${data?.direct.tailscale.error || "等待检测 Tailscale"} · 端口 ${directPort}`}
                  {onOpenSettings ? "（监听端口可在「插件设置」修改）" : ""}
                </Text>
              </View>
            )}

            {activeMode === "lan" && (
              <View style={styles.controlBlock}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  局域网监听网卡（端口 {directPort}）
                </Text>
                <View style={styles.actionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.pill, !lanAddress && styles.pillActive]}
                    onPress={() =>
                      void queueSettingsPatch(
                        (prev) => ({ ...prev, lanAddress: "" }),
                        "已切换为自动选择局域网网卡",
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
                      自动选择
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
                              `局域网监听网卡已切换为 ${addr}`,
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
                            {iface.name} ({addr})
                          </Text>
                        </Pressable>
                      );
                    }),
                  )}
                </View>
                <Text style={styles.muted}>
                  明文局域网扫码页不传输脚本文件，请点击下方「复制 UsageWidget.js」到 Scriptable。
                </Text>
              </View>
            )}

            {activeMode === "custom" && (
              <View style={styles.controlBlock}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  自定义外部 HTTPS 地址
                </Text>
                <View style={styles.renameRow}>
                  <TextInput
                    style={styles.renameInput}
                    value={effectiveCustomUrl}
                    placeholder="https://usage.example.com"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    onChangeText={setCustomUrlDraft}
                    onSubmitEditing={() => void saveCustomExternalUrl()}
                  />
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnMini}
                    onPress={() => void saveCustomExternalUrl()}
                  >
                    <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                      保存地址
                    </Text>
                  </Pressable>
                </View>
                <Text style={styles.muted}>
                  公网禁止明文 HTTP，需将域名反向代理至本机 127.0.0.1:{directPort}。
                </Text>
              </View>
            )}

            {activeMode === "cloud" && (
              <View style={styles.controlBlock}>
                <View style={styles.cardTitleRow}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    定时推送脱敏快照
                  </Text>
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
                        fontSize: 11,
                        fontWeight: "600",
                      }}
                    >
                      {cloudEnabled ? "✓ 已开启" : "已关闭"}
                    </Text>
                  </Pressable>
                </View>

                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  云端存储方式
                </Text>
                <View style={styles.actionsRow}>
                  {(
                    [
                      { value: "github-gist", label: "GitHub Secret Gist（未列出）" },
                      { value: "webhook", label: "自定义 HTTPS Webhook" },
                    ] as const
                  ).map((prov) => {
                    const active = cloudProvider === prov.value;
                    return (
                      <Pressable
                        key={prov.value}
                        accessibilityRole="button"
                        style={[styles.pill, active && styles.pillActive]}
                        onPress={() =>
                          void queueSettingsPatch(
                            (prev) => ({ ...prev, cloudProvider: prov.value }),
                            `已切换云端存储为「${prov.label}」`,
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
                          {prov.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={styles.muted}>
                  {cloudProvider === "github-gist"
                    ? "GitHub Secret Gist 为未列出（unlisted）链接而非严格私有，任何知道链接的人都可读取脱敏快照 JSON；如需严格鉴权请改用 HTTPS Webhook。"
                    : "通过 Bearer Token 鉴权的独立 HTTPS 端点保护快照读取。"}
                </Text>

                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  推送间隔
                </Text>
                <View style={styles.actionsRow}>
                  {(
                    [
                      { sec: 60, label: "60 秒" },
                      { sec: 180, label: "3 分钟" },
                      { sec: 300, label: "5 分钟" },
                      { sec: 600, label: "10 分钟" },
                    ] as const
                  ).map((opt) => {
                    const active = cloudPushIntervalSec === opt.sec;
                    return (
                      <Pressable
                        key={opt.sec}
                        accessibilityRole="button"
                        style={[styles.pill, active && styles.pillActive]}
                        onPress={() =>
                          void queueSettingsPatch(
                            (prev) => ({ ...prev, cloudPushIntervalSec: opt.sec }),
                            `云端推送间隔已设为每 ${opt.label}`,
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
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {cloudProvider === "github-gist" ? (
                  <View style={{ gap: 6 }}>
                    <TextInput
                      style={styles.renameInput}
                      value={effectiveGistId}
                      placeholder="GitHub Secret Gist ID（留空首次推送自动创建）"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setGistIdDraft}
                    />
                    <View style={styles.renameRow}>
                      <TextInput
                        style={styles.renameInput}
                        value={effectiveGistFile}
                        placeholder="paseo-usage-snapshot.json"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        onChangeText={setGistFileDraft}
                        onSubmitEditing={() => void saveGistConfig()}
                      />
                      <Pressable
                        accessibilityRole="button"
                        style={styles.btnMini}
                        onPress={() => void saveGistConfig()}
                      >
                        <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                          保存 Gist 配置
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.cardTitleRow}>
                      <Text style={styles.muted}>
                        GitHub Token（gist 权限）：{data?.cloud.hasPushToken ? "已保存" : "未设置"}
                      </Text>
                      {onOpenSettings && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={onOpenSettings}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                            配置 Token
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                ) : (
                  <View style={{ gap: 6 }}>
                    <TextInput
                      style={styles.renameInput}
                      value={effectiveWebhookPush}
                      placeholder="Push URL (https://worker.example.com/push)"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setWebhookPushDraft}
                    />
                    <TextInput
                      style={styles.renameInput}
                      value={effectiveWebhookPull}
                      placeholder="Pull URL (HTTPS，留空复用 Push URL)"
                      placeholderTextColor={theme.colors.foregroundMuted}
                      onChangeText={setWebhookPullDraft}
                      onSubmitEditing={() => void saveWebhookConfig()}
                    />
                    <View style={styles.cardTitleRow}>
                      <View style={styles.actionsRow}>
                        {(["POST", "PUT"] as const).map((m) => {
                          const active = webhookMethod === m;
                          return (
                            <Pressable
                              key={m}
                              accessibilityRole="button"
                              style={[styles.pill, active && styles.pillActive]}
                              onPress={() =>
                                void queueSettingsPatch(
                                  (prev) => ({ ...prev, webhookMethod: m }),
                                  `Webhook Push 方法已设为 ${m}`,
                                )
                              }
                            >
                              <Text
                                style={{
                                  color: active
                                    ? theme.colors.accentForeground
                                    : theme.colors.foreground,
                                  fontSize: 11,
                                  fontWeight: "600",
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
                        style={styles.btnMini}
                        onPress={() => void saveWebhookConfig()}
                      >
                        <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                          保存 Webhook 配置
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.cardTitleRow}>
                      <Text style={styles.muted}>
                        Webhook Token：Push {data?.cloud.hasPushToken ? "已保存" : "未设置"} · Pull{" "}
                        {data?.cloud.hasPullToken ? "已保存" : "未设置"}
                      </Text>
                      {onOpenSettings && (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={onOpenSettings}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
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
              <View style={styles.qrBox}>
                <Icon icon={{ svg: data.qrSvg }} size={184} />
              </View>
            ) : (
              <View style={styles.bannerWarn}>
                <Text style={{ color: theme.colors.statusWarning, fontSize: 13 }}>
                  {data?.qrTargetLabel || "尚未生成配对二维码"}
                </Text>
                {activeMode === "cloud" &&
                  cloudProvider === "github-gist" &&
                  !data?.cloud.hasPushToken &&
                  onOpenSettings && (
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.btnPrimary, { marginTop: 8, alignSelf: "flex-start" }]}
                      onPress={onOpenSettings}
                    >
                      <Text style={styles.btnPrimaryText}>前往「插件设置」填写云端 Token</Text>
                    </Pressable>
                  )}
              </View>
            )}

            {data?.qrTargetLabel ? (
              <Text selectable style={styles.muted}>
                目标：{data.qrTargetLabel}
                {activeMode !== "cloud" && data.direct.pairingCodeExpiresInSec > 0
                  ? ` · 配对码 ${Math.floor(data.direct.pairingCodeExpiresInSec / 60)}分${data.direct.pairingCodeExpiresInSec % 60}秒后过期`
                  : ""}
              </Text>
            ) : null}

            {data?.qrContainsSecret && (
              <Text style={{ color: theme.colors.statusWarning, fontSize: 11 }}>
                安全提示：云端模式二维码内含只读拉取凭据，请勿截图分享给他人。
              </Text>
            )}

            {activeMode !== "cloud" && data?.direct.error ? (
              <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                {data.direct.error}
              </Text>
            ) : null}

            <View style={styles.actionsRow}>
              {activeMode !== "cloud" ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnSecondary}
                    onPress={() => rotateMutation.mutate()}
                  >
                    <Icon name="QrCode" size={14} color={theme.colors.foreground} />
                    <Text style={styles.btnSecondaryText}>刷新配对码</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnSecondary}
                    onPress={() => testMutation.mutate("direct")}
                  >
                    <Icon name="Activity" size={14} color={theme.colors.foreground} />
                    <Text style={styles.btnSecondaryText}>测试直连接口</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnPrimary}
                    onPress={() => testMutation.mutate("cloud-push")}
                  >
                    <Icon name="UploadCloud" size={14} color={theme.colors.accentForeground} />
                    <Text style={styles.btnPrimaryText}>立即推送快照</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={styles.btnSecondary}
                    onPress={() => testMutation.mutate("cloud-pull")}
                  >
                    <Icon name="DownloadCloud" size={14} color={theme.colors.foreground} />
                    <Text style={styles.btnSecondaryText}>测试云端拉取</Text>
                  </Pressable>
                </>
              )}

              {data?.pairingPayload ? (
                <Pressable
                  accessibilityRole="button"
                  style={styles.btnSecondary}
                  onPress={() =>
                    void copyText(data.pairingPayload)
                      .then(() => toast.show("已复制配对链接", { variant: "success" }))
                      .catch(() => toast.error("复制失败"))
                  }
                >
                  <Icon name="Copy" size={14} color={theme.colors.foreground} />
                  <Text style={styles.btnSecondaryText}>复制配对链接</Text>
                </Pressable>
              ) : null}
            </View>

            {testBanner && (
              <View style={testBanner.ok ? styles.bannerOk : styles.bannerErr}>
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

          <View style={styles.card}>
            <Text style={styles.cardTitle}>2. iPhone Scriptable 小组件引导</Text>
            {activeMode === "cloud" ? (
              <Text style={styles.bodyText}>
                1. 在 iPhone 安装免费 App Scriptable。{"\n"}
                2. 点击下方「复制 UsageWidget.js (含当前配置)」并在 Scriptable 中新建同名脚本 UsageWidget 粘贴保存。{"\n"}
                3. 或先在 Scriptable 新建 SetupUsageWidget，再用 iPhone 相机扫码自动写入 Keychain。{"\n"}
                4. 长按桌面添加 Scriptable 中号/大号/小号组件，选择 UsageWidget 即可通过 HTTPS 刷新。
              </Text>
            ) : (
              <Text style={styles.bodyText}>
                1. 确保 iPhone 已安装 Scriptable，建议直接从下方「复制 UsageWidget.js」粘贴至 Scriptable（不经明文局域网下载脚本）。{"\n"}
                2. Tailscale / HTTPS 模式下也可用 iPhone 相机扫码下载；局域网模式扫码则通过 SetupUsageWidget 仅兑换并写入 Keychain 只读令牌。{"\n"}
                3. 在 Scriptable 中运行一次完成配对（将只读 Bearer 令牌写入 iOS Keychain）。{"\n"}
                4. 长按桌面添加 Scriptable 小组件，选择 UsageWidget（无需手动填参数，直接跟随右侧桌面配置）。
              </Text>
            )}
            <View style={styles.actionsRow}>
              <Pressable
                accessibilityRole="button"
                style={styles.btnPrimary}
                onPress={() => copyScriptMutation.mutate({ kind: "widget", embedConfig: true })}
              >
                <Icon name="Copy" size={14} color={theme.colors.accentForeground} />
                <Text style={styles.btnPrimaryText}>复制 UsageWidget.js (含当前配置)</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.btnSecondary}
                onPress={() => copyScriptMutation.mutate({ kind: "setup", embedConfig: false })}
              >
                <Icon name="FileCode" size={14} color={theme.colors.foreground} />
                <Text style={styles.btnSecondaryText}>复制 SetupUsageWidget.js</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.cardTitleRow}>
              <Text style={styles.cardTitle}>
                {activeMode === "cloud" ? "4. 云端快照推送状态" : "4. 网络与已配对 iPhone"}
              </Text>
              {activeMode !== "cloud" && (
                <Pressable
                  accessibilityRole="button"
                  style={styles.btnSecondary}
                  onPress={() => deviceMutation.mutate({ action: "create", name: "iPhone" })}
                >
                  <Text style={styles.btnSecondaryText}>手动签发令牌</Text>
                </Pressable>
              )}
            </View>

            {activeMode === "cloud" ? (
              <View style={{ gap: 6 }}>
                <Text style={styles.bodyText}>
                  推送通道：{data?.cloud.provider === "github-gist" ? "GitHub Secret Gist（未列出，凭链接可读）" : "自定义 HTTPS Webhook"}
                </Text>
                <Text style={styles.muted}>
                  定时推送：{data?.cloud.enabled ? `已开启（每 ${data?.cloud.pushIntervalSec} 秒）` : "未开启"}
                </Text>
                <Text style={styles.muted}>
                  最近推送：{data?.cloud.lastPushAt ? formatClock(data.cloud.lastPushAt) : "尚未推送"}
                  {data?.cloud.lastPushOk === true
                    ? " · 成功"
                    : data?.cloud.lastPushOk === false
                      ? ` · 失败 (${data.cloud.lastPushError})`
                      : ""}
                </Text>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                <Text style={styles.muted}>
                  Tailscale IP：{data?.direct.tailscale.ip || "未检测到"}
                  {data?.direct.tailscale.dnsName ? ` (${data.direct.tailscale.dnsName})` : ""}
                  {data?.direct.tailscale.iosPeers.length
                    ? ` · 尾网 iOS 设备 ${data.direct.tailscale.iosPeers.length} 台`
                    : ""}
                </Text>

                {manualToken ? (
                  <View style={styles.bannerOk}>
                    <Text style={{ color: theme.colors.statusSuccess, fontSize: 12, fontWeight: "600" }}>
                      新只读令牌（仅显示一次）：
                    </Text>
                    <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, marginTop: 4 }}>
                      {manualToken}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      style={[styles.btnSecondary, { marginTop: 8, alignSelf: "flex-start" }]}
                      onPress={() =>
                        void copyText(manualToken).then(() => toast.show("已复制令牌", { variant: "success" }))
                      }
                    >
                      <Text style={styles.btnSecondaryText}>复制令牌</Text>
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
                          {dev.name} {dev.revokedAt ? "（已撤销）" : ""}
                        </Text>
                        <Text style={styles.muted}>
                          配对于 {formatClock(dev.createdAt)} · 最近访问 {formatClock(dev.lastAccessAt)}
                        </Text>
                      </View>
                      {!dev.revokedAt ? (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnSecondary}
                          onPress={() => deviceMutation.mutate({ action: "revoke", id: dev.id })}
                        >
                          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>撤销</Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnSecondary}
                          onPress={() => deviceMutation.mutate({ action: "delete", id: dev.id })}
                        >
                          <Text style={styles.btnSecondaryText}>删除</Text>
                        </Pressable>
                      )}
                    </View>
                  ))
                ) : (
                  <Text style={styles.muted}>尚未配对任何 iPhone。扫码后设备会出现在这里。</Text>
                )}
              </View>
            )}
          </View>
        </View>

        {/* Right column: Desktop remote controls for iPhone widget & subscriptions */}
        <View style={styles.column}>
          <View style={styles.card}>
            <View style={styles.cardTitleRow}>
              <Text style={styles.cardTitle}>3. 桌面端远程控制与实时配额</Text>
              <Pressable
                accessibilityRole="button"
                style={styles.btnSecondary}
                onPress={() => refreshMutation.mutate()}
              >
                <Icon name="RefreshCw" size={13} color={theme.colors.foreground} />
                <Text style={styles.btnSecondaryText}>
                  {refreshMutation.isPending ? "刷新中..." : "刷新订阅"}
                </Text>
              </Pressable>
            </View>

            <View style={styles.metricRow}>
              <View style={styles.metricBox}>
                <Text style={styles.muted}>今日真实 Token</Text>
                <Text style={styles.metricValue}>
                  {compactNumber(data?.overview.usage.today?.totalTokens)}
                </Text>
                <Text style={styles.muted}>
                  {data?.overview.usage.today
                    ? `${data.overview.usage.today.requests} 次 · 命中 ${
                        data.overview.usage.today.cacheHitPercent != null
                          ? `${data.overview.usage.today.cacheHitPercent}%`
                          : "—"
                      }`
                    : "暂无今日会话"}
                </Text>
              </View>
              <View style={styles.metricBox}>
                <Text style={styles.muted}>近 7 日 Token</Text>
                <Text style={styles.metricValue}>
                  {compactNumber(data?.overview.usage.week?.totalTokens)}
                </Text>
                <Text style={styles.muted}>
                  配额读取于 {formatClock(data?.overview.sources.quotas.observedAt)}
                </Text>
              </View>
            </View>

            {/* Refresh frequency */}
            <View style={styles.controlBlock}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                数据刷新频率
              </Text>
              <View style={styles.actionsRow}>
                {REFRESH_OPTIONS.map((opt) => {
                  const active = refreshStrategy === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="button"
                      style={[styles.pill, active && styles.pillActive]}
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
              <Text style={styles.muted}>
                {refreshStrategy === "smart"
                  ? "智能更新：活跃期间每分钟抓取一次，长期无访问自动降频；手机来拉取时若已过期会自动先刷新一次。"
                  : `固定频率：按「${REFRESH_OPTIONS.find((o) => o.value === refreshStrategy)?.label}」在后台采集配额并同步云端快照。`}
              </Text>
            </View>

            {/* Small / Medium / Large global widget controls */}
            <View style={styles.controlBlock}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                小组件数字方向（小 / 中 / 大号同步）
              </Text>
              <View style={styles.actionsRow}>
                {(
                  [
                    { value: "remaining", label: "剩余：还有多少 %" },
                    { value: "used", label: "已用：用了多少 %" },
                  ] as const
                ).map((dir) => {
                  const active = widgetMode === dir.value;
                  return (
                    <Pressable
                      key={dir.value}
                      accessibilityRole="button"
                      style={[styles.pill, active && styles.pillActive]}
                      onPress={() => void changeWidgetDirection(dir.value)}
                    >
                      <Text
                        style={{
                          color: active ? theme.colors.accentForeground : theme.colors.foreground,
                          fontSize: 12,
                          fontWeight: active ? "600" : "500",
                        }}
                      >
                        {dir.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600", marginTop: 4 }}>
                小号组件显示哪一张（桌面点选即生效）
              </Text>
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
                    跟着第一个有数的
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
                        {card.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {pickedMissing && (
                <Text style={{ color: theme.colors.statusWarning, fontSize: 11 }}>
                  当前指定的「{widgetCard}」未在显示列表中，小号组件将自动回退到第一张有数的卡片。
                </Text>
              )}
              <Text style={styles.muted}>
                说明：中/大号组件显示下方勾选的前 6 张卡片，手机小组件 Parameter 留空即可完全由电脑端控制；也可按「codex|used」「page=2」做单组件临时覆盖。
              </Text>
            </View>

            {/* Supplemental external quota feed notice if failing */}
            {data?.extraQuota.extraFeedError ? (
              <View style={styles.bannerWarn}>
                <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
                  外部配额源提示：{data.extraQuota.extraFeedError}
                </Text>
              </View>
            ) : null}

            {/* Medium / Large Subscriptions selection, drag order & rename */}
            <View style={styles.cardTitleRow}>
              <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
                显示哪些订阅（中/大号卡片 · 拖拽排序 · 改名）
              </Text>
              <Pressable
                accessibilityRole="button"
                style={[styles.pill, followAll && styles.pillActive]}
                onPress={() => void toggleFollowAll()}
              >
                <Text
                  style={{
                    color: followAll ? theme.colors.accentForeground : theme.colors.foreground,
                    fontSize: 11,
                    fontWeight: "600",
                  }}
                >
                  {followAll ? "✓ 全部订阅（跟随 Paseo 自动增删）" : "仅显示已勾选订阅"}
                </Text>
              </Pressable>
            </View>

            <Text style={styles.muted}>
              勾选决定手机端是否显示，拖动左侧把手「⋮⋮」或点 ↑ ↓ 按钮调整卡片顺序（同时决定中/大号及网页端顺序）；在下方输入框可自定义手机上显示的卡片名。
            </Text>

            {saveNote && (
              <View style={saveNote.ok ? styles.bannerOk : styles.bannerErr}>
                <Text
                  style={{
                    color: saveNote.ok ? theme.colors.statusSuccess : theme.colors.statusDanger,
                    fontSize: 12,
                  }}
                >
                  {saveNote.text}
                </Text>
              </View>
            )}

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
                const savedCustom = customNames[card.id] || "";
                const draftValue =
                  card.id in nameDrafts ? nameDrafts[card.id] : savedCustom;
                const dirtyName = draftValue.trim() !== savedCustom.trim();
                const dragResponder = createDragResponder(card, idx);
                const isDragging = draggingId === card.id;
                const isDropTarget = dragHoverIndex === idx && draggingId !== null && !isDragging;
                const originTag = card.origin ? ORIGIN_BADGE[card.origin] : undefined;
                const fallbackName = defaultCardLabel(card);

                return (
                  <View
                    key={card.id}
                    onLayout={(e) => {
                      const h = e.nativeEvent.layout.height;
                      if (h > 40) rowHeightsRef.current[card.id] = h + 10;
                    }}
                    style={[
                      styles.subCard,
                      !shown && { opacity: 0.52 },
                      isDragging && styles.subCardDragging,
                      isDropTarget && styles.subCardDropTarget,
                    ]}
                  >
                    <View style={styles.subHeader}>
                      <View style={styles.subLeftControls}>
                        <View
                          {...dragResponder.panHandlers}
                          style={styles.gripHandle}
                        >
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

                        <ProviderIcon provider={card.provider} size={16} color={theme.colors.foreground} />
                        <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
                          {card.label}
                        </Text>
                        {savedCustom ? (
                          <Text style={styles.muted}>({fallbackName})</Text>
                        ) : null}
                        {card.plan ? (
                          <View style={styles.badgeTag}>
                            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                              {card.plan}
                            </Text>
                          </View>
                        ) : null}
                        {originTag ? (
                          <View style={styles.badgeTag}>
                            <Text style={{ color: theme.colors.accent, fontSize: 10 }}>
                              {originTag}
                            </Text>
                          </View>
                        ) : null}
                      </View>

                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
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
                        <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "700", marginLeft: 4 }}>
                          {pct == null ? "—" : `${widgetMode === "used" ? "用" : "剩"} ${Math.round(pct)}%`}
                        </Text>
                      </View>
                    </View>

                    {renderProgressFill(primary)}

                    <View style={styles.cardTitleRow}>
                      <Text style={styles.muted}>
                        {primary ? `${primary.label} · ${formatReset(primary)}` : "无可用配额窗口"}
                        {card.stale ? " · 上次缓存" : ""}
                      </Text>
                      <Text style={styles.muted}>
                        {secondary
                          ? `${secondary.label} ${
                              widgetMode === "used"
                                ? Math.round(secondary.usedPercent ?? 0)
                                : Math.round(secondary.remainingPercent ?? 0)
                            }%`
                          : ""}
                        {card.usage?.today ? ` · 今日 ${compactNumber(card.usage.today.totalTokens)}` : ""}
                        {` · 参数 ${card.id}`}
                      </Text>
                    </View>

                    {card.error ? (
                      <Text style={{ color: theme.colors.statusWarning, fontSize: 11 }}>
                        读取异常：{card.error}
                        {card.provider === "codex" && /fetch failed/i.test(card.error)
                          ? "（若电脑开启了代理，请在 Paseo 启动环境设置 NODE_USE_ENV_PROXY=1，或通过插件设置配置补充配额源）"
                          : ""}
                      </Text>
                    ) : null}

                    <View style={styles.renameRow}>
                      <TextInput
                        style={styles.renameInput}
                        value={draftValue}
                        maxLength={32}
                        placeholder="自定义手机端名称（留空恢复默认）"
                        placeholderTextColor={theme.colors.foregroundMuted}
                        returnKeyType="done"
                        onChangeText={(text) =>
                          setNameDrafts((prev) => ({ ...prev, [card.id]: text }))
                        }
                        onSubmitEditing={() => void saveCustomCardName(card, draftValue)}
                        onBlur={() => void saveCustomCardName(card, draftValue)}
                      />
                      {dirtyName ? (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => void saveCustomCardName(card, draftValue)}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "600" }}>
                            保存名称
                          </Text>
                        </Pressable>
                      ) : savedCustom ? (
                        <Pressable
                          accessibilityRole="button"
                          style={styles.btnMini}
                          onPress={() => {
                            setNameDrafts((prev) => ({ ...prev, [card.id]: "" }));
                            void saveCustomCardName(card, "");
                          }}
                        >
                          <Text style={styles.muted}>还原</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                );
              })
            ) : (
              <Text style={styles.muted}>
                暂未检测到 Paseo 订阅配额，可点右上角「刷新订阅」、安装支持多厂商配额的 Paseo UsageSource 插件，或在「插件设置 → 外部配额 JSON 源」接入只读配额接口。
              </Text>
            )}
          </View>
        </View>
      </View>
    </ScrollView>
  );
}
