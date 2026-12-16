import { useCallback, useEffect } from "react";
import { Dimensions, Platform } from "react-native";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { KanbanSurface } from "./client/kanban-surface";
import { messages } from "./client/messages";
import {
  bindSidebarPlacement,
  isNativeSidebarPlatform,
  type SidebarPlacementBinding,
} from "./client/sidebar-placement";

const SCREEN_ID = "kanban";

function createKanbanSidebarItem(syncCompact: (compact: boolean) => void) {
  return function KanbanSidebarItem({ currentScreen, openScreen, layout }: PluginSidebarItemProps) {
    const open = useCallback(() => openScreen({ screenId: SCREEN_ID }), [openScreen]);
    // layout.compact comes from the host's authoritative viewport probe; when
    // RN Dimensions lags behind a Split View / Stage Manager change, fix placement.
    useEffect(() => {
      syncCompact(layout.compact);
    }, [layout.compact, syncCompact]);
    return (
      <SidebarRow icon="Kanban" active={currentScreen?.screenId === SCREEN_ID} onPress={open} />
    );
  };
}

export default function contribute(client: PluginClientContext) {
  let sidebarPlacement: SidebarPlacementBinding | null = null;
  const syncCompact = (compact: boolean) => {
    sidebarPlacement?.syncCompact(compact);
  };
  const sidebarItem = {
    id: "kanban",
    title: messages.message("title"),
    Component: createKanbanSidebarItem(syncCompact),
  };
  const removers = [
    client.addScreen({
      id: SCREEN_ID,
      title: messages.message("title"),
      Component: KanbanSurface,
    }),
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

  // Native compact viewports (< 600) show plugin entries in the header below Usage;
  // wide native viewports (iPad, tablets), desktop and web use the footer entry.
  sidebarPlacement = bindSidebarPlacement({
    platform: Platform.OS,
    width: Dimensions.get("window").width,
    isPad: Platform.OS === "ios" ? Platform.isPad : false,
    registerHeader: () => client.addSidebarHeaderItem(sidebarItem),
    registerFooter: () => client.addSidebarFooterItem(sidebarItem),
    subscribeDimensions: isNativeSidebarPlatform(Platform.OS)
      ? (onWidthChange) => {
          const subscription = Dimensions.addEventListener("change", ({ window: dimensions }) => {
            onWidthChange(dimensions.width);
          });
          return () => subscription.remove();
        }
      : undefined,
  });

  return () => {
    sidebarPlacement.dispose();
    for (const remove of removers) void remove();
  };
}
