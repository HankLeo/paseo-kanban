import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import {
  createPaseoApi,
  type HostDirectory,
  type HostSummary,
  type PaseoAgent,
  type PaseoApi,
  type PaseoClient,
  type PaseoClientConfig,
  type PaseoWorkspace,
} from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  DEFAULT_RELAY_ENDPOINT,
  buildDaemonWebSocketUrl,
  buildRelayWebSocketUrl,
  normalizeRelayProtocolVersion,
  parseConnectionUri,
  parseHostPort,
  shouldUseTlsForDefaultHostedRelay,
} from "@getpaseo/protocol/daemon-endpoints";
import { KanbanHostSchema, type KanbanHost } from "../shared/contracts";
import { findAppHost, pruneAppHost, readAppHosts, readLocalHostName } from "./app-hosts";
import { readHosts, type KanbanHostConfig } from "./hosts";
import { paseoHome } from "./paseo-home";

const TIMEOUT_MS = 8_000;
const COLLECTION_TIMEOUT_MS = 12_000;
const CACHE_MS = 30_000;
const MAX_PAGES = 50;
const MAX_CONNECTED_HOSTS = 20;
const MAX_HOST_ID_LENGTH = 80;
function hostCacheFile(): string {
  return join(paseoHome(), "plugin-data", "paseo-kanban", "snapshot.json");
}
/** Local display name: the app-registry label when mirrored, else the daemon's own label or OS hostname. */
function localHostName(daemonLabel?: string | null): string {
  return readLocalHostName() ?? (daemonLabel?.trim() || hostname());
}

let cachedServerId: { home: string; value: string | null } | null = null;
/** The local daemon's own server id, used to drop mirrored connections that loop back to it. */
function localServerId(): string | null {
  const home = paseoHome();
  if (cachedServerId?.home === home) return cachedServerId.value;
  let value: string | null = null;
  try {
    const raw = readFileSync(join(home, "server-id"), "utf8").trim();
    value = raw.length > 0 ? raw : null;
  } catch {
    value = null;
  }
  cachedServerId = { home, value };
  return value;
}
let generation = 0;
let cached: { at: number; value: KanbanSnapshot } | null = null;
let inflight: { generation: number; promise: Promise<KanbanSnapshot> } | null = null;
const clients = new Map<string, { host: string; client: KanbanRemoteClient; serverId: string | null }>();

type KanbanSnapshot = { refreshedAt: string; hosts: KanbanHost[] };
type ClientTarget = { config: PaseoClientConfig; serverId: string | null };
type CachedHost = { fingerprint: string; host: KanbanHost };
type KanbanRemoteClient = PaseoClient & Pick<DaemonClient, "getDaemonStatus">;
type DirectRemoteConfig = KanbanHostConfig & {
  source: "manual" | "app";
  expectedServerId: string | null;
};
type ConnectedHostTarget = {
  serverId: string;
  name: string;
  status: HostSummary["status"];
  error: string | null;
};

/** Same wiring as createPaseoClient, but keeps the DaemonClient reachable for status lookups. */
function createRemoteClient(config: PaseoClientConfig): KanbanRemoteClient {
  const daemonClient = new DaemonClient({ ...config, clientId: `paseo-kanban-${randomUUID()}`, clientType: "cli" });
  return {
    ...createPaseoApi(daemonClient),
    connect: () => daemonClient.connect(),
    close: () => daemonClient.close(),
    ensureConnected: () => daemonClient.ensureConnected(),
    getConnectionState: () => daemonClient.getConnectionState(),
    getDaemonStatus: (options) => daemonClient.getDaemonStatus(options),
  };
}

