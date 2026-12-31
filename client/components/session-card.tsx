import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { KanbanHost } from "../../shared/contracts";
import { agentActivityColor, mergedColor, type ColorScheme } from "../../shared/colors";
import { AGENT_ACTIVITIES, AGENT_ACTIVITY_ICONS, providerIcon } from "../../shared/model";
import type { PlanSummary, SessionCard } from "../../shared/session-model";
import {
  ACTIVITY_MESSAGE_KEYS,
  describeRelativeTime,
  formatShortDate,
  PULL_REQUEST_STATE_MESSAGE_KEYS,
} from "../i18n";
import { messages } from "../messages";

export interface SessionCardActions {
  hideSubagents?: boolean;
  onOpenSession(host: KanbanHost, card: SessionCard, agentId?: string): void;
  onOpenWorkspace(host: KanbanHost, workspaceId: string): void;
  onArchiveSession(host: KanbanHost, card: SessionCard): Promise<unknown>;
  onToggleUnread(host: KanbanHost, card: SessionCard): void;
}

interface SessionCardViewProps extends SessionCardActions {
  card: SessionCard;
  host: KanbanHost;
  theme: PluginTheme;
  scheme: ColorScheme;
  compact: boolean;
  /** Dense swimlane mode: compact metadata; the worker capsule stays visible. */
  dense?: boolean;
  nowMs: number;
}

