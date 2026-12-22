import type { PluginTheme } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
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
  savedHosts: readonly { name: string }[];
  hostFilter: string;
  onHostFilter(id: string): void;
  providers: readonly ProviderOption[];
  providerFilter: string;
  onProviderFilter(id: string): void;
  activityFilters: ReadonlySet<AgentActivity>;
  onToggleActivity(activity: AgentActivity): void;
  hideSubagents: boolean;
  onToggleHideSubagents(): void;
  onAddHost(name: string, host: string): void;
  addPending: boolean;
  addError: string | null;
  onRemoveHost(name: string): void;
  removePending: boolean;
}

export function FilterBar(props: FilterBarProps) {
  const { theme, scheme, compact } = props;
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createStyles(theme, compact), [theme, compact]);
  const [showConfig, setShowConfig] = useState(false);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");

  const submit = () => {
    props.onAddHost(name.trim(), host.trim());
    setName("");
    setHost("");
  };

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
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showConfig ? t("closeAddHostForm") : t("addHost")}
          accessibilityState={{ expanded: showConfig }}
          onPress={() => setShowConfig((value) => !value)}
          style={({ pressed }) => [styles.addButton, pressed ? styles.pressed : null]}
        >
          <Icon name={showConfig ? "X" : "Plus"} size={14} color={theme.colors.accentForeground} />
          <Text style={styles.addButtonText}>{showConfig ? t("close") : t("addHost")}</Text>
        </Pressable>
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

      {showConfig ? (
        <View style={styles.configBody}>
          <Text style={styles.sectionTitle}>{t("addRemoteHost")}</Text>
          <Text style={styles.configHint}>{t("addHostHint")}</Text>
          {props.savedHosts.map((entry) => (
            <View key={entry.name} style={styles.configRow}>
              <Text style={styles.hostName}>{entry.name}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("removeHost", { name: entry.name })}
                disabled={props.removePending}
                onPress={() => props.onRemoveHost(entry.name)}
                style={styles.removeButton}
              >
                <Icon name="Trash2" size={14} color={theme.colors.statusDanger} />
              </Pressable>
            </View>
          ))}
          <TextInput
            accessibilityLabel={t("remoteHostNameLabel")}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={t("hostNamePlaceholder")}
            placeholderTextColor={theme.colors.foregroundMuted}
            value={name}
            onChangeText={setName}
            style={styles.input}
          />
          <TextInput
            accessibilityLabel={t("remoteHostAddressLabel")}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={t("hostAddressPlaceholder")}
            placeholderTextColor={theme.colors.foregroundMuted}
            secureTextEntry
            value={host}
            onChangeText={setHost}
            style={styles.input}
          />
          {props.addError ? <Text style={styles.error}>{props.addError}</Text> : null}
          <Pressable
            accessibilityRole="button"
            disabled={!name.trim() || !host.trim() || props.addPending}
            onPress={submit}
            style={({ pressed }) => [styles.submitButton, pressed ? styles.pressed : null]}
          >
            <Text style={styles.submitButtonText}>
              {props.addPending ? t("adding") : t("addHost")}
            </Text>
          </Pressable>
        </View>
      ) : null}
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
    addButton: {
      minHeight: compact ? 44 : 30,
      marginRight: gutter,
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      borderRadius: 15,
      backgroundColor: theme.colors.accent,
    },
    addButtonText: { color: theme.colors.accentForeground, fontSize: 12, fontWeight: "700" },
    configBody: {
      padding: 12,
      gap: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    configHint: { color: theme.colors.foregroundMuted, fontSize: 12 },
    sectionTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "700" },
    configRow: { flexDirection: "row", alignItems: "center", minHeight: 36 },
    hostName: { color: theme.colors.foreground, fontSize: 14, fontWeight: "700", flex: 1 },
    removeButton: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
    input: {
      minHeight: 44,
      color: theme.colors.foreground,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 8,
      paddingHorizontal: 10,
    },
    submitButton: {
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 8,
      backgroundColor: theme.colors.accent,
    },
    submitButtonText: { color: theme.colors.accentForeground, fontWeight: "700" },
    error: { color: theme.colors.statusDanger, fontSize: 12 },
    pressed: { opacity: 0.82 },
  });
}
