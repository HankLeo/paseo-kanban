import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { KanbanHost } from "../../shared/contracts";
import { agentActivityColor, type ColorScheme } from "../../shared/colors";
import {
  AGENT_ACTIVITIES,
  AGENT_ACTIVITY_ICONS,
  providerIcon,
  type AgentActivity,
} from "../../shared/model";
import { ACTIVITY_MESSAGE_KEYS } from "../i18n";
import { messages } from "../messages";

export interface ProviderOption {
  id: string;
  label: string;
}

export interface FilterBarProps {
  theme: PluginTheme;
  scheme: ColorScheme;
  compact: boolean;
  hosts: readonly KanbanHost[];
  hostFilter: string;
  onHostFilter(id: string): void;
  providers: readonly ProviderOption[];
  providerFilter: string;
  onProviderFilter(id: string): void;
  activityFilters: ReadonlySet<AgentActivity>;
  onToggleActivity(activity: AgentActivity): void;
  hideSubagents: boolean;
  onToggleHideSubagents(): void;

}

export function FilterBar(props: FilterBarProps) {
  const { theme, scheme, compact } = props;
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme, compact), [theme, compact]);
  return (
    <View style={styles.bar}>
      <View style={styles.row}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipContent}
          style={styles.chipScroller}
        >
          {[{ id: "all", name: t("allHosts"), reachable: true }, ...props.hosts].map((entry) => {
            const selected = entry.id === props.hostFilter;
            return (
              <Pressable
                key={entry.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => props.onHostFilter(entry.id)}
                style={[styles.chip, selected ? styles.chipSelected : null]}
              >
                {entry.id !== "all" ? (
                  <View
                    style={[
                      styles.hostDot,
                      { backgroundColor: entry.reachable ? theme.colors.statusSuccess : theme.colors.statusDanger },
                    ]}
                  />
                ) : null}
                <Text style={selected ? styles.chipTextSelected : styles.chipText}>{entry.name}</Text>
              </Pressable>
            );
          })}
          {props.providers.length > 1 ? <View style={styles.divider} /> : null}
          {props.providers.map((provider) => {
            const selected = provider.id === props.providerFilter;
            return (
              <Pressable
                key={provider.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => props.onProviderFilter(provider.id)}
                style={[styles.chip, selected ? styles.chipSelected : null]}
              >
                {provider.id !== "all" ? (
                  <Icon
                    name={providerIcon(provider.id)}
                    size={12}
                    color={selected ? theme.colors.accentForeground : theme.colors.foregroundMuted}
                  />
                ) : null}
                <Text style={selected ? styles.chipTextSelected : styles.chipText}>{provider.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.activityScroller}
        contentContainerStyle={styles.chipContent}
      >
        {AGENT_ACTIVITIES.map((activity) => {
          const selected = props.activityFilters.has(activity);
          const color = agentActivityColor(activity, theme, scheme);
          return (
            <Pressable
              key={activity}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => props.onToggleActivity(activity)}
              style={[
                styles.activityChip,
                selected ? { borderColor: color, backgroundColor: `${color}18` } : null,
              ]}
            >
              <Icon
                name={AGENT_ACTIVITY_ICONS[activity]}
                size={12}
                color={selected ? color : theme.colors.foregroundMuted}
              />
              <Text style={[styles.activityChipText, selected ? { color } : null]}>
                {t(ACTIVITY_MESSAGE_KEYS[activity])}
              </Text>
            </Pressable>
          );
        })}
        <View style={styles.divider} />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: props.hideSubagents }}
          onPress={props.onToggleHideSubagents}
          style={[
            styles.activityChip,
            props.hideSubagents
              ? { borderColor: theme.colors.accent, backgroundColor: `${theme.colors.accent}18` }
              : null,
          ]}
        >
          <Icon
            name="ListTree"
            size={12}
            color={props.hideSubagents ? theme.colors.accent : theme.colors.foregroundMuted}
          />
          <Text style={[styles.activityChipText, props.hideSubagents ? { color: theme.colors.accent } : null]}>
            {t("hideSubagents")}
          </Text>
        </Pressable>
      </ScrollView>

    </View>
  );
}

function createStyles(theme: PluginTheme, compact: boolean) {
  const gutter = compact ? 12 : 20;
  return StyleSheet.create({
    bar: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
    },
    row: { flexDirection: "row", alignItems: "center" },
    chipScroller: { flex: 1, minWidth: 0 },
    activityScroller: { flexGrow: 0, flexShrink: 0 },
    chipContent: { paddingHorizontal: gutter, paddingVertical: 10, gap: 7 },
    chip: {
      minHeight: compact ? 44 : 30,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 10,
      borderRadius: 15,
      backgroundColor: theme.colors.surface1,
    },
    chipSelected: { backgroundColor: theme.colors.accent },
    chipText: { color: theme.colors.foregroundMuted, fontSize: 12 },
    chipTextSelected: { color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" },
    hostDot: { width: 7, height: 7, borderRadius: 4 },
    divider: { width: 1, alignSelf: "stretch", marginVertical: 5, backgroundColor: theme.colors.border },
    activityChip: {
      minHeight: compact ? 44 : 28,
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 9,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 14,
    },
    activityChipText: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" },
  });
}