export function SessionCardView(props: SessionCardViewProps) {
  const { card, host, theme, scheme, compact, dense, nowMs } = props;
  const { t, locale } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme, compact, dense ?? false), [theme, compact, dense]);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const archiveInFlight = useRef(false);
  const [childrenExpanded, setChildrenExpanded] = useState<boolean | null>(null);
  const showChildren = childrenExpanded ?? (!props.hideSubagents && !dense);
  const workerWarning = card.children.some((child) => child.pendingPermissionCount > 0);
  const workerSummary = AGENT_ACTIVITIES.map((activity) => {
    const group = card.children.filter((child) => child.activity === activity);
    if (group.length === 0) return null;
    const profiles = group.map((child) => child.profileId).filter(Boolean).slice(0, 2).join(" · ");
    const key = {
      working: "workerWorking", waiting: "workerWaiting", unread: "workerUnread",
      failing: "workerFailing", idle: "workerIdle",
    } as const;
    return t(key[activity], { count: group.length }) + (profiles ? " (" + profiles + ")" : "");
  }).filter(Boolean).join(" · ");
  const color = agentActivityColor(card.activity, theme, scheme);
  const pullRequest = card.pullRequest;
  const prColor = pullRequest?.state === "merged" ? mergedColor(scheme) : theme.colors.accent;
  const activityLabel = t(ACTIVITY_MESSAGE_KEYS[card.activity]);
  const relativeTime = describeRelativeTime(card.lastActivityAtMs, nowMs);
  const timeLabel =
    relativeTime.kind === "empty"
      ? ""
      : relativeTime.kind === "now"
        ? t("timeNow")
        : relativeTime.kind === "minutes"
          ? t("timeMinutes", { count: relativeTime.count })
          : relativeTime.kind === "hours"
            ? t("timeHours", { count: relativeTime.count })
            : relativeTime.kind === "days"
              ? t("timeDays", { count: relativeTime.count })
              : formatShortDate(relativeTime.timestampMs, locale);
  const prStateLabel = pullRequest
    ? t(PULL_REQUEST_STATE_MESSAGE_KEYS[pullRequest.state])
    : "";
  const prDetail =
    pullRequest?.checks === "failed"
      ? t("prChecksFailed")
      : pullRequest?.review === "approved"
        ? t("prApproved")
        : null;

  const archive = () => {
    if (archiving || archiveInFlight.current) return;
    archiveInFlight.current = true;
    setArchiving(true);
    void props
      .onArchiveSession(host, card)
      .catch(() => {})
      .finally(() => {
        archiveInFlight.current = false;
        setArchiving(false);
        setConfirmArchive(false);
      });
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("openSessionAccessibility", {
        activity: activityLabel,
        title: card.title,
      })}
      onPress={() => props.onOpenSession(host, card)}
      style={({ pressed }) => [styles.card, pressed ? styles.cardPressed : null]}
    >
      <View style={[styles.colorBar, { backgroundColor: color }]} />
      <View style={styles.body}>
        <View style={styles.titleRow}>
          <Icon name={AGENT_ACTIVITY_ICONS[card.activity]} size={13} color={color} />
          <Text style={styles.title} numberOfLines={dense ? 1 : 2}>
            {card.title}
          </Text>
          <Text style={styles.time}>{timeLabel}</Text>
        </View>

        <View style={styles.metaRow}>
          <Icon name={providerIcon(card.provider)} size={11} color={theme.colors.foregroundMuted} />
          <Text style={styles.meta} numberOfLines={1}>
            {card.model || card.providerName}
          </Text>
          {card.hasParent ? (
            <View style={styles.subagentBadge}>
              <Text style={styles.subagentBadgeText}>{t("subagentBadge")}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.metaRow}>
          <Icon name="Server" size={11} color={theme.colors.foregroundMuted} />
          <Text style={styles.meta} numberOfLines={1}>
            {host.name}
          </Text>
        </View>

        <View style={styles.metaRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("openWorkspaceAccessibility", { workspace: card.workspaceName })}
            onPress={(event) => {
              event.stopPropagation?.();
              props.onOpenWorkspace(host, card.workspaceId);
            }}
            style={styles.workspaceLink}
          >
            <Icon name="Folder" size={11} color={theme.colors.accent} />
            <Text style={styles.workspaceLinkText} numberOfLines={1}>
              {card.workspaceName}
            </Text>
          </Pressable>
        </View>

        {pullRequest ? (
          <Pressable
            accessibilityRole="link"
            onPress={(event) => {
              event.stopPropagation?.();
              void Linking.openURL(pullRequest.url);
            }}
            style={styles.prRow}
          >
            <Icon name="GitPullRequest" size={11} color={prColor} />
            <Text style={[styles.prText, { color: prColor }]} numberOfLines={1}>
              {t("pullRequestSummary", { number: pullRequest.number ?? "", state: prStateLabel })}
              {prDetail ? ` · ${prDetail}` : ""}
            </Text>
          </Pressable>
        ) : null}

        <PlanBadge summary={card.planSummary} theme={theme} />

        {card.children.length > 0 ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showChildren }}
              onPress={(event) => {
                event.stopPropagation?.();
                setChildrenExpanded(!showChildren);
              }}
              style={styles.workerCapsule}
            >
              <Icon name="ListTree" size={12} color={workerWarning ? theme.colors.statusDanger : theme.colors.accent} />
              <Text style={[styles.workerText, workerWarning ? { color: theme.colors.statusDanger } : null]} numberOfLines={2}>
                {workerSummary}
              </Text>
              <Icon name={showChildren ? "ChevronUp" : "ChevronDown"} size={11} color={theme.colors.foregroundMuted} />
            </Pressable>
            {showChildren ? (
              <View style={styles.children}>
                {card.children.map((child) => (
                  <Pressable
                    key={child.id}
                    accessibilityRole="button"
                    accessibilityLabel={t("openSubagentAccessibility", { title: child.title })}
                    onPress={(event) => {
                      event.stopPropagation?.();
                      props.onOpenSession(host, card, child.id);
                    }}
                    style={({ pressed }) => [styles.childRow, pressed ? styles.cardPressed : null]}
                  >
                    <Icon name={AGENT_ACTIVITY_ICONS[child.activity]} size={11} color={agentActivityColor(child.activity, theme, scheme)} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.childText} numberOfLines={1}>{child.profileId || child.shortName}</Text>
                      <Text style={styles.meta} numberOfLines={1}>
                        {child.modelFamily || child.provider} · {child.activity === "working" && child.createdAtMs > 0 ? t("workerElapsed", { minutes: Math.max(0, Math.floor((nowMs - child.createdAtMs) / 60_000)) }) : formatShortDate(child.lastActivityAtMs || nowMs, locale)}
                        {child.pendingPermissionCount > 0 ? " · " + t("workerPermissions", { count: child.pendingPermissionCount }) : ""}
                      </Text>
                    </View>
                    <Icon name="ChevronRight" size={11} color={theme.colors.foregroundMuted} />
                  </Pressable>
                ))}
              </View>
            ) : null}
          </>
        ) : null}

        <View style={styles.actionsRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={card.unreadMarkedAt ? t("clearUnreadMark") : t("markUnread")}
            onPress={(event) => {
              event.stopPropagation?.();
              props.onToggleUnread(host, card);
            }}
            style={styles.actionButton}
          >
            <Icon
              name={card.unreadMarkedAt ? "MailOpen" : "Mail"}
              size={14}
              color={card.unreadMarkedAt ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
            />
          </Pressable>
          {confirmArchive ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("confirmArchiveSession")}
                accessibilityState={{ busy: archiving }}
                onPress={(event) => {
                  event.stopPropagation?.();
                  archive();
                }}
                style={styles.actionButton}
              >
                {archiving ? (
                  <ActivityIndicator size="small" color={theme.colors.statusDanger} />
                ) : (
                  <Icon name="Check" size={14} color={theme.colors.statusDanger} />
                )}
              </Pressable>
              {!archiving ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("cancelArchive")}
                  onPress={(event) => {
                    event.stopPropagation?.();
                    setConfirmArchive(false);
                  }}
                  style={styles.actionButton}
                >
                  <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
                </Pressable>
              ) : null}
            </>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("archiveSessionAccessibility", { title: card.title })}
              onPress={(event) => {
                event.stopPropagation?.();
                setConfirmArchive(true);
              }}
              style={styles.actionButton}
            >
              {archiving ? (
                <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
              ) : (
                <Icon name="Archive" size={14} color={theme.colors.foregroundMuted} />
              )}
            </Pressable>
          )}
        </View>
      </View>
    </Pressable>
  );
}

