import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PendingPermission } from "../../shared/permissions";
import { messages } from "../messages";

interface AskBarProps {
  items: readonly PendingPermission[];
  theme: PluginTheme;
  compact: boolean;
  onRespond(item: PendingPermission, behavior: "allow" | "deny"): Promise<void>;
  onOpen(serverId: string, agentId: string): void;
}

export function AskBar({ items, theme, compact, onRespond, onOpen }: AskBarProps) {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme, compact), [theme, compact]);
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  if (items.length === 0) return null;
  return (
    <View style={styles.bar}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed }} onPress={() => setCollapsed((value) => !value)} style={styles.header}>
        <Icon name="CircleAlert" size={14} color={theme.colors.statusDanger} />
        <Text style={styles.title}>{t("askInbox", { count: items.length })}</Text>
        <Icon name={collapsed ? "ChevronDown" : "ChevronUp"} size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
      {!collapsed ? (
        <ScrollView style={styles.items} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
          {(expanded ? items : items.slice(0, 3)).map((item) => (
            <AskItem key={JSON.stringify([item.hostId, item.agentId, item.request.id])} item={item} theme={theme} styles={styles} onRespond={onRespond} onOpen={onOpen} />
          ))}
          {items.length > 3 ? (
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded((value) => !value)} style={styles.button}>
              <Text style={styles.link}>{t(expanded ? "askShowLess" : "askShowAll", { count: items.length })}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : null}
    </View>
  );
}

function AskItem({ item, theme, styles, onRespond, onOpen }: Pick<AskBarProps, "theme" | "onRespond" | "onOpen"> & { item: PendingPermission; styles: ReturnType<typeof createStyles> }) {
  const { t } = useTranslation(messages);
  const [pending, setPending] = useState(false);
  const respond = async (behavior: "allow" | "deny") => {
    if (pending) return;
    setPending(true);
    try {
      await onRespond(item, behavior);
    } finally {
      setPending(false);
    }
  };
  return (
    <View style={[styles.item, item.dangerous ? { borderLeftColor: theme.colors.statusDanger, borderLeftWidth: 2 } : null]}>
      <View style={styles.detail}>
        <Text style={styles.meta} numberOfLines={1}>{[item.hostName, item.profileId, item.agentTitle].filter(Boolean).join(" · ")}</Text>
        <Text style={styles.text} numberOfLines={2}>{item.summary}</Text>
        {item.dangerous ? <Text style={styles.danger}>{t("askDangerous")}</Text> : null}
      </View>
      <View style={styles.actions}>
        {pending ? <ActivityIndicator size="small" color={theme.colors.accent} /> : null}
        {item.mode === "direct" ? (
          <Pressable accessibilityRole="button" disabled={pending} onPress={() => void respond("allow")} style={styles.button}>
            <Text style={styles.link}>{t("askAllow")}</Text>
          </Pressable>
        ) : null}
        {item.request.kind !== "question" ? (
          <Pressable accessibilityRole="button" disabled={pending} onPress={() => void respond("deny")} style={styles.button}>
            <Text style={styles.danger}>{t("askDeny")}</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" onPress={() => onOpen(item.hostId, item.agentId)} style={styles.button}>
          <Text style={styles.link}>{t(item.request.kind === "question" ? "askOpenReply" : item.mode === "open-only" ? "askOpenConfirm" : "askOpenSession")}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(theme: PluginTheme, compact: boolean) {
  return StyleSheet.create({
    bar: { flexShrink: 0, paddingHorizontal: compact ? 12 : 20, paddingVertical: 6, backgroundColor: theme.colors.surface1, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border },
    header: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 28 },
    title: { flex: 1, fontSize: 12, fontWeight: "700", color: theme.colors.foreground },
    items: { maxHeight: compact ? 260 : 240, flexGrow: 0 },
    item: { flexDirection: compact ? "column" : "row", gap: 4, padding: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border },
    detail: { flex: 1, minWidth: 0, gap: 3 },
    meta: { color: theme.colors.foregroundMuted, fontSize: 10 },
    text: { color: theme.colors.foreground, fontSize: 12 },
    actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 },
    button: { minHeight: compact ? 44 : 28, justifyContent: "center", paddingHorizontal: 8 },
    link: { color: theme.colors.accent, fontSize: 11, fontWeight: "600" },
    danger: { color: theme.colors.statusDanger, fontSize: 11, fontWeight: "600" },
  });
}
