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
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { getStatusRpc, setSecretsRpc, testConnectionRpc } from "../shared/rpc";
import { widgetSettings, type WidgetSettings } from "../shared/settings";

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

  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [extraUrlDraft, setExtraUrlDraft] = useState<string | null>(null);
  const [githubTokenDraft, setGithubTokenDraft] = useState<string>("");
  const [pushTokenDraft, setPushTokenDraft] = useState<string>("");
  const [pullTokenDraft, setPullTokenDraft] = useState<string>("");
  const [extraTokenDraft, setExtraTokenDraft] = useState<string>("");
  const [formEpoch, setFormEpoch] = useState<number>(0);
  const [secretEpoch, setSecretEpoch] = useState<number>(0);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const revWaitersRef = useRef<Array<() => void>>([]);
  const settingsRevision = settings.status === "ready" ? settings.revision : "";

  useEffect(() => {
    const waiters = revWaitersRef.current.splice(0);
    for (const resolve of waiters) resolve();
  }, [settingsRevision]);

  const secretMutation = useMutation({
    mutationFn: saveSecrets,
    onSuccess: (_res, vars) => {
      const onlyClearing =
        vars.githubToken === null ||
        (vars.webhookPushToken === null && vars.webhookPullToken === null) ||
        (vars.extraQuotaToken === null &&
          vars.githubToken === undefined &&
          vars.webhookPushToken === undefined);
      toast.show(
        onlyClearing ? "凭据已从本机安全文件中移除" : "凭据已安全保存（本机 0600 文件）",
        { variant: "success" },
      );
      setGithubTokenDraft("");
      setPushTokenDraft("");
      setPullTokenDraft("");
      setExtraTokenDraft("");
      setSecretEpoch((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const testMutation = useMutation({
    mutationFn: (target: "extra-quota") => runTest({ target }),
    onSuccess: (res) => {
      if (res.ok) toast.show(`${res.detail} (${res.latencyMs}ms)`, { variant: "success" });
      else toast.error(res.error || res.detail);
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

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
  const cloud = statusQuery.data?.cloud;
  const extra = statusQuery.data?.extraQuota;

  const effectivePort = (portDraft ?? String(values.directPort)).trim();
  const effectiveExtraUrl = (extraUrlDraft ?? values.extraQuotaUrl).trim();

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

  async function saveWithRetry(
    updater: (prev: WidgetSettings) => WidgetSettings,
  ): Promise<boolean> {
    let snap = settingsRef.current;
    if (snap.status !== "ready") return false;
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
    return ok;
  }

  async function patchAndSave(patch: Partial<WidgetSettings>, successMessage = "已保存设置"): Promise<boolean> {
    const ok = await saveWithRetry((prev) => ({ ...prev, ...patch }));
    if (ok) {
      toast.show(successMessage, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
      return true;
    }
    toast.error(settingsRef.current.saveError || "保存设置失败，请重试");
    return false;
  }

  async function handleSaveAndTestExtraFeed() {
    if (settings.status !== "ready") return;
    if (effectiveExtraUrl !== values.extraQuotaUrl) {
      const ok = await saveWithRetry((prev) => ({ ...prev, extraQuotaUrl: effectiveExtraUrl }));
      if (!ok) {
        toast.error(settingsRef.current.saveError || "保存外部配额源 URL 失败，请重试");
        return;
      }
      setExtraUrlDraft(null);
    }

    const tokenText = extraTokenDraft.trim();
    if (tokenText) {
      await secretMutation.mutateAsync({ extraQuotaToken: tokenText });
    }

    if (!effectiveExtraUrl) {
      toast.show("已禁用外部配额源", { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
      return;
    }

    testMutation.mutate("extra-quota");
  }

  async function handleResetAll() {
    if (settings.status !== "ready") return;
    const ok = await settings.reset();
    if (ok) {
      setPortDraft(null);
      setExtraUrlDraft(null);
      setFormEpoch((n) => n + 1);
      toast.show("已恢复默认设置", { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    } else {
      toast.error(settingsRef.current.saveError || "重置设置失败，请重试");
    }
  }

  const extraActionHint = extra?.extraFeedConfigured
    ? extra.extraFeedError
      ? `最近读取异常：${extra.extraFeedError}`
      : `当前已接入 ${extra.extraFeedCount} 张外部卡片`
    : "未配置外部配额源（留空并保存即禁用）";

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="直连服务端口与重置">
        <SettingsCard>
          <SettingsInput
            key={`port-${formEpoch}`}
            label="直连 HTTP 端口"
            hint="默认 8792（1024-65535）；连接模式、显示卡片与配对均在插件主页配置。"
            initialValue={portDraft ?? String(values.directPort)}
            onChangeText={setPortDraft}
            placeholder="8792"
          />
          <SettingsAction
            label="保存直连端口"
            actionLabel="保存端口"
            onPress={() => {
              const parsed = Number(effectivePort);
              if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
                toast.error("请输入 1024 到 65535 之间的整数端口");
                return;
              }
              void patchAndSave({ directPort: parsed }).then((ok) => {
                if (ok) setPortDraft(null);
              });
            }}
          />
          <SettingsAction
            label="恢复默认设置"
            hint="重置连接模式、端口、显示订阅与自定义名称（不删除已配对设备与密文凭据）"
            actionLabel="重置"
            onPress={() => void handleResetAll()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="云端快照凭据（仅保存在本机 0600 文件）">
        <SettingsCard>
          {values.cloudProvider === "github-gist" ? (
            <>
              <SettingsInput
                key={`gh-token-${secretEpoch}`}
                label="GitHub Token（仅需 gist 权限）"
                hint={
                  cloud?.hasPushToken
                    ? "当前已保存；Gist ID 与推送开关请在插件主页「云端」下配置。"
                    : "GitHub Secret Gist 为未列出（unlisted）链接，知道链接即可读取脱敏 JSON。"
                }
                initialValue=""
                secureTextEntry
                onChangeText={setGithubTokenDraft}
                placeholder="ghp_... 或 github_pat_..."
              />
              <SettingsAction
                label={cloud?.hasPushToken && !githubTokenDraft.trim() ? "清除 GitHub Token" : "保存 GitHub Token"}
                actionLabel={
                  githubTokenDraft.trim()
                    ? "保存 Token"
                    : cloud?.hasPushToken
                      ? "清除 Token"
                      : "保存 Token"
                }
                onPress={() => {
                  const trimmed = githubTokenDraft.trim();
                  if (!trimmed) {
                    if (cloud?.hasPushToken) {
                      secretMutation.mutate({ githubToken: null });
                    } else {
                      toast.error("请输入 GitHub Token");
                    }
                    return;
                  }
                  secretMutation.mutate({ githubToken: trimmed });
                }}
              />
            </>
          ) : (
            <>
              <SettingsInput
                key={`wh-push-${secretEpoch}`}
                label="Webhook Push Bearer Token（可选）"
                hint={cloud?.hasPushToken ? "当前已保存" : "未设置"}
                initialValue=""
                secureTextEntry
                onChangeText={setPushTokenDraft}
                placeholder="可选鉴权令牌"
              />
              <SettingsInput
                key={`wh-pull-${secretEpoch}`}
                label="Webhook Pull Bearer Token（可选）"
                hint={cloud?.hasPullToken ? "当前已保存" : "留空则复用 Push Token"}
                initialValue=""
                secureTextEntry
                onChangeText={setPullTokenDraft}
                placeholder="留空则复用 Push Token"
              />
              <SettingsAction
                label="保存 / 清除 Webhook Token"
                actionLabel={
                  pushTokenDraft.trim() || pullTokenDraft.trim()
                    ? "保存 Token"
                    : cloud?.hasPushToken || cloud?.hasPullToken
                      ? "清除全部"
                      : "保存 Token"
                }
                onPress={() => {
                  const push = pushTokenDraft.trim();
                  const pull = pullTokenDraft.trim();
                  if (!push && !pull) {
                    if (cloud?.hasPushToken || cloud?.hasPullToken) {
                      secretMutation.mutate({
                        webhookPushToken: null,
                        webhookPullToken: null,
                      });
                    } else {
                      toast.error("请输入 Push 或 Pull Token");
                    }
                    return;
                  }
                  secretMutation.mutate({
                    webhookPushToken: push || undefined,
                    webhookPullToken: pull || undefined,
                  });
                }}
              />
            </>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="外部配额 JSON 源（可选高级）">
        <SettingsCard>
          <SettingsInput
            key={`extra-url-${formEpoch}`}
            label="外部配额 JSON 源 URL"
            hint="本机网关请优先填 http://127.0.0.1:<端口>/v1（支持自动发现同源 /quotas 接口）；非本机地址遇 401 请填写 Bearer Token，留空即禁用。"
            initialValue={extraUrlDraft ?? values.extraQuotaUrl}
            onChangeText={setExtraUrlDraft}
            placeholder="http://127.0.0.1:3425/v1"
          />
          <SettingsInput
            key={`extra-tok-${secretEpoch}`}
            label="外部配额源 Bearer Token（可选）"
            hint={extra?.hasExtraFeedToken ? "当前已保存（填新值点「保存并测试」可覆盖）" : "本机或无鉴权接口无需填写"}
            initialValue=""
            secureTextEntry
            onChangeText={setExtraTokenDraft}
            placeholder="可选鉴权令牌"
          />
          <SettingsAction
            label="保存并测试外部配额源"
            hint={extraActionHint}
            actionLabel={testMutation.isPending ? "测试中..." : "保存并测试"}
            onPress={() => void handleSaveAndTestExtraFeed()}
          />
          {extra?.hasExtraFeedToken ? (
            <SettingsAction
              label="清除已保存的外部源 Token"
              actionLabel="清除 Token"
              onPress={() => secretMutation.mutate({ extraQuotaToken: null })}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