function readHostCache(): Map<string, CachedHost> {
  try {
    const value = JSON.parse(readFileSync(hostCacheFile(), "utf8")) as { version?: unknown; hosts?: unknown };
    if (value.version !== 1 || !value.hosts || typeof value.hosts !== "object" || Array.isArray(value.hosts)) return new Map();
    const entries: [string, CachedHost][] = [];
    for (const [id, candidate] of Object.entries(value.hosts)) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
      const record = candidate as { fingerprint?: unknown; host?: unknown };
      const parsed = KanbanHostSchema.safeParse(record.host);
      if (typeof record.fingerprint === "string" && parsed.success) {
        entries.push([id, { fingerprint: record.fingerprint, host: parsed.data }]);
      }
    }
    return new Map(entries);
  } catch {
    return new Map();
  }
}

const lastSuccessful = readHostCache();

function hostFingerprint(host?: string): string {
  return host ? createHash("sha256").update(host).digest("hex") : "local";
}

function writeHostCache(): void {
  try {
    const file = hostCacheFile();
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ version: 1, hosts: Object.fromEntries(lastSuccessful) })}\n`, { mode: 0o600 });
    renameSync(temp, file);
  } catch {
    // A cache write must never take the live board down.
  }
}

export function clientTarget(host: string): ClientTarget {
  const match = /#offer=([A-Za-z0-9_-]+)/.exec(host);
  if (match) {
    const offer = JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")) as {
      v?: unknown;
      serverId?: unknown;
      daemonPublicKeyB64?: unknown;
      relay?: { endpoint?: unknown; useTls?: unknown };
    };
    if (typeof offer.serverId !== "string" || typeof offer.daemonPublicKeyB64 !== "string") {
      throw new Error("Pairing URL has an invalid offer.");
    }
    const endpoint = typeof offer.relay?.endpoint === "string"
      ? offer.relay.endpoint
      : DEFAULT_RELAY_ENDPOINT;
    const useTls = typeof offer.relay?.useTls === "boolean"
      ? offer.relay.useTls
      : shouldUseTlsForDefaultHostedRelay(endpoint);
    return {
      serverId: offer.serverId,
      config: {
        url: buildRelayWebSocketUrl({
          endpoint,
          useTls,
          serverId: offer.serverId,
          role: "client",
          version: normalizeRelayProtocolVersion(offer.v),
        }),
        e2ee: { enabled: true, daemonPublicKeyB64: offer.daemonPublicKeyB64 },
        connectTimeoutMs: TIMEOUT_MS,
        reconnect: { enabled: true, baseDelayMs: 1_000, maxDelayMs: 30_000 },
      },
    };
  }

  if (host.startsWith("ws://") || host.startsWith("wss://")) {
    const url = new URL(host);
    const password = url.searchParams.get("password") ?? undefined;
    url.searchParams.delete("password");
    if (url.pathname === "/") url.pathname = "/ws";
    return { serverId: null, config: { url: url.toString(), password, connectTimeoutMs: TIMEOUT_MS } };
  }

  const parsed = host.startsWith("tcp://")
    ? parseConnectionUri(host)
    : { ...parseHostPort(host), useTls: false, password: undefined };
  const endpoint = parsed.isIpv6 ? `[${parsed.host}]:${parsed.port}` : `${parsed.host}:${parsed.port}`;
  return {
    serverId: null,
    config: {
      url: buildDaemonWebSocketUrl(endpoint, { useTls: parsed.useTls }),
      password: parsed.password,
      connectTimeoutMs: TIMEOUT_MS,
      reconnect: { enabled: true, baseDelayMs: 1_000, maxDelayMs: 30_000 },
    },
  };
}

export async function listAgents(paseo: PaseoApi): Promise<PaseoAgent[]> {
  const agents: PaseoAgent[] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber += 1) {
    const page = await paseo.agents.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const { agent } of page.entries) {
      if (ids.has(agent.id)) throw new Error(`Agent directory repeated '${agent.id}'.`);
      ids.add(agent.id);
      agents.push(agent);
    }
    if (!page.pageInfo.hasMore) return agents.filter((agent) => !agent.archivedAt && Boolean(agent.workspaceId));
    const next = page.pageInfo.nextCursor;
    if (!next || cursors.has(next)) throw new Error("Agent directory returned an invalid pagination cursor.");
    cursors.add(next);
    cursor = next;
  }
  throw new Error("Agent directory exceeded the pagination limit.");
}

async function listWorkspaces(paseo: PaseoApi): Promise<PaseoWorkspace[]> {
  const workspaces: PaseoWorkspace[] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber += 1) {
    const page = await paseo.workspaces.list({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
    for (const workspace of page.entries) {
      if (ids.has(workspace.id)) throw new Error(`Workspace directory repeated '${workspace.id}'.`);
      ids.add(workspace.id);
      workspaces.push(workspace);
    }
    if (!page.pageInfo.hasMore) return workspaces;
    const next = page.pageInfo.nextCursor;
    if (!next || cursors.has(next)) throw new Error("Workspace directory returned an invalid pagination cursor.");
    cursors.add(next);
    cursor = next;
  }
  throw new Error("Workspace directory exceeded the pagination limit.");
}

async function inventory(paseo: PaseoApi): Promise<{ agents: PaseoAgent[]; workspaces: PaseoWorkspace[] }> {
  const [agents, allWorkspaces] = await Promise.all([listAgents(paseo), listWorkspaces(paseo)]);
  const visibleWorkspaceIds = new Set(agents.map((agent) => agent.workspaceId).filter(Boolean));
  return { agents, workspaces: allWorkspaces.filter((workspace) => visibleWorkspaceIds.has(workspace.id)) };
}

export function withDeadline<T>(promise: Promise<T>, label: string, timeoutMs = COLLECTION_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
    void promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function inspectLocal(paseo: PaseoApi, daemonLabel?: string | null): Promise<KanbanHost> {
  const fingerprint = hostFingerprint();
  const name = localHostName(daemonLabel);
  try {
    const { agents, workspaces } = await withDeadline(inventory(paseo), "Local inventory");
    const host = { id: "local", name, serverId: null, reachable: true, error: null, agents, workspaces };
    lastSuccessful.set(host.id, { fingerprint, host });
    return host;
  } catch (cause) {
    return failedHost("local", name, cause, undefined, fingerprint);
  }
}

async function readHostDirectory(paseo: PaseoApi): Promise<HostDirectory | null> {
  if (!paseo.hosts || typeof paseo.hosts.list !== "function") return null;
  try {
    return await withDeadline(paseo.hosts.list(), "Connected hosts", TIMEOUT_MS);
  } catch {
    // Older daemons without connectedHosts or callers without daemon.read fall back to manual + mirrored hosts.
    return null;
  }
}

function tryTargetServerId(host: string): string | null {
  try {
    return clientTarget(host).serverId;
  } catch {
    return null;
  }
}

async function remoteClient(config: KanbanHostConfig): Promise<{ client: KanbanRemoteClient; serverId: string | null }> {
  const existing = clients.get(config.name);
  if (existing?.host === config.host) {
    await existing.client.connect();
    return existing;
  }
  if (existing) await existing.client.close();
  const target = clientTarget(config.host);
  const client = createRemoteClient(target.config);
  const entry = { host: config.host, client, serverId: target.serverId };
  clients.set(config.name, entry);
  await client.connect();
  if (!entry.serverId) {
    // Direct TCP targets carry no server id in the connection string; ask the daemon itself.
    // Best-effort: older daemons or permission failures leave it null.
    try {
      const status = await client.getDaemonStatus();
      entry.serverId = typeof status.serverId === "string" && status.serverId.length > 0 ? status.serverId : null;
    } catch {
      // Self-detection and remote navigation degrade, inventory still works.
    }
  }
  return entry;
}

async function withRoutedHostClient<T>(
  paseo: PaseoApi,
  serverId: string,
  label: string,
  run: (client: PaseoApi) => Promise<T>,
): Promise<T> {
  let settled = false;
  const active: { client: PaseoApi | null } = { client: null };
  const task = (async () => {
    const client = await paseo.hosts.client(serverId);
    if (settled) {
      void client.dispose().catch(() => {});
      throw new Error(`${label} timed out.`);
    }
    active.client = client;
    try {
      return await run(client);
    } finally {
      active.client = null;
      await client.dispose().catch(() => {});
    }
  })();
  try {
    const result = await withDeadline(task, label);
    settled = true;
    return result;
  } catch (cause) {
    settled = true;
    if (active.client) {
      const toDispose = active.client;
      active.client = null;
      void toDispose.dispose().catch(() => {});
    }
    throw cause;
  }
}

async function withHostApi<T>(
  paseo: PaseoApi,
  hostId: string,
  label: string,
  run: (api: PaseoApi) => Promise<T>,
): Promise<T> {
  if (hostId === "local") return withDeadline(run(paseo), label);
  const manual = readHosts().find(({ name }) => name === hostId);
  if (manual) {
    return withDeadline(
      (async () => run((await remoteClient(manual)).client))(),
      label,
    );
  }
  const directory = await readHostDirectory(paseo);
  const connected = directory?.hosts.find(
    (entry) => entry.enabled && entry.serverId === hostId && entry.serverId !== directory.self.serverId,
  );
  if (connected?.serverId) {
    return withRoutedHostClient(paseo, connected.serverId, label, run);
  }
  const appRecord = findAppHost(hostId);
  if (!appRecord) throw new Error(`Unknown kanban host '${hostId}'.`);
  return withDeadline(
    (async () => run((await remoteClient({ name: appRecord.name, host: appRecord.host })).client))(),
    label,
  );
}

/**
 * Plan remote host collection across three sources:
 * 1. Manual hosts (hosts.json) — always win on name or serverId collision.
 * 2. Daemon connected hosts (paseo.hosts) — authoritative daemon-managed links, deduplicated by serverId.
 * 3. App-mirrored hosts (app-hosts.json) — fills daemons known only to a client app registry.
 */
function planRemotes(
  directory: HostDirectory | null,
  self: string | null,
): { manual: DirectRemoteConfig[]; connected: ConnectedHostTarget[]; mirrored: DirectRemoteConfig[] } {
  const manualConfigs = readHosts();
  const manualNames = new Set(manualConfigs.map(({ name }) => name));
  const manualKnownServerIds = new Set<string>();
  const manual: DirectRemoteConfig[] = manualConfigs.map((config) => {
    const knownServerId = clients.get(config.name)?.serverId ?? tryTargetServerId(config.host);
    if (knownServerId) manualKnownServerIds.add(knownServerId);
    return { ...config, source: "manual", expectedServerId: knownServerId };
  });

  const connectedByServerId = new Map<string, ConnectedHostTarget>();
  for (const entry of directory?.hosts ?? []) {
    if (!entry.enabled || !entry.serverId) continue;
    const serverId = entry.serverId;
    if (serverId === "local" || serverId.length > MAX_HOST_ID_LENGTH) continue;
    if (self && serverId === self) continue;
    if (manualNames.has(serverId) || manualKnownServerIds.has(serverId)) continue;
    const existing = connectedByServerId.get(serverId);
    if (existing && existing.status === "online") continue;
    if (!existing && connectedByServerId.size >= MAX_CONNECTED_HOSTS) continue;
    connectedByServerId.set(serverId, {
      serverId,
      name: entry.label?.trim() || serverId,
      status: entry.status,
      error: entry.error?.message ?? null,
    });
  }
  const connected = [...connectedByServerId.values()];

  const mirrored: DirectRemoteConfig[] = [];
  for (const record of readAppHosts()) {
    if (manualNames.has(record.name)) continue;
    if (self && record.serverId === self) continue;
    if (manualKnownServerIds.has(record.serverId)) continue;
    if (connectedByServerId.has(record.serverId) || connectedByServerId.has(record.name)) continue;
    mirrored.push({
      name: record.name,
      host: record.host,
      source: "app",
      expectedServerId: record.serverId,
    });
  }

  return { manual, connected, mirrored };
}

export async function updateWorkspaceTitle(paseo: PaseoApi, hostId: string, workspaceId: string, title: string | null) {
  return withHostApi(paseo, hostId, `${hostId} title update`, (target) =>
    target.workspaces.ref(workspaceId).setTitle(title),
  );
}

export async function archiveWorkspace(paseo: PaseoApi, hostId: string, workspaceId: string): Promise<{ archivedAt: string }> {
  const result = await withHostApi(paseo, hostId, `${hostId} archive`, (target) =>
    target.workspaces.archive(workspaceId),
  );
  if (result.error || !result.archivedAt) throw new Error(result.error || "Workspace archive failed.");
  const cachedHost = lastSuccessful.get(hostId);
  if (cachedHost) {
    cachedHost.host.workspaces = cachedHost.host.workspaces.map((workspace) =>
      workspace.id === workspaceId ? { ...workspace, archivingAt: result.archivedAt } : workspace,
    );
    writeHostCache();
  }
  return { archivedAt: result.archivedAt };
}

export async function archiveAgent(paseo: PaseoApi, hostId: string, agentId: string): Promise<{ archivedAt: string }> {
  const result = await withHostApi(paseo, hostId, `${hostId} agent archive`, (target) =>
    target.agents.ref(agentId).archive(),
  );
  const cachedHost = lastSuccessful.get(hostId);
  if (cachedHost) {
    cachedHost.host.agents = cachedHost.host.agents.filter((agent) => agent.id !== agentId);
    writeHostCache();
  }
  return result;
}

async function inspectConnectedHost(paseo: PaseoApi, target: ConnectedHostTarget): Promise<KanbanHost> {
  const fingerprint = hostFingerprint(`connected:${target.serverId}`);
  if (target.status !== "online") {
    const message = target.error || `Host is ${target.status}.`;
    return failedHost(target.serverId, target.name, new Error(message), undefined, fingerprint, target.serverId);
  }
  try {
    const { agents, workspaces } = await withRoutedHostClient(
      paseo,
      target.serverId,
      `${target.name} inventory`,
      inventory,
    );
    const host: KanbanHost = {
      id: target.serverId,
      name: target.name,
      serverId: target.serverId,
      reachable: true,
      error: null,
      agents,
      workspaces,
    };
    lastSuccessful.set(host.id, { fingerprint, host });
    return host;
  } catch (cause) {
    return failedHost(target.serverId, target.name, cause, undefined, fingerprint, target.serverId);
  }
}

async function inspectRemote(config: DirectRemoteConfig, self: string | null): Promise<KanbanHost | null> {
  const fingerprint = hostFingerprint(config.host);
  try {
    const result = await withDeadline((async () => {
      const entry = await remoteClient(config);
      if (self && entry.serverId === self) {
        return { selfLoop: true as const, entry };
      }
      const { agents, workspaces } = await inventory(entry.client);
      return { selfLoop: false as const, entry, agents, workspaces };
    })(), `${config.name} inventory`);
    if (result.selfLoop) {
      // The app registry mirrored a loopback endpoint (e.g. localhost:6767) that resolves to
      // this daemon: drop the duplicate instead of listing the local sessions twice.
      clients.delete(config.name);
      void result.entry.client.close();
      lastSuccessful.delete(config.name);
      // Prune poisoned loopback mirror records whose expected serverId differs from self so
      // we do not keep reconnecting to localhost on every refresh.
      if (config.source === "app" && config.expectedServerId && config.expectedServerId !== self) {
        pruneAppHost(config.expectedServerId, config.host);
      }
      return null;
    }
    const host: KanbanHost = {
      id: config.name,
      name: config.name,
      // App-mirrored hosts carry the registry serverId even for direct TCP connections,
      // which enables native `paseo agent open --server` navigation for them.
      serverId: result.entry.serverId ?? config.expectedServerId ?? null,
      reachable: true,
      error: null,
      agents: result.agents,
      workspaces: result.workspaces,
    };
    lastSuccessful.set(host.id, { fingerprint, host });
    return host;
  } catch (cause) {
    const entry = clients.get(config.name);
    if (entry) {
      clients.delete(config.name);
      void entry.client.close();
    }
    return failedHost(config.name, config.name, cause, config.host, fingerprint, config.expectedServerId);
  }
}

export function offlineHost(
  id: string,
  name: string,
  error: string,
  previous?: KanbanHost,
  serverId: string | null = null,
): KanbanHost {
  return previous
    ? { ...previous, id, name, serverId: previous.serverId ?? serverId, reachable: false, error }
    : { id, name, serverId, reachable: false, error, agents: [], workspaces: [] };
}

function failedHost(
  id: string,
  name: string,
  cause: unknown,
  secret: string | undefined,
  fingerprint: string,
  serverId: string | null = null,
): KanbanHost {
  const message = cause instanceof Error ? cause.message : String(cause);
  const error = (secret ? message.replaceAll(secret, "<host>") : message).slice(0, 400);
  const cachedHost = lastSuccessful.get(id);
  return offlineHost(id, name, error, cachedHost?.fingerprint === fingerprint ? cachedHost.host : undefined, serverId);
}

async function closeRemovedClients(directNames: ReadonlySet<string>, activeHostIds: ReadonlySet<string>): Promise<void> {
  await Promise.all([...clients.entries()].map(async ([name, entry]) => {
    if (directNames.has(name)) return;
    clients.delete(name);
    await entry.client.close();
  }));
  for (const id of lastSuccessful.keys()) {
    if (id !== "local" && !activeHostIds.has(id)) lastSuccessful.delete(id);
  }
}

export function invalidateSnapshot(): void {
  generation += 1;
  cached = null;
}

export function getSnapshot(paseo: PaseoApi, refresh = false): Promise<KanbanSnapshot> {
  if (!refresh && cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
  if (inflight?.generation === generation) return inflight.promise;

  const startedAtGeneration = generation;
  const promise = (async () => {
    const directory = await readHostDirectory(paseo);
    const self = directory?.self.serverId ?? localServerId();
    const { manual, connected, mirrored } = planRemotes(directory, self);
    const directNames = new Set([...manual, ...mirrored].map(({ name }) => name));
    const activeHostIds = new Set([...directNames, ...connected.map(({ serverId }) => serverId)]);
    await closeRemovedClients(directNames, activeHostIds);
    // ponytail: bounded remote fanout; add a worker pool if larger fleets become real.
    const rawHosts = (
      await Promise.all([
        inspectLocal(paseo, directory?.self.label ?? null),
        ...manual.map((config) => inspectRemote(config, self)),
        ...connected.map((target) => inspectConnectedHost(paseo, target)),
        ...mirrored.map((config) => inspectRemote(config, self)),
      ])
    ).filter((host): host is KanbanHost => host !== null);
    const seenServerIds = new Set<string>(self ? [self] : []);
    const hosts: KanbanHost[] = [];
    for (const host of rawHosts) {
      if (host.id !== "local" && host.serverId && seenServerIds.has(host.serverId)) continue;
      if (host.serverId) seenServerIds.add(host.serverId);
      hosts.push(host);
    }
    writeHostCache();
    const value = { refreshedAt: new Date().toISOString(), hosts };
    if (generation === startedAtGeneration) cached = { at: Date.now(), value };
    return value;
  })();
  inflight = { generation: startedAtGeneration, promise };
  const clear = () => {
    if (inflight?.promise === promise) inflight = null;
  };
  void promise.then(clear, clear);
  return promise;
}

export async function closeKanbanClients(): Promise<void> {
  const active = [...clients.values()];
  clients.clear();
  await Promise.all(active.map(({ client }) => client.close()));
}
