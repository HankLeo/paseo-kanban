import { useCallback } from "react";
import { Platform } from "react-native";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { KanbanSurface } from "./client/kanban-surface";
import { messages } from "./client/messages";

const SCREEN_ID = "kanban";

function KanbanSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(() => openScreen({ screenId: SCREEN_ID }), [openScreen]);
  return <SidebarRow icon="Kanban" active={currentScreen?.screenId === SCREEN_ID} onPress={open} />;
}

export default function contribute(client: PluginClientContext) {
  const sidebarItem = {
    id: "kanban",
    title: messages.message("title"),
    Component: KanbanSidebarItem,
  };
  const removers = [
    client.addScreen({
      id: SCREEN_ID,
      title: messages.message("title"),
      Component: KanbanSurface,
    }),
    // Native apps show header items below Usage; desktop/web keep the footer entry
    // because registering a header item would render an empty desktop nav row.
    Platform.OS === "ios" || Platform.OS === "android"
      ? client.addSidebarHeaderItem(sidebarItem)
      : client.addSidebarFooterItem(sidebarItem),
    client.addCommandCenterItem({
      id: "open-kanban",
      title: messages.message("openCommand"),
      icon: "Kanban",
      keywords: ["agents", "sessions", "board", "swimlane", "gantt", "kanban", "看板", "会话"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: SCREEN_ID });
      },
    }),
  ];
  return () => {
    for (const remove of removers) void remove();
  };
}
