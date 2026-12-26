import type { AppHostConnection } from "../shared/contracts";

/**
 * Pure reader for the Paseo app's host registry. Platform and storage access are injected so
 * this module stays usable from pure Node tests and never touches DOM globals itself.
 *
 * A null result means the registry cannot be trusted (unsupported platform, unavailable or
 * throwing storage, missing key, or corrupt payload) and callers must skip `syncHosts`.
 * A valid JSON array (including `[]`) produces a payload so desktop users who remove every
 * host still clear their own partition.
 */

export interface AppHostMirrorStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AppHostSyncEntry {
  serverId: string;
  label?: string;
  connection?: AppHostConnection;
}

export interface AppHostMirrorPayload {
  appId: string;
  hosts: AppHostSyncEntry[];
}

export interface ReadMirrorPayloadInput {
  readonly platform: string;
  readonly getStorage: () => AppHostMirrorStorage | undefined;
  /** Server ID of the daemon hosting the board; loopback entries are forwarded only when the app reaches it locally. */
  readonly targetServerId?: string;
}

const REGISTRY_STORAGE_KEY = "@paseo:daemon-registry";
const APP_INSTANCE_STORAGE_KEY = "@paseo:kanban:app-instance";
const APP_INSTANCE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_HOSTS = 20;

function readString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

function isLoopbackEndpoint(endpoint: string): boolean {
  const host = (endpoint.startsWith("[") ? endpoint.slice(1).split("]")[0] : endpoint.split(":")[0])?.toLowerCase() ?? "";
  return host === "localhost" || host === "::1" || host.startsWith("127.");
}

function isLocalProfile(profile: Record<string, unknown>): boolean {
  const connections = Array.isArray(profile.connections) ? profile.connections : [];
  for (const candidate of connections) {
    if (!candidate || typeof candidate !== "object") continue;
    const connection = candidate as Record<string, unknown>;
    if (connection.type === "directSocket" || connection.type === "directPipe") return true;
    if (connection.type === "directTcp") {
      const endpoint = readString(connection.endpoint, 500);
      if (endpoint && isLoopbackEndpoint(endpoint)) return true;
    }
  }
  return false;
}

/**
 * Pick the connection most likely to work from the daemon hosting the plugin, not from the
 * machine the app runs on: routable direct TCP first, then relay, with loopback TCP last
 * (loopback only helps when app and daemon share a machine).
 */
function readConnection(profile: Record<string, unknown>, allowLoopback: boolean): AppHostConnection | null {
  const connections = Array.isArray(profile.connections) ? profile.connections : [];
  const preferredId = readString(profile.preferredConnectionId, 200);
  const candidates = preferredId
    ? [...connections].sort((a, b) => {
        const aId = (a as Record<string, unknown>).id;
        const bId = (b as Record<string, unknown>).id;
        return (aId === preferredId ? -1 : 0) - (bId === preferredId ? -1 : 0);
      })
    : connections;
  const usable: AppHostConnection[] = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const connection = candidate as Record<string, unknown>;
    if (connection.type === "directTcp") {
      const endpoint = readString(connection.endpoint, 500);
      if (!endpoint) continue;
      const password = readString(connection.password, 500);
      usable.push({
        type: "directTcp",
        endpoint,
        ...(typeof connection.useTls === "boolean" ? { useTls: connection.useTls } : {}),
        ...(password ? { password } : {}),
      });
      continue;
    }
    if (connection.type === "relay") {
      const relayEndpoint = readString(connection.relayEndpoint, 500);
      const daemonPublicKeyB64 = readString(connection.daemonPublicKeyB64, 500);
      if (!relayEndpoint || !daemonPublicKeyB64) continue;
      usable.push({
        type: "relay",
        relayEndpoint,
        ...(typeof connection.useTls === "boolean" ? { useTls: connection.useTls } : {}),
        daemonPublicKeyB64,
      });
    }
    // remoteSsh / directSocket / directPipe connections are tunneled by the app itself;
    // the plugin cannot reproduce them daemon-side, so those hosts are skipped.
  }
  const routableTcp = usable.find((connection) => connection.type === "directTcp" && !isLoopbackEndpoint(connection.endpoint));
  const relay = usable.find((connection) => connection.type === "relay");
  return routableTcp ?? relay ?? (allowLoopback ? usable[0] ?? null : null);
}

/**
 * Stable id for this app instance (per browser profile / desktop renderer storage). The server
 * partitions the mirrored host registry by this id so two machines' apps mirroring into the same
 * daemon coexist instead of overwriting each other's hosts.
 */
function resolveAppInstanceId(storage: AppHostMirrorStorage): string {
  const existing = storage.getItem(APP_INSTANCE_STORAGE_KEY);
  if (existing !== null && APP_INSTANCE_ID_PATTERN.test(existing)) return existing;
  const id = `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  storage.setItem(APP_INSTANCE_STORAGE_KEY, id);
  return id;
}

export function readMirrorPayload(input: ReadMirrorPayloadInput): AppHostMirrorPayload | null {
  if (input.platform !== "web") return null;
  try {
    const storage = input.getStorage();
    if (!storage) return null;
    const raw = storage.getItem(REGISTRY_STORAGE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    let allowLoopback = true;
    if (input.targetServerId) {
      const target = parsed.find(
        (profile): profile is Record<string, unknown> =>
          Boolean(profile) &&
          typeof profile === "object" &&
          readString((profile as Record<string, unknown>).serverId, 200) === input.targetServerId,
      );
      allowLoopback = target ? isLocalProfile(target) : false;
    }
    const hosts: AppHostSyncEntry[] = [];
    for (const profile of parsed) {
      if (!profile || typeof profile !== "object") continue;
      const record = profile as Record<string, unknown>;
      const serverId = readString(record.serverId, 200);
      if (!serverId) continue;
      // Entries without a reproducible connection are still forwarded: the server ignores them
      // for remote inventory but uses the local one for its display name.
      const connection = readConnection(record, allowLoopback) ?? undefined;
      const label = readString(record.label, 200);
      hosts.push({ serverId, ...(label ? { label } : {}), ...(connection ? { connection } : {}) });
      if (hosts.length >= MAX_HOSTS) break;
    }
    // A non-empty registry whose entries are all unusable usually means schema drift or a
    // corrupt payload; skip syncing instead of clearing this app's partition as if it were [].
    if (parsed.length > 0 && hosts.length === 0) return null;
    const appId = resolveAppInstanceId(storage);
    return { appId, hosts };
  } catch {
    return null;
  }
}
