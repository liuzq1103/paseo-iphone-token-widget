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
import { resolveEffectiveExtraFeeds, widgetSettings, type WidgetSettings } from "../shared/settings";
import type { ExternalQuotaFeedConfig } from "../shared/types";
import { useWidgetI18n } from "./i18n";

export function WidgetSettingsScreen({ theme, host }: PluginSurfaceProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const settings = useSettings(widgetSettings);
  const { t } = useWidgetI18n(settings.status === "ready" ? settings.values.language : "auto");
  const fetchStatus = useRpc(getStatusRpc);
  const saveSecrets = useRpc(setSecretsRpc);
  const runTest = useRpc(testConnectionRpc);

  const statusQuery = useQuery({
    queryKey: ["widget-status", host.id],
    queryFn: () => fetchStatus({}),
  });

  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [feedDrafts, setFeedDrafts] = useState<Record<string, { name?: string; url?: string }>>({});
  const [feedTokenDrafts, setFeedTokenDrafts] = useState<Record<string, string>>({});
  const [githubTokenDraft, setGithubTokenDraft] = useState<string>("");
  const [pushTokenDraft, setPushTokenDraft] = useState<string>("");
  const [pullTokenDraft, setPullTokenDraft] = useState<string>("");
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
      if (!vars.removeExtraQuotaFeedId) {
        toast.show(
          onlyClearing ? t("settingsPage.credClearedToast") : t("settingsPage.credSavedToast"),
          { variant: "success" },
        );
      }
      setGithubTokenDraft("");
      setPushTokenDraft("");
      setPullTokenDraft("");
      if (vars.extraQuotaFeedId) {
        setFeedTokenDrafts((prev) => {
          const next = { ...prev };
          delete next[vars.extraQuotaFeedId!];
          return next;
        });
      }
      setSecretEpoch((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const testMutation = useMutation({
    mutationFn: (input: { target: "extra-quota"; feedId?: string }) => runTest(input),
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
          {t("settingsPage.loadingFail", { error: settings.error })}
        </Text>
      </View>
    );
  }

  const values = settings.values;
  const cloud = statusQuery.data?.cloud;
  const extra = statusQuery.data?.extraQuota;
  const effectiveFeeds = resolveEffectiveExtraFeeds(values);

  const effectivePort = (portDraft ?? String(values.directPort)).trim();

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

  async function patchAndSave(
    patch: Partial<WidgetSettings>,
    successMessage = t("settingsPage.savedToast"),
  ): Promise<boolean> {
    const ok = await saveWithRetry((prev) => ({ ...prev, ...patch }));
    if (ok) {
      toast.show(successMessage, { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
      return true;
    }
    toast.error(settingsRef.current.saveError || t("settingsPage.retrySaveFail"));
    return false;
  }

  async function handleSaveAndTestFeed(feed: ExternalQuotaFeedConfig) {
    if (settings.status !== "ready") return;
    const draft = feedDrafts[feed.id];
    const nextName = (draft?.name ?? feed.name).trim().slice(0, 32);
    const nextUrl = (draft?.url ?? feed.url).trim();
    const baseList = resolveEffectiveExtraFeeds(settings.values);
    const nextList = baseList.map((entry) =>
      entry.id === feed.id ? { ...entry, name: nextName, url: nextUrl } : entry,
    );

    if (
      JSON.stringify(nextList) !== JSON.stringify(settings.values.extraQuotaFeeds) ||
      settings.values.extraQuotaUrl
    ) {
      const ok = await saveWithRetry((prev) => ({
        ...prev,
        extraQuotaFeeds: nextList,
        extraQuotaUrl: "",
      }));
      if (!ok) {
        toast.error(settingsRef.current.saveError || t("settingsPage.retryUrlFail"));
        return;
      }
      setFeedDrafts((prev) => {
        const next = { ...prev };
        delete next[feed.id];
        return next;
      });
    }

    const tokenText = (feedTokenDrafts[feed.id] || "").trim();
    if (tokenText) {
      await secretMutation.mutateAsync({
        extraQuotaToken: tokenText,
        extraQuotaFeedId: feed.id,
      });
    }

    if (!nextUrl) {
      toast.show(t("settingsPage.extraDisabledToast"), { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
      return;
    }

    testMutation.mutate({ target: "extra-quota", feedId: feed.id });
  }

  async function handleAddFeed() {
    if (settings.status !== "ready") return;
    const baseList = resolveEffectiveExtraFeeds(settings.values);
    const newId = `feed-${Date.now().toString(36).slice(-6)}`;
    const nextList: ExternalQuotaFeedConfig[] = [
      ...baseList,
      { id: newId, name: "", url: "", enabled: true },
    ];
    await patchAndSave(
      { extraQuotaFeeds: nextList, extraQuotaUrl: "" },
      t("settingsPage.extraAddedToast"),
    );
  }

  async function handleToggleFeed(feed: ExternalQuotaFeedConfig, index: number) {
    if (settings.status !== "ready") return;
    const baseList = resolveEffectiveExtraFeeds(settings.values);
    const nextEnabled = !feed.enabled;
    const nextList = baseList.map((entry) =>
      entry.id === feed.id ? { ...entry, enabled: nextEnabled } : entry,
    );
    const title = feed.name.trim() || t("settingsPage.extraDefaultName", { index: index + 1 });
    await patchAndSave(
      { extraQuotaFeeds: nextList, extraQuotaUrl: "" },
      t("settingsPage.extraToggledToast", {
        name: title,
        state: nextEnabled ? t("settingsPage.extraEnableBtn") : t("settingsPage.extraPausedBadge"),
      }),
    );
  }

  async function handleDeleteFeed(feed: ExternalQuotaFeedConfig, index: number) {
    if (settings.status !== "ready") return;
    const baseList = resolveEffectiveExtraFeeds(settings.values);
    const nextList = baseList.filter((entry) => entry.id !== feed.id);
    const title = feed.name.trim() || t("settingsPage.extraDefaultName", { index: index + 1 });
    const ok = await patchAndSave(
      { extraQuotaFeeds: nextList, extraQuotaUrl: "" },
      t("settingsPage.extraDeletedToast", { name: title }),
    );
    if (ok) {
      setFeedDrafts((prev) => {
        const next = { ...prev };
        delete next[feed.id];
        return next;
      });
      setFeedTokenDrafts((prev) => {
        const next = { ...prev };
        delete next[feed.id];
        return next;
      });
      secretMutation.mutate({ removeExtraQuotaFeedId: feed.id });
    }
  }

  async function handleResetAll() {
    if (settings.status !== "ready") return;
    const ok = await settings.reset();
    if (ok) {
      setPortDraft(null);
      setFeedDrafts({});
      setFeedTokenDrafts({});
      setFormEpoch((n) => n + 1);
      toast.show(t("settingsPage.resetToast"), { variant: "success" });
      void queryClient.invalidateQueries({ queryKey: ["widget-status", host.id] });
    } else {
      toast.error(settingsRef.current.saveError || t("settingsPage.resetFail"));
    }
  }

  const extraActionHint = extra?.extraFeedConfigured
    ? extra.extraFeedError
      ? t("settingsPage.extraStatusErr", { error: extra.extraFeedError })
      : t("settingsPage.extraStatusCount", { count: extra.extraFeedCount })
    : t("settingsPage.extraStatusDisabled");

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title={t("settingsPage.sectionPort")}>
        <SettingsCard>
          <SettingsInput
            key={`port-${formEpoch}`}
            label={t("settingsPage.portLabel")}
            hint={t("settingsPage.portHint")}
            initialValue={portDraft ?? String(values.directPort)}
            onChangeText={setPortDraft}
            placeholder="8792"
          />
          <SettingsAction
            label={t("settingsPage.savePortLabel")}
            actionLabel={t("settingsPage.savePortBtn")}
            onPress={() => {
              const parsed = Number(effectivePort);
              if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
                toast.error(t("settingsPage.invalidPortToast"));
                return;
              }
              void patchAndSave({ directPort: parsed }).then((ok) => {
                if (ok) setPortDraft(null);
              });
            }}
          />
          <SettingsAction
            label={t("settingsPage.resetLabel")}
            hint={t("settingsPage.resetHint")}
            actionLabel={t("settingsPage.resetBtn")}
            onPress={() => void handleResetAll()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsPage.sectionCloudCreds")}>
        <SettingsCard>
          {values.cloudProvider === "github-gist" ? (
            <>
              <SettingsInput
                key={`gh-token-${secretEpoch}`}
                label={t("settingsPage.ghTokenLabel")}
                hint={
                  cloud?.hasPushToken
                    ? t("settingsPage.ghTokenHintSaved")
                    : t("settingsPage.ghTokenHintUnset")
                }
                initialValue=""
                secureTextEntry
                onChangeText={setGithubTokenDraft}
                placeholder={t("settingsPage.ghTokenPlaceholder")}
              />
              <SettingsAction
                label={
                  cloud?.hasPushToken && !githubTokenDraft.trim()
                    ? t("settingsPage.ghClearLabel")
                    : t("settingsPage.ghSaveLabel")
                }
                actionLabel={
                  githubTokenDraft.trim()
                    ? t("settingsPage.saveTokenBtn")
                    : cloud?.hasPushToken
                      ? t("settingsPage.clearTokenBtn")
                      : t("settingsPage.saveTokenBtn")
                }
                onPress={() => {
                  const trimmed = githubTokenDraft.trim();
                  if (!trimmed) {
                    if (cloud?.hasPushToken) {
                      secretMutation.mutate({ githubToken: null });
                    } else {
                      toast.error(t("settingsPage.enterGhTokenToast"));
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
                label={t("settingsPage.whPushLabel")}
                hint={cloud?.hasPushToken ? t("settingsPage.savedTag") : t("settingsPage.unsetTag")}
                initialValue=""
                secureTextEntry
                onChangeText={setPushTokenDraft}
                placeholder={t("settingsPage.whPushPlaceholder")}
              />
              <SettingsInput
                key={`wh-pull-${secretEpoch}`}
                label={t("settingsPage.whPullLabel")}
                hint={
                  cloud?.hasPullToken
                    ? t("settingsPage.savedTag")
                    : t("settingsPage.whPullPlaceholder")
                }
                initialValue=""
                secureTextEntry
                onChangeText={setPullTokenDraft}
                placeholder={t("settingsPage.whPullPlaceholder")}
              />
              <SettingsAction
                label={t("settingsPage.whSaveClearLabel")}
                actionLabel={
                  pushTokenDraft.trim() || pullTokenDraft.trim()
                    ? t("settingsPage.saveTokenBtn")
                    : cloud?.hasPushToken || cloud?.hasPullToken
                      ? t("settingsPage.clearAllBtn")
                      : t("settingsPage.saveTokenBtn")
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
                      toast.error(t("settingsPage.enterWhTokenToast"));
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

      <SettingsSection title={t("settingsPage.sectionExtraFeed")}>
        <SettingsCard>
          <SettingsAction
            label={t("settingsPage.extraAllCount", { count: extra?.extraFeedCount ?? 0 })}
            hint={t("settingsPage.extraUrlHint")}
            actionLabel={t("settingsPage.extraAddBtn")}
            onPress={() => void handleAddFeed()}
          />
        </SettingsCard>

        {effectiveFeeds.length === 0 ? (
          <SettingsCard>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              {t("settingsPage.extraEmptyHint")}
            </Text>
          </SettingsCard>
        ) : (
          effectiveFeeds.map((feed, index) => {
            const draft = feedDrafts[feed.id];
            const feedStatus = extra?.feeds?.find((f) => f.id === feed.id);
            const hasToken = Boolean(feedStatus?.hasToken);
            const displayTitle =
              (draft?.name ?? feed.name).trim() ||
              t("settingsPage.extraDefaultName", { index: index + 1 });
            const statusHint = !feed.enabled
              ? t("settingsPage.extraPausedBadge")
              : feedStatus?.error
                ? t("settingsPage.extraStatusErr", { error: feedStatus.error })
                : feedStatus && feedStatus.count > 0
                  ? t("settingsPage.extraStatusCount", { count: feedStatus.count })
                  : t("settingsPage.extraStatusDisabled");

            return (
              <SettingsCard key={feed.id}>
                <SettingsAction
                  label={displayTitle}
                  hint={statusHint}
                  actionLabel={
                    feed.enabled ? t("settingsPage.extraPauseBtn") : t("settingsPage.extraEnableBtn")
                  }
                  onPress={() => void handleToggleFeed(feed, index)}
                />
                <SettingsInput
                  key={`feed-name-${feed.id}-${formEpoch}`}
                  label={t("settingsPage.extraNameLabel")}
                  initialValue={draft?.name ?? feed.name}
                  onChangeText={(text) =>
                    setFeedDrafts((prev) => ({
                      ...prev,
                      [feed.id]: { ...prev[feed.id], name: text },
                    }))
                  }
                  placeholder={t("settingsPage.extraNamePlaceholder")}
                />
                <SettingsInput
                  key={`feed-url-${feed.id}-${formEpoch}`}
                  label={t("settingsPage.extraUrlLabel")}
                  initialValue={draft?.url ?? feed.url}
                  onChangeText={(text) =>
                    setFeedDrafts((prev) => ({
                      ...prev,
                      [feed.id]: { ...prev[feed.id], url: text },
                    }))
                  }
                  placeholder="http://127.0.0.1:3425/v1"
                />
                <SettingsInput
                  key={`feed-tok-${feed.id}-${secretEpoch}`}
                  label={t("settingsPage.extraTokenLabel")}
                  hint={
                    hasToken
                      ? t("settingsPage.extraTokenHintSaved")
                      : t("settingsPage.extraTokenHintUnset")
                  }
                  initialValue=""
                  secureTextEntry
                  onChangeText={(text) =>
                    setFeedTokenDrafts((prev) => ({
                      ...prev,
                      [feed.id]: text,
                    }))
                  }
                  placeholder={t("settingsPage.extraTokenPlaceholder")}
                />
                <SettingsAction
                  label={t("settingsPage.extraTestLabel")}
                  actionLabel={
                    testMutation.isPending ? t("settingsPage.testingBtn") : t("settingsPage.saveAndTestBtn")
                  }
                  onPress={() => void handleSaveAndTestFeed(feed)}
                />
                {hasToken ? (
                  <SettingsAction
                    label={t("settingsPage.extraClearTokenLabel")}
                    actionLabel={t("settingsPage.clearTokenBtn")}
                    onPress={() =>
                      secretMutation.mutate({
                        extraQuotaToken: null,
                        extraQuotaFeedId: feed.id,
                      })
                    }
                  />
                ) : null}
                <SettingsAction
                  label={`${displayTitle} · ${t("settingsPage.extraDeleteBtn")}`}
                  actionLabel={t("settingsPage.extraDeleteBtn")}
                  onPress={() => void handleDeleteFeed(feed, index)}
                />
              </SettingsCard>
            );
          })
        )}
      </SettingsSection>
    </View>
  );
}
