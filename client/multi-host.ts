import type { PaseoApi, PaseoAgentPermissionResponse } from "@getpaseo/client";
import { getPaseoClient, type PluginHostSummary } from "@getpaseo/plugin/client";
import type { KanbanHost } from "../shared/contracts";

export type ClientResolver = (serverId: string) => Pick<PaseoApi, "workspaces" | "agents">;

export class ArchiveBlockedError extends Error {
  readonly warnings: readonly { code?: string; message: string }[];

  constructor(warnings: readonly { code?: string; message: string }[], message?: string | null) {
    super(message || "Workspace archive was blocked");
    this.name = "ArchiveBlockedError";
    this.warnings = warnings;
  }
}

export function emptyHost(host: PluginHostSummary): KanbanHost {
  return {
    id: host.serverId, serverId: host.serverId, name: host.label || host.serverId,
    reachable: false, error: null, workspaces: [], agents: [],
  };
}

async function listPages<T>(
  fetchPage: (cursor?: string) => Promise<{ entries: T[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>,
  expired: () => boolean,
): Promise<T[]> {
  const entries: T[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (expired()) throw new Error("Host request timed out");
    const page = await fetchPage(cursor);
    entries.push(...page.entries);
    if (!page.pageInfo.hasMore) return entries;
    const next = page.pageInfo.nextCursor;
    if (!next || cursors.has(next)) throw new Error("Invalid host pagination cursor");
    cursors.add(next);
    cursor = next;
  } while (!expired());
  throw new Error("Host request timed out");
}

/** Borrow app clients without opening, disposing, or persisting any connections. */
export async function fetchHost(
  host: PluginHostSummary,
  resolveClient: ClientResolver = getPaseoClient,
  timeoutMs = 8_000,
): Promise<KanbanHost> {
  const result = emptyHost(host);
  if (host.status !== "online") return result;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const client = resolveClient(host.serverId);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new Error("Host request timed out"));
      }, timeoutMs);
    });
    const [workspaces, agentEntries] = await Promise.race([
      Promise.all([
        listPages((cursor) => client.workspaces.list({ includeBackground: true, page: { limit: 200, cursor } }), () => expired),
        listPages((cursor) => client.agents.list({ includeBackground: true, filter: { includeArchived: false }, page: { limit: 200, cursor } }), () => expired),
      ]),
      timeout,
    ]);
    return {
      ...result, reachable: true,
      workspaces: workspaces.filter((workspace) => !workspace.archivingAt),
      agents: agentEntries.map(({ agent }) => agent).filter((agent) => !agent.archivedAt),
    };
  } catch (cause) {
    expired = true;
    return { ...result, error: cause instanceof Error ? cause.message : String(cause) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function fetchMultiHost(
  hosts: readonly PluginHostSummary[],
  resolveClient: ClientResolver = getPaseoClient,
  timeoutMs = 8_000,
): Promise<KanbanHost[]> {
  return Promise.all(hosts.map((host) => fetchHost(host, resolveClient, timeoutMs)));
}

export function createHostActions(resolveClient: ClientResolver = getPaseoClient) {
  return {
    async archiveWorkspace(serverId: string, workspaceId: string) {
      const result = await resolveClient(serverId).workspaces.ref(workspaceId).archive();
      if (!result.archivedAt) throw new ArchiveBlockedError(result.warnings ?? [], result.error);
      return result;
    },
    renameWorkspace: (serverId: string, workspaceId: string, title: string | null) =>
      resolveClient(serverId).workspaces.ref(workspaceId).setTitle(title),
    archiveAgent: (serverId: string, agentId: string) =>
      resolveClient(serverId).agents.ref(agentId).archive(),
    setAgentUnread: (serverId: string, agentId: string, unreadAt: string | null) =>
      resolveClient(serverId).agents.ref(agentId).setMetadata({ "paseoKanban.unreadAt": unreadAt }),
    respondToPermission: (serverId: string, agentId: string, requestId: string, response: PaseoAgentPermissionResponse) =>
      resolveClient(serverId).agents.ref(agentId).respondToPermission({ requestId, response }),
  };
}

export const { archiveWorkspace, renameWorkspace, archiveAgent, setAgentUnread, respondToPermission } = createHostActions();
