import {
  type PluginScreenProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Icon,
  ProviderIcon,
  ScrollView,
  copyText,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  deviceActionRpc,
  getScriptRpc,
  getStatusRpc,
  refreshDataRpc,
  rotatePairingRpc,
  testConnectionRpc,
} from "../shared/rpc";
import { widgetSettings } from "../shared/settings";
import type { ConnectionMode, QuotaWindow, SubscriptionCard } from "../shared/types";

interface WidgetScreenProps extends PluginScreenProps {
  onOpenSettings?: () => void;
}

const MODE_OPTIONS: ReadonlyArray<{ value: ConnectionMode; label: string; hint: string }> = [
  { value: "tailscale", label: "Tailscale 直连", hint: "推荐 · 尾网加密" },
  { value: "lan", label: "局域网直连", hint: "同 Wi-Fi 内网" },
  { value: "custom", label: "自定义 HTTPS", hint: "反代 / 域名" },
  { value: "cloud", label: "云端快照", hint: "无需 Tailscale" },
];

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

  const statusQuery = useQuery({
    queryKey: ["widget-status", host.id],
    queryFn: () => fetchStatus({}),
    refetchInterval: 30_000,
  });

  const refreshMutation = useMutation({
    mutationFn: () => callRefresh({ forceQuotas: true }),
    onSuccess: (next) => {
      queryClient.setQueryData(["widget-status", host.id], next);
      toast.show("已刷新配额与本地 Token 用量", { variant: "success" });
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
        fontWeight: "600" as const,
      },
      subtitle: {
        color: theme.colors.foregroundMuted,
        fontSize: 13,
        marginTop: 2,
      },
      actionsRow: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        gap: 8,
      },
      btnPrimary: {
        backgroundColor: theme.colors.accent,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 8,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
      },
      btnPrimaryText: {
        color: theme.colors.accentForeground,
        fontSize: 13,
        fontWeight: "600" as const,
      },
      btnSecondary: {
        backgroundColor: theme.colors.surface2,
        borderWidth: 1,
        borderColor: theme.colors.border,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
      },
      btnSecondaryText: {
        color: theme.colors.foreground,
        fontSize: 13,
        fontWeight: "500" as const,
      },
      grid: {
        flexDirection: (layout.compact ? "column" : "row") as "column" | "row",
        gap: 16,
        alignItems: "stretch" as const,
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
        flexDirection: "row" as const,
        justifyContent: "space-between",
        alignItems: "center" as const,
        gap: 8,
      },
      cardTitle: {
        color: theme.colors.foreground,
        fontSize: 15,
        fontWeight: "600" as const,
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
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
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
      qrBox: {
        backgroundColor: "#ffffff",
        padding: 12,
        borderRadius: 12,
        alignSelf: "center" as const,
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
        flexDirection: "row" as const,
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
        fontWeight: "600" as const,
      },
      subCard: {
        backgroundColor: theme.colors.surface2,
        borderRadius: 8,
        padding: 12,
        gap: 6,
      },
      barTrack: {
        height: 5,
        backgroundColor: theme.colors.border,
        borderRadius: 3,
        overflow: "hidden" as const,
      },
      deviceRow: {
        flexDirection: "row" as const,
        justifyContent: "space-between",
        alignItems: "center" as const,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        gap: 8,
      },
    }),
    [theme, layout.compact],
  );

  const data = statusQuery.data;
  const activeMode: ConnectionMode =
    settings.status === "ready" ? settings.values.connectionMode : "tailscale";
  const widgetMode =
    settings.status === "ready" ? settings.values.widgetMode : data?.overview.display.widgetMode || "remaining";
  const hiddenIds = new Set(
    settings.status === "ready" ? settings.values.subscriptionHidden : data?.overview.display.subscriptionHidden || [],
  );

  async function switchMode(nextMode: ConnectionMode) {
    if (settings.status !== "ready") return;
    setTestBanner(null);
    const ok = await settings.save(
      {
        ...settings.values,
        connectionMode: nextMode,
        cloudEnabled: nextMode === "cloud" ? true : settings.values.cloudEnabled,
      },
      settings.revision,
    );
    if (ok) {
      await queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    } else if (settings.saveError) {
      toast.error(settings.saveError);
    }
  }

  async function toggleWidgetDirection() {
    if (settings.status !== "ready") return;
    const next = settings.values.widgetMode === "used" ? "remaining" : "used";
    const ok = await settings.save({ ...settings.values, widgetMode: next }, settings.revision);
    if (ok) void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
  }

  async function toggleCardVisibility(card: SubscriptionCard) {
    if (settings.status !== "ready") return;
    const current = new Set(settings.values.subscriptionHidden);
    if (current.has(card.id)) current.delete(card.id);
    else current.add(card.id);
    const allCount = data?.allSubscriptions.length || 0;
    if (allCount > 0 && current.size >= allCount) {
      toast.error("至少保留一张订阅卡片显示");
      return;
    }
    const ok = await settings.save(
      { ...settings.values, subscriptionHidden: [...current] },
      settings.revision,
    );
    if (ok) void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
  }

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
            宿主 {host.label} · 扫码配对 Scriptable，实时查看 Paseo 配额与本地 Token 用量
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
              {refreshMutation.isPending ? "刷新中..." : "刷新数据"}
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

            {data?.qrSvg ? (
              <View style={styles.qrBox}>
                <Icon icon={{ svg: data.qrSvg }} size={184} />
              </View>
            ) : (
              <View style={styles.bannerWarn}>
                <Text style={{ color: theme.colors.statusWarning, fontSize: 13 }}>
                  {data?.qrTargetLabel || "尚未生成配对二维码"}
                </Text>
                {activeMode === "cloud" && onOpenSettings && (
                  <Pressable
                    accessibilityRole="button"
                    style={[styles.btnPrimary, { marginTop: 8, alignSelf: "flex-start" }]}
                    onPress={onOpenSettings}
                  >
                    <Text style={styles.btnPrimaryText}>前往设置 GitHub Gist / Webhook</Text>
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
                1. 确保 iPhone 已安装 Scriptable（Tailscale 模式需登录同一 Tailnet）。{"\n"}
                2. 用 iPhone 相机扫描上方二维码，在 Safari 点「下载 UsageWidget.js」。{"\n"}
                3. 在「文件」App 打开后选择 共享 → 用 Scriptable 打开（或复制下方脚本直接粘贴）。{"\n"}
                4. 长按桌面添加 Scriptable 小组件，选择 UsageWidget（小号可填参数如 codex|used）。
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
        </View>

        {/* Right column: Quota & Token preview + Devices / Cloud status */}
        <View style={styles.column}>
          <View style={styles.card}>
            <View style={styles.cardTitleRow}>
              <Text style={styles.cardTitle}>3. 配额与本地 Token 预览</Text>
              <Pressable
                accessibilityRole="button"
                style={styles.btnSecondary}
                onPress={() => void toggleWidgetDirection()}
              >
                <Text style={styles.btnSecondaryText}>
                  当前显示：{widgetMode === "used" ? "已用 %" : "剩余 %"}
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
                  更新于 {formatClock(data?.overview.sources.quotas.observedAt)}
                </Text>
              </View>
            </View>

            {data?.allSubscriptions.length ? (
              data.allSubscriptions.map((card) => {
                const primary = card.windows[0];
                const secondary = card.windows[1];
                const hidden = hiddenIds.has(card.id);
                const pct = primary
                  ? widgetMode === "used"
                    ? primary.usedPercent
                    : primary.remainingPercent
                  : null;
                return (
                  <View key={card.id} style={[styles.subCard, hidden && { opacity: 0.5 }]}>
                    <View style={styles.cardTitleRow}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <ProviderIcon provider={card.provider} size={16} color={theme.colors.foreground} />
                        <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
                          {card.label}
                        </Text>
                        {card.plan ? <Text style={styles.muted}>{card.plan}</Text> : null}
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                        <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "700" }}>
                          {pct == null ? "—" : `${widgetMode === "used" ? "用" : "剩"} ${Math.round(pct)}%`}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void toggleCardVisibility(card)}
                        >
                          <Text style={{ color: theme.colors.accent, fontSize: 12 }}>
                            {hidden ? "已隐藏" : "显示中"}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                    {renderProgressFill(primary)}
                    <View style={styles.cardTitleRow}>
                      <Text style={styles.muted}>
                        {primary ? `${primary.label} · ${formatReset(primary)}` : card.error || "无窗口数据"}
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
                      </Text>
                    </View>
                  </View>
                );
              })
            ) : (
              <Text style={styles.muted}>暂未检测到 Paseo 订阅配额。</Text>
            )}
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
                  推送通道：{data?.cloud.provider === "github-gist" ? "GitHub Private Gist" : "自定义 HTTPS Webhook"}
                </Text>
                <Text style={styles.muted}>
                  定时推送：{data?.cloud.enabled ? `已开启（每 ${data.cloud.pushIntervalSec} 秒）` : "未开启"}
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
      </View>
    </ScrollView>
  );
}
