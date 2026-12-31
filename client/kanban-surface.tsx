import { useMutation, useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginScreenProps, useHosts, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { KanbanHost } from "../shared/contracts";
import { collectPendingPermissions, permissionResponse, type PendingPermission } from "../shared/permissions";
import { themeScheme } from "../shared/colors";
import { DEFAULT_ACTIVITY_FILTERS, type AgentActivity } from "../shared/model";
import { boardPreferences } from "../shared/preferences";
import {
  LANE_DIMENSIONS,
  GANTT_WINDOW_IDS,
  buildSessionCards,
  filterSessionCards,
  type HostCards,
  type LaneDimension,
  type SessionCard,
} from "../shared/session-model";
import { FilterBar } from "./components/filter-bar";
import {
  GANTT_WINDOW_MESSAGE_KEYS,
  LANE_DIMENSION_MESSAGE_KEYS,
} from "./i18n";
import { messages } from "./messages";
import { ArchiveBlockedError, archiveAgent, archiveWorkspace, emptyHost, fetchHost, renameWorkspace, respondToPermission, setAgentUnread } from "./multi-host";
import { AskBar } from "./components/ask-bar";
import { GanttView } from "./views/gantt-view";
import { ListView } from "./views/list-view";
import { SwimlaneView } from "./views/swimlane-view";

const SNAPSHOT_KEY = ["paseo-kanban", "snapshot"] as const;

const VIEW_OPTIONS = [
  { id: "swimlane", labelKey: "viewSwimlane", icon: "Columns3" },
  { id: "list", labelKey: "viewList", icon: "List" },
  { id: "gantt", labelKey: "viewGantt", icon: "ChartGantt" },
] as const;

type ViewId = (typeof VIEW_OPTIONS)[number]["id"];

export function KanbanSurface({ theme, layout, navigation }: PluginScreenProps) {
  const [width, setWidth] = useState(0);
  const compact = layout.compact || (width > 0 && width < 640);
  const configuredHosts = useHosts();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t, locale } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme, compact), [theme, compact]);
  const scheme = useMemo(() => themeScheme(theme), [theme]);

  const prefs = useSettings(boardPreferences);
  const view: ViewId = prefs.status === "ready" ? prefs.values.view : "swimlane";
  const laneDimension: LaneDimension = prefs.status === "ready" ? prefs.values.laneDimension : "workspace";
  const ganttWindow = prefs.status === "ready" ? prefs.values.ganttWindow : "7d";
  const savePrefs = useCallback(
    (patch: Partial<{ view: ViewId; laneDimension: LaneDimension; ganttWindow: typeof ganttWindow }>) => {
      if (prefs.status !== "ready") return;
      void prefs.save({ ...prefs.values, ...patch }, prefs.revision);
    },
    [prefs],
  );

  const [hostFilter, setHostFilter] = useState("all");
  const [providerFilter, setProviderFilter] = useState("all");
  const [activityFilters, setActivityFilters] = useState<ReadonlySet<AgentActivity>>(
    () => new Set(DEFAULT_ACTIVITY_FILTERS),
  );
  const [hideSubagents, setHideSubagents] = useState(true);

  // useQueries structurally shares the combined result, keeping directory state
  // stable when only fetching flags or mutation state change.
  const combineHostQueries = useCallback((queries: UseQueryResult<KanbanHost, Error>[]) => ({
    hosts: queries.map(({ data, error, isPending }) => ({ data, error, isPending })),
    isFetching: queries.some((query) => query.isFetching),
    refreshedAt: Math.max(0, ...queries.map((query, index) =>
      configuredHosts[index]?.status === "online" && query.data?.reachable ? query.dataUpdatedAt : 0)),
  }), [configuredHosts]);
  const hostQueries = useQueries({
    queries: configuredHosts.map((host) => ({
      queryKey: [...SNAPSHOT_KEY, host.serverId, host.label, host.status],
      queryFn: () => fetchHost(host),
      staleTime: 30_000,
      refetchInterval: host.status === "online" ? 30_000 : (false as const),
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
    })),
    combine: combineHostQueries,
  });
  const invalidateBoard = useCallback(
    () => queryClient.invalidateQueries({ queryKey: SNAPSHOT_KEY }),
    [queryClient],
  );
  const refreshHost = useCallback(
    (serverId: string) => queryClient.invalidateQueries({ queryKey: [...SNAPSHOT_KEY, serverId] }),
    [queryClient],
  );

  const archiveSession = useMutation({
    mutationFn: ({ hostId, agentId }: { hostId: string; agentId: string }) => archiveAgent(hostId, agentId),
    onSuccess: (_result, { hostId }) => refreshHost(hostId),
    onError: (cause) =>
      toast.error(cause instanceof Error ? cause.message : t("archiveSessionError")),
  });
  const toggleUnread = useMutation({
    mutationFn: ({ hostId, agentId, marked }: { hostId: string; agentId: string; marked: boolean }) =>
      setAgentUnread(hostId, agentId, marked ? null : new Date().toISOString()),
    onSuccess: (_result, { hostId }) => refreshHost(hostId),
    onError: (cause) =>
      toast.error(t("toggleUnreadError") + (cause instanceof Error ? " " + cause.message : "")),
  });
  const rename = useMutation({
    mutationFn: ({ hostId, workspaceId, title }: { hostId: string; workspaceId: string; title: string | null }) => renameWorkspace(hostId, workspaceId, title),
    onSuccess: (_result, { hostId }) => refreshHost(hostId),
    onError: (cause) =>
      toast.error(cause instanceof Error ? cause.message : t("renameWorkspaceError")),
  });
  const archiveWs = useMutation({
    mutationFn: ({ hostId, workspaceId }: { hostId: string; workspaceId: string }) => archiveWorkspace(hostId, workspaceId),
    onSuccess: (_result, { hostId }) => refreshHost(hostId),
    onError: (cause) => {
      if (cause instanceof ArchiveBlockedError) {
        const sep = locale.startsWith("zh") ? "；" : "; ";
        const warnings = cause.warnings.map((warning) => warning.message).join(sep);
        toast.error(t("archiveWorkspaceError") + " " + (warnings || cause.message));
      } else {
        toast.error(cause instanceof Error ? cause.message : t("archiveWorkspaceError"));
      }
    },
  });
  const allHosts = useMemo(() => configuredHosts.map((host, index) => {
    const query = hostQueries.hosts[index];
    if (host.status !== "online") return emptyHost(host);
    if (query?.data) return query.data;
    if (query?.error) return { ...emptyHost(host), error: query.error.message };
    return { ...emptyHost(host), reachable: Boolean(query?.isPending) };
  }), [configuredHosts, hostQueries.hosts]);
  const isPending = hostQueries.hosts.some((query) => query.isPending);
  const isFetching = hostQueries.isFetching;
  const refreshedAt = hostQueries.refreshedAt;
  const pendingPermissions = useMemo(
    () => collectPendingPermissions(allHosts),
    [allHosts],
  );
  const answerPermission = async (item: PendingPermission, behavior: "allow" | "deny") => {
    const response = permissionResponse(item.request, behavior);
    if (!response) return;
    try {
      await respondToPermission(item.hostId, item.agentId, item.request.id, response);
      toast.show(t("permissionResponded"));
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "";
      toast.error(t(/already|not found|resolved|no pending|unknown.*request/i.test(detail) ? "permissionAlreadyHandled" : "permissionResponseError") + (detail ? " " + detail : ""));
    } finally {
      await refreshHost(item.hostId);
    }
  };
  const openAgent = (serverId: string, agentId: string) => {
    try {
      if (!navigation?.openAgent) throw new Error(t("openAgentError"));
      navigation.openAgent({ serverId, agentId });
      const target = allHosts.find((entry) => entry.serverId === serverId)?.agents.find(({ id }) => id === agentId);
      if (typeof target?.metadata?.["paseoKanban.unreadAt"] === "string") {
        toggleUnread.mutate({ hostId: serverId, agentId, marked: true });
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("openAgentError"));
    }
  };
  const activeFilter =
    hostFilter === "all" || allHosts.some(({ id }) => id === hostFilter) ? hostFilter : "all";
  const visibleHosts = useMemo(
    () => activeFilter === "all" ? allHosts : allHosts.filter(({ id }) => id === activeFilter),
    [allHosts, activeFilter],
  );

  const cardsByHost = useMemo<HostCards<KanbanHost>[]>(
    () =>
      visibleHosts.map((host) => ({
        host,
        cards: filterSessionCards(
          buildSessionCards({
            serverId: host.serverId,
            workspaces: host.workspaces,
            agents: host.agents,
          }),
          { hideSubagents },
        ),
      })),
    [visibleHosts, hideSubagents],
  );
  const providers = useMemo(() => {
    const labels = new Map<string, string>();
    for (const { cards } of cardsByHost) {
      for (const card of cards) {
        if (!labels.has(card.provider)) labels.set(card.provider, card.providerName);
      }
    }
    return [
      { id: "all", label: t("allProviders") },
      ...[...labels.entries()]
        .sort((a, b) => a[1].localeCompare(b[1]))
        .map(([id, label]) => ({ id, label })),
    ];
  }, [cardsByHost, t]);
  const activeProviderFilter =
    providerFilter === "all" || providers.some(({ id }) => id === providerFilter)
      ? providerFilter
      : "all";
  const entries = useMemo<HostCards<KanbanHost>[]>(
    () =>
      cardsByHost.map(({ host, cards }) => ({
        host,
        cards: cards.filter(
          (card) =>
            activityFilters.has(card.activity) &&
            (activeProviderFilter === "all" || card.provider === activeProviderFilter),
        ),
      })),
    [cardsByHost, activityFilters, activeProviderFilter],
  );
  const totals = useMemo(
    () => ({
      hosts: visibleHosts.length,
      sessions: entries.reduce((sum, entry) => sum + entry.cards.length, 0),
    }),
    [entries, visibleHosts.length],
  );

  const openSession = (host: KanbanHost, card: SessionCard, agentId?: string) =>
    openAgent(host.serverId, agentId ?? card.id);

  const openWorkspace = useCallback(
    (host: KanbanHost, workspaceId: string) => {
      try {
        if (!navigation?.openWorkspace) throw new Error(t("openWorkspaceError"));
        navigation.openWorkspace({ workspaceId, serverId: host.serverId });
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : t("openWorkspaceError"));
      }
    },
    [navigation, t, toast],
  );

  const archiveSessionCard = useCallback(
    (host: KanbanHost, card: SessionCard) =>
      archiveSession.mutateAsync({ hostId: host.id, agentId: card.id }),
    [archiveSession],
  );
  const toggleUnreadCard = useCallback(
    (host: KanbanHost, card: SessionCard) => {
      toggleUnread.mutate({ hostId: host.serverId, agentId: card.id, marked: Boolean(card.unreadMarkedAt) });
    },
    [toggleUnread],
  );
  const renameWorkspaceCb = useCallback(
    (host: KanbanHost, workspaceId: string, title: string | null) =>
      rename.mutateAsync({ hostId: host.id, workspaceId, title }),
    [rename],
  );
  const archiveWorkspaceCb = useCallback(
    (host: KanbanHost, workspaceId: string) =>
      archiveWs.mutateAsync({ hostId: host.id, workspaceId }),
    [archiveWs],
  );

  const nowMs = useMemo(() => (refreshedAt > 0 ? Date.now() : 0), [refreshedAt]);
  const viewProps = {
    entries,
    theme,
    scheme,
    compact,
    nowMs,
    hideSubagents,
    onOpenSession: openSession,
    onOpenWorkspace: openWorkspace,
    onArchiveSession: archiveSessionCard,
    onToggleUnread: toggleUnreadCard,
  };
  const board = totals.sessions > 0 ? (
    view === "list" ? (
      <ListView
        {...viewProps}
        onRenameWorkspace={renameWorkspaceCb}
        onArchiveWorkspace={archiveWorkspaceCb}
      />
    ) : view === "gantt" ? (
      <GanttView {...viewProps} width={width} windowId={ganttWindow} />
    ) : (
      <SwimlaneView {...viewProps} width={width} laneDimension={laneDimension} />
    )
  ) : null;

  return (
    <View style={styles.screen} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <AskBar items={pendingPermissions} theme={theme} compact={compact} onRespond={answerPermission} onOpen={openAgent} />
      <FilterBar
        theme={theme}
        scheme={scheme}
        compact={compact}
        hosts={allHosts}
        hostFilter={activeFilter}
        onHostFilter={setHostFilter}
        providers={providers}
        providerFilter={activeProviderFilter}
        onProviderFilter={setProviderFilter}
        activityFilters={activityFilters}
        onToggleActivity={(activity) =>
          setActivityFilters((current) => {
            const next = new Set(current);
            if (next.has(activity)) next.delete(activity);
            else next.add(activity);
            return next;
          })
        }
        hideSubagents={hideSubagents}
        onToggleHideSubagents={() => setHideSubagents((value) => !value)}
      />

      <View style={styles.toolbar}>
        <View style={styles.viewSwitch}>
          {VIEW_OPTIONS.map((option) => {
            const selected = option.id === view;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="button"
                accessibilityLabel={t("viewAccessibility", { view: t(option.labelKey) })}
                accessibilityState={{ selected }}
                onPress={() => savePrefs({ view: option.id })}
                style={[styles.viewButton, selected ? styles.viewButtonSelected : null]}
              >
                <Icon
                  name={option.icon}
                  size={13}
                  color={selected ? theme.colors.accentForeground : theme.colors.foregroundMuted}
                />
                {!compact ? (
                  <Text style={selected ? styles.viewTextSelected : styles.viewText}>
                    {t(option.labelKey)}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>

        {view === "swimlane" ? (
          <View style={styles.optionGroup}>
            {LANE_DIMENSIONS.map((dimension) => {
              const selected = dimension === laneDimension;
              return (
                <Pressable
                  key={dimension}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => savePrefs({ laneDimension: dimension })}
                  style={[styles.optionChip, selected ? styles.optionChipSelected : null]}
                >
                  <Text style={selected ? styles.optionTextSelected : styles.optionText}>
                    {t(LANE_DIMENSION_MESSAGE_KEYS[dimension])}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {view === "gantt" ? (
          <View style={styles.optionGroup}>
            {GANTT_WINDOW_IDS.map((windowId) => {
              const selected = windowId === ganttWindow;
              return (
                <Pressable
                  key={windowId}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => savePrefs({ ganttWindow: windowId })}
                  style={[styles.optionChip, selected ? styles.optionChipSelected : null]}
                >
                  <Text style={selected ? styles.optionTextSelected : styles.optionText}>
                    {t(GANTT_WINDOW_MESSAGE_KEYS[windowId])}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        <View style={styles.toolbarEnd}>
          <Text style={styles.summary} numberOfLines={1}>
            {refreshedAt
              ? `${new Date(refreshedAt).toLocaleTimeString(locale)} · `
              : ""}
            {t("summary", {
              hosts: t("hostCount", { count: totals.hosts }),
              sessions: t("sessionCount", { count: totals.sessions }),
            })}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("refreshBoard")}
            disabled={isFetching}
            onPress={() => void invalidateBoard()}
            style={styles.iconButton}
          >
            {isFetching ? (
              <ActivityIndicator size="small" color={theme.colors.accent} />
            ) : (
              <Icon name="RefreshCw" size={15} color={theme.colors.foregroundMuted} />
            )}
          </Pressable>
        </View>
      </View>

      <View style={styles.content}>
        {isPending ? <ActivityIndicator color={theme.colors.accent} /> : null}
        {visibleHosts
          .filter(({ reachable }) => !reachable)
          .map((entry) => (
            <View key={entry.id} style={styles.hostError}>
              <Icon name="ServerOff" size={15} color={theme.colors.statusDanger} />
              <Text style={styles.hostErrorText}>
                {entry.name}: {entry.error === "Host request timed out" ? t("hostTimeout") : entry.error === "Invalid host pagination cursor" ? t("hostPaginationError") : entry.error ?? t("hostUnreachable")}
              </Text>
            </View>
          ))}
        {!isPending && totals.sessions === 0 && visibleHosts.every(({ reachable }) => reachable) ? (
          <Text style={styles.muted}>{t("noActiveSessions")}</Text>
        ) : null}
        {view === "gantt" || (view === "swimlane" && !compact) ? board : (
          <ScrollView style={styles.scroller} keyboardShouldPersistTaps="handled">
            {board}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

function createStyles(theme: PluginTheme, compact: boolean) {
  const gutter = compact ? 12 : 20;
  return StyleSheet.create({
    screen: { flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden", backgroundColor: theme.colors.surface0 },
    toolbar: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 8,
      paddingHorizontal: gutter,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    viewSwitch: {
      flexDirection: "row",
      gap: 2,
      padding: 2,
      borderRadius: 8,
      backgroundColor: theme.colors.surface1,
    },
    viewButton: {
      minHeight: compact ? 44 : 28,
      minWidth: compact ? 44 : undefined,
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 9,
      borderRadius: 6,
    },
    viewButtonSelected: { backgroundColor: theme.colors.accent },
    viewText: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" },
    viewTextSelected: { color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" },
    optionGroup: { flexDirection: "row", flexWrap: "wrap", flexShrink: 1, gap: 6 },
    optionChip: {
      minHeight: compact ? 44 : 26,
      justifyContent: "center",
      paddingHorizontal: 9,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    optionChipSelected: { borderColor: theme.colors.accent, backgroundColor: theme.colors.surface1 },
    optionText: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" },
    optionTextSelected: { color: theme.colors.accent, fontSize: 11, fontWeight: "700" },
    toolbarEnd: { flex: 1, minWidth: 0, flexBasis: compact ? "100%" : "auto", flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 },
    summary: { color: theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 },
    iconButton: { width: compact ? 44 : 32, height: compact ? 44 : 32, alignItems: "center", justifyContent: "center" },
    content: { flex: 1, minWidth: 0, minHeight: 0 },
    scroller: { flex: 1, minWidth: 0, minHeight: 0 },
    hostError: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      margin: gutter,
      marginBottom: 0,
      padding: 10,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.statusDanger,
      borderRadius: 8,
    },
    hostErrorText: { color: theme.colors.statusDanger, fontSize: 12, flex: 1 },
    muted: { color: theme.colors.foregroundMuted, fontSize: 12, padding: gutter },
  });
}
