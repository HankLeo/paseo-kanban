import type { PluginServerContext } from "@getpaseo/plugin/server";
import { boardPreferences } from "./shared/preferences";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(boardPreferences);
  return () => {};
}