export function PlanBadge({ summary, theme }: { summary: PlanSummary | null; theme: PluginTheme }) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme, false, false), [theme]);
  if (!summary) return null;
  return (
    <Text accessibilityLabel={summary.title} style={[styles.plan, summary.openBlocking > 0 ? { color: theme.colors.statusDanger } : null]}>
      {t("planProgress", { done: summary.done, total: summary.total })}
      {summary.openBlocking > 0 ? " · " + t("planBlocking", { count: summary.openBlocking }) : summary.total > 0 && summary.done === summary.total ? " ✓" : ""}
    </Text>
  );
}

function createStyles(theme: PluginTheme, compact: boolean, dense: boolean) {
  return StyleSheet.create({
    card: {
      flexDirection: "row",
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
      borderRadius: 8,
      backgroundColor: theme.colors.surface1,
      overflow: "hidden",
    },
    cardPressed: { backgroundColor: theme.colors.surface2 },
    colorBar: { width: 3 },
    body: { flex: 1, minWidth: 0, padding: dense ? 8 : 10, gap: 6 },
    titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
    title: { color: theme.colors.foreground, fontSize: dense ? 12 : 13, fontWeight: "600", flex: 1 },
    time: { color: theme.colors.foregroundMuted, fontSize: 10, flexShrink: 0, marginTop: 1 },
    metaRow: { flexDirection: "row", alignItems: "center", gap: 8 },
    meta: { color: theme.colors.foregroundMuted, fontSize: 11, flexShrink: 1 },
    subagentBadge: {
      flexShrink: 0,
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: 4,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface2,
    },
    subagentBadgeText: { color: theme.colors.foregroundMuted, fontSize: 9, fontWeight: "700" },
    workspaceLink: { flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 },
    workspaceLinkText: { color: theme.colors.accent, fontSize: 11 },
    prRow: { flexDirection: "row", alignItems: "center", gap: 4 },
    prText: { fontSize: 11 },
    plan: { color: theme.colors.accent, fontSize: 10, fontWeight: "700", alignSelf: "flex-start", backgroundColor: theme.colors.surface2, borderRadius: 5, paddingHorizontal: 6, paddingVertical: 3 },
    workerCapsule: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: compact ? 10 : 4, paddingHorizontal: 5, backgroundColor: theme.colors.surface2, borderRadius: 5 },
    workerText: { flex: 1, color: theme.colors.foregroundMuted, fontSize: 10 },
    children: { gap: 2, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border, paddingTop: 4 },
    childRow: { minHeight: compact ? 44 : undefined, flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 3, paddingHorizontal: 4, borderRadius: 5 },
    childText: { color: theme.colors.foreground, fontSize: 11 },
    actionsRow: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2 },
    actionButton: { width: compact ? 44 : 26, height: compact ? 44 : 24, alignItems: "center", justifyContent: "center" },
  });
}
