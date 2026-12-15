import { useCallback } from "react";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { KanbanSurface } from "./client/kanban-surface";

const SCREEN_ID = "kanban";

function KanbanSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(() => openScreen({ screenId: SCREEN_ID }), [openScreen]);
  return <SidebarRow icon="Kanban" active={currentScreen?.screenId === SCREEN_ID} onPress={open} />;
}

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addScreen({
      id: SCREEN_ID,
      title: "Kanban",
      Component: KanbanSurface,
    }),
    client.addSidebarFooterItem({
      id: "kanban",
      title: "Kanban",
      Component: KanbanSidebarItem,
    }),
    client.addCommandCenterItem({
      id: "open-kanban",
      title: "Open kanban board",
      icon: "Kanban",
      keywords: ["agents", "sessions", "board", "swimlane", "gantt", "kanban"],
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
