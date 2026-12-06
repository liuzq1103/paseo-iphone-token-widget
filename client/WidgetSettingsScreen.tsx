import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { getStatusRpc, setSecretsRpc, testConnectionRpc } from "../shared/rpc";
import { widgetSettings } from "../shared/settings";
import type { CloudProvider, ConnectionMode, RefreshStrategy, WidgetMode } from "../shared/types";

export function WidgetSettingsScreen({ theme, host }: PluginSurfaceProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const settings = useSettings(widgetSettings);
  const fetchStatus = useRpc(getStatusRpc);
  const saveSecrets = useRpc(setSecretsRpc);
  const runTest = useRpc(testConnectionRpc);

  const statusQuery = useQuery({
    queryKey: ["widget-status", host.id],
    queryFn: () => fetchStatus({}),
  });

  const [portDraft, setPortDraft] = useState<string>("");
  const [lanDraft, setLanDraft] = useState<string>("");
  const [customUrlDraft, setCustomUrlDraft] = useState<string>("");
  const [gistIdDraft, setGistIdDraft] = useState<string>("");
  const [gistFileDraft, setGistFileDraft] = useState<string>("");
  const [webhookPushDraft, setWebhookPushDraft] = useState<string>("");
  const [webhookPullDraft, setWebhookPullDraft] = useState<string>("");
  const [intervalDraft, setIntervalDraft] = useState<string>("");
  const [extraUrlDraft, setExtraUrlDraft] = useState<string>("");

  const [githubTokenDraft, setGithubTokenDraft] = useState<string>("");
  const [pushTokenDraft, setPushTokenDraft] = useState<string>("");
  const [pullTokenDraft, setPullTokenDraft] = useState<string>("");
  const [extraTokenDraft, setExtraTokenDraft] = useState<string>("");
  const [zhipuKeyDraft, setZhipuKeyDraft] = useState<string>("");
  const hydratedRef = useRef(false);

  const secretMutation = useMutation({
    mutationFn: saveSecrets,
    onSuccess: () => {
      toast.show("凭据已安全保存（本机 0600 文件）", { variant: "success" });
      setGithubTokenDraft("");
      setPushTokenDraft("");
      setPullTokenDraft("");
      setExtraTokenDraft("");
      setZhipuKeyDraft("");
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const testMutation = useMutation({
    mutationFn: (target: "direct" | "cloud-push" | "cloud-pull" | "extra-quota" | "zhipu-quota") =>
      runTest({ target }),
    onSuccess: (res) => {
      if (res.ok) toast.show(`${res.detail} (${res.latencyMs}ms)`, { variant: "success" });
      else toast.error(res.error || res.detail);
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  useEffect(() => {
    if (settings.status === "ready" && !hydratedRef.current) {
      hydratedRef.current = true;
      const v = settings.values;
      setPortDraft(String(v.directPort));
      setLanDraft(v.lanAddress);
      setCustomUrlDraft(v.customExternalUrl);
      setGistIdDraft(v.gistId);
      setGistFileDraft(v.gistFileName);
      setWebhookPushDraft(v.webhookPushUrl);
      setWebhookPullDraft(v.webhookPullUrl);
      setIntervalDraft(String(v.cloudPushIntervalSec));
      setExtraUrlDraft(v.extraQuotaUrl);
    }
  }, [settings]);

  if (settings.status === "loading") {
    return <Loading />;
  }
  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 20 }}>
        <Text style={{ color: theme.colors.statusDanger }}>
          设置加载失败：{settings.error}
        </Text>
      </View>
    );
  }

  const values = settings.values;

  async function patchAndSave(patch: Partial<typeof values>) {
    if (settings.status !== "ready") return;
    const ok = await settings.save({ ...settings.values, ...patch }, settings.revision);
    if (ok) {
      toast.show("已保存设置", { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    } else if (settings.saveError) {
      toast.error(settings.saveError);
    }
  }

  const lanOptions = [
    { label: "自动选择第一个局域网网卡", value: "" },
    ...(statusQuery.data?.direct.lanCandidates || []).flatMap((iface) =>
      iface.addresses.map((addr) => ({
        label: `${iface.name} (${addr})`,
        value: addr,
      })),
    ),
  ];

  const cloud = statusQuery.data?.cloud;
  const extra = statusQuery.data?.extraQuota;
  const cardOptions = [
    { label: "自动（优先今日有流量的卡片）", value: "" },
    ...(statusQuery.data?.allSubscriptions || []).map((c) => ({
      label: `${c.label} (${c.id})`,
      value: c.id,
    })),
  ];

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="连接与直连服务（主模式）">
        <SettingsCard>
          <SettingsSelect<ConnectionMode>
            label="连接模式"
            hint="Tailscale 与局域网适合同网络直连；无 Tailscale 请选择云端快照。"
            value={values.connectionMode}
            options={[
              { label: "Tailscale 直连 (推荐)", value: "tailscale" },
              { label: "局域网直连 (LAN)", value: "lan" },
              { label: "自定义 HTTPS 域名 / 反代", value: "custom" },
              { label: "云端快照推送 (无 Tailscale)", value: "cloud" },
            ]}
            onValueChange={(connectionMode) =>
              void patchAndSave({
                connectionMode,
                cloudEnabled: connectionMode === "cloud" ? true : values.cloudEnabled,
              })
            }
          />
          <SettingsInput
            label="直连 HTTP 端口"
            hint="默认 8792（避免与其它本地工具冲突），范围 1024-65535"
            initialValue={portDraft || String(values.directPort)}
            onChangeText={setPortDraft}
            placeholder="8792"
          />
          <SettingsAction
            label="保存直连端口"
            actionLabel="保存端口"
            onPress={() => {
              const parsed = Number(portDraft.trim());
              if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
                toast.error("请输入 1024 到 65535 之间的整数端口");
                return;
              }
              void patchAndSave({ directPort: parsed });
            }}
          />
          <SettingsSelect
            label="局域网监听网卡"
            hint="仅在「局域网直连」模式下绑定"
            value={lanDraft || values.lanAddress}
            options={lanOptions}
            onValueChange={(lanAddress) => {
              setLanDraft(lanAddress);
              void patchAndSave({ lanAddress });
            }}
          />
          <SettingsInput
            label="自定义外部地址"
            hint="例如 https://usage.example.com（公网禁止明文 HTTP）"
            initialValue={customUrlDraft || values.customExternalUrl}
            onChangeText={setCustomUrlDraft}
            placeholder="https://usage.example.com"
          />
          <SettingsAction
            label="保存自定义外部地址"
            actionLabel="保存地址"
            onPress={() => void patchAndSave({ customExternalUrl: customUrlDraft.trim() })}
          />
          <SettingsSelect<RefreshStrategy>
            label="后台刷新策略"
            hint="智能更新：活跃时每分钟刷新，空闲后逐步降频"
            value={values.refreshStrategy}
            options={[
              { label: "智能更新（推荐）", value: "smart" },
              { label: "每 1 分钟", value: "1m" },
              { label: "每 2 分钟", value: "2m" },
              { label: "每 5 分钟", value: "5m" },
            ]}
            onValueChange={(refreshStrategy) => void patchAndSave({ refreshStrategy })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="补充配额源（中转转发 / 智谱直连，可选）">
        <SettingsCard>
          <SettingsInput
            label="外部配额 JSON 源 URL"
            hint="用于补充未在 Paseo 登录的转发订阅或备用读取端（如本地路由网关的配额 JSON 接口或 HTTPS 端点；公网禁止明文 HTTP）"
            initialValue={extraUrlDraft || values.extraQuotaUrl}
            onChangeText={setExtraUrlDraft}
            placeholder="http://127.0.0.1:3425/v1/..."
          />
          <SettingsAction
            label="保存外部配额源 URL"
            hint={
              extra?.extraFeedConfigured
                ? extra.extraFeedError
                  ? `最近读取异常：${extra.extraFeedError}`
                  : `当前已接入 ${extra.extraFeedCount} 张外部卡片`
                : "未配置外部配额源（留空即禁用）"
            }
            actionLabel="保存 URL"
            onPress={() => void patchAndSave({ extraQuotaUrl: extraUrlDraft.trim() })}
          />
          <SettingsInput
            label="外部配额源 Bearer Token（可选）"
            hint={extra?.hasExtraFeedToken ? "当前已保存（留空并点清除可移除）" : "本机或无鉴权接口无需填写"}
            initialValue=""
            secureTextEntry
            onChangeText={setExtraTokenDraft}
            placeholder="可选鉴权令牌"
          />
          <SettingsAction
            label="保存 / 清除外部源 Token"
            actionLabel={extraTokenDraft.trim() ? "保存 Token" : "清除 Token"}
            onPress={() =>
              secretMutation.mutate({
                extraQuotaToken: extraTokenDraft.trim() || null,
              })
            }
          />
          <SettingsAction
            label="测试并立即同步外部配额源"
            actionLabel="测试外部源"
            onPress={() => testMutation.mutate("extra-quota")}
          />

          <SettingsSelect<"disabled" | "bigmodel-cn" | "z-ai">
            label="智谱 GLM / Z.ai 直连配额（可选）"
            hint="若通过 Claude 转发使用智谱 GLM Coding Plan 且 Paseo 内未配置 Z.ai 凭据，可直接填智谱 Key 获取官方剩余额度"
            value={values.zhipuRegion}
            options={[
              { label: "关闭", value: "disabled" },
              { label: "智谱开放平台（open.bigmodel.cn）", value: "bigmodel-cn" },
              { label: "Z.ai 国际版（api.z.ai）", value: "z-ai" },
            ]}
            onValueChange={(zhipuRegion) => void patchAndSave({ zhipuRegion })}
          />
          <SettingsInput
            label="智谱 / Z.ai API Key"
            hint={extra?.hasZhipuKey ? "当前已保存" : "未设置"}
            initialValue=""
            secureTextEntry
            onChangeText={setZhipuKeyDraft}
            placeholder="智谱 API Key"
          />
          <SettingsAction
            label="保存 / 清除智谱 API Key"
            actionLabel={zhipuKeyDraft.trim() ? "保存 Key" : "清除 Key"}
            onPress={() =>
              secretMutation.mutate({
                zhipuApiKey: zhipuKeyDraft.trim() || null,
              })
            }
          />
          <SettingsAction
            label="测试智谱直连配额"
            actionLabel="测试智谱"
            onPress={() => testMutation.mutate("zhipu-quota")}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="无 Tailscale 兜底：云端快照推送">
        <SettingsCard>
          <SettingsSwitch
            label="启用云端定时推送"
            hint="定时推送严格脱敏后的额度与汇总 JSON（不含邮箱、路径或密钥）"
            value={values.cloudEnabled}
            onValueChange={(cloudEnabled) => void patchAndSave({ cloudEnabled })}
          />
          <SettingsSelect<CloudProvider>
            label="云端存储方式"
            value={values.cloudProvider}
            options={[
              { label: "GitHub Secret Gist（未列出链接 · 免部署）", value: "github-gist" },
              { label: "自定义 HTTPS Webhook / Worker（严格鉴权推荐）", value: "webhook" },
            ]}
            hint={
              values.cloudProvider === "github-gist"
                ? "GitHub Secret Gist 为未列出（unlisted）而非严格私有，任何知道链接的人都可读取脱敏快照 JSON；如需严格鉴权请改用 HTTPS Webhook + Pull Token。"
                : "通过 Bearer Token 鉴权的独立 HTTPS 端点保护快照读取。"
            }
            onValueChange={(cloudProvider) => void patchAndSave({ cloudProvider })}
          />
          <SettingsInput
            label="推送间隔（秒）"
            hint="最小 60 秒，默认 180 秒；快照未变化会自动跳过推送"
            initialValue={intervalDraft || String(values.cloudPushIntervalSec)}
            onChangeText={setIntervalDraft}
            placeholder="180"
          />
          {values.cloudProvider === "github-gist" ? (
            <>
              <SettingsInput
                label="GitHub Secret Gist ID（未列出链接）"
                hint="留空将在首次推送时自动创建一个未列出（unlisted）的 Secret Gist；知道链接即可读取脱敏 JSON"
                initialValue={gistIdDraft || cloud?.gistId || values.gistId}
                onChangeText={setGistIdDraft}
                placeholder="留空自动创建"
              />
              <SettingsInput
                label="Gist 文件名"
                initialValue={gistFileDraft || values.gistFileName}
                onChangeText={setGistFileDraft}
                placeholder="paseo-usage-snapshot.json"
              />
              <SettingsAction
                label="保存 Gist 配置"
                actionLabel="保存"
                onPress={() => {
                  const sec = Number(intervalDraft.trim()) || 180;
                  void patchAndSave({
                    gistId: gistIdDraft.trim(),
                    gistFileName: gistFileDraft.trim() || "paseo-usage-snapshot.json",
                    cloudPushIntervalSec: Math.max(60, Math.min(3600, Math.round(sec))),
                  });
                }}
              />
              <SettingsInput
                label="GitHub Token (需要 gist 权限)"
                hint={cloud?.hasPushToken ? "当前状态：已保存（输入新值可覆盖）" : "当前状态：未设置"}
                initialValue=""
                secureTextEntry
                onChangeText={setGithubTokenDraft}
                placeholder="ghp_... 或 github_pat_..."
              />
              <SettingsAction
                label="保存 GitHub Token"
                actionLabel="保存 Token"
                onPress={() => {
                  if (!githubTokenDraft.trim()) {
                    toast.error("请输入 GitHub Token");
                    return;
                  }
                  secretMutation.mutate({ githubToken: githubTokenDraft.trim() });
                }}
              />
            </>
          ) : (
            <>
              <SettingsInput
                label="Webhook Push URL (HTTPS)"
                initialValue={webhookPushDraft || values.webhookPushUrl}
                onChangeText={setWebhookPushDraft}
                placeholder="https://worker.example.com/push"
              />
              <SettingsInput
                label="Webhook Pull URL (HTTPS)"
                hint="供 iPhone Scriptable GET 拉取；留空则复用 Push URL"
                initialValue={webhookPullDraft || values.webhookPullUrl}
                onChangeText={setWebhookPullDraft}
                placeholder="https://worker.example.com/snapshot"
              />
              <SettingsSelect<"POST" | "PUT">
                label="Push HTTP 方法"
                value={values.webhookMethod}
                options={[
                  { label: "POST", value: "POST" },
                  { label: "PUT", value: "PUT" },
                ]}
                onValueChange={(webhookMethod) => void patchAndSave({ webhookMethod })}
              />
              <SettingsAction
                label="保存 Webhook 配置"
                actionLabel="保存"
                onPress={() => {
                  const sec = Number(intervalDraft.trim()) || 180;
                  void patchAndSave({
                    webhookPushUrl: webhookPushDraft.trim(),
                    webhookPullUrl: webhookPullDraft.trim(),
                    cloudPushIntervalSec: Math.max(60, Math.min(3600, Math.round(sec))),
                  });
                }}
              />
              <SettingsInput
                label="Push Bearer Token（可选）"
                hint={cloud?.hasPushToken ? "当前已保存" : "未设置"}
                initialValue=""
                secureTextEntry
                onChangeText={setPushTokenDraft}
                placeholder="可选鉴权令牌"
              />
              <SettingsInput
                label="Pull Bearer Token（可选）"
                hint={cloud?.hasPullToken ? "当前已保存" : "未设置"}
                initialValue=""
                secureTextEntry
                onChangeText={setPullTokenDraft}
                placeholder="留空则复用 Push Token"
              />
              <SettingsAction
                label="保存 Webhook Token"
                actionLabel="保存 Token"
                onPress={() =>
                  secretMutation.mutate({
                    webhookPushToken: pushTokenDraft.trim() || undefined,
                    webhookPullToken: pullTokenDraft.trim() || undefined,
                  })
                }
              />
            </>
          )}
          <SettingsAction
            label="推送云端快照"
            hint="立即将脱敏后的配额与 Token 汇总推送到云端"
            actionLabel="立即推送"
            onPress={() => testMutation.mutate("cloud-push")}
          />
          <SettingsAction
            label="测试云端拉取"
            hint="模拟 iPhone Scriptable 从云端读取并校验结构"
            actionLabel="测试拉取"
            onPress={() => testMutation.mutate("cloud-pull")}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="iPhone 小组件默认显示">
        <SettingsCard>
          <SettingsSelect<WidgetMode>
            label="默认百分比口径"
            hint="Scriptable 参数未填时使用此默认选择"
            value={values.widgetMode}
            options={[
              { label: "剩余百分比（剩余 %）", value: "remaining" },
              { label: "已用百分比（已用 %）", value: "used" },
            ]}
            onValueChange={(widgetMode) => void patchAndSave({ widgetMode })}
          />
          <SettingsSelect
            label="小号组件默认卡片"
            value={values.widgetCard}
            options={cardOptions}
            onValueChange={(widgetCard) => void patchAndSave({ widgetCard })}
          />
          <SettingsAction
            label="恢复默认设置"
            actionLabel="重置"
            onPress={() => void settings.reset()}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
