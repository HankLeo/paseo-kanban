/**
 * Web-only bridge to the Paseo app's own host registry. The app persists it through AsyncStorage,
 * which on web and the Electron renderer is plain browser storage; native builds get a no-op.
 * Everything here is best-effort: any schema drift or storage failure degrades to null and the
 * board skips mirroring instead of sending an empty mirror that could wipe a desktop partition.
 */
import { Platform } from "react-native";
import { readMirrorPayload, type AppHostMirrorPayload } from "./app-host-mirror";

export type { AppHostMirrorPayload, AppHostSyncEntry } from "./app-host-mirror";

declare const localStorage: {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
} | undefined;

export function readAppHostMirror(targetServerId?: string): AppHostMirrorPayload | null {
  return readMirrorPayload({
    platform: Platform.OS,
    targetServerId,
    // Access the global lazily inside the getter so a SecurityError thrown by its property
    // access is caught by readMirrorPayload's try/catch.
    getStorage: () => (typeof localStorage === "undefined" ? undefined : localStorage),
  });
}
