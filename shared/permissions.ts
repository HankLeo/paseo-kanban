import type { AgentPermissionRequest, AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import type { KanbanHost } from "./contracts";
import { getParentAgentId, parseTime, providerLabel, shortenName } from "./model";

export interface PendingPermission {
  hostId: string;
  hostName: string;
  agentId: string;
  agentTitle: string;
  parentAgentId: string | null;
  profileId: string | null;
  request: AgentPermissionRequest;
  summary: string;
  mode: "direct" | "open-only";
  dangerous: boolean;
  attentionTimestampMs: number | null;
}

const DANGEROUS_PATTERNS = [
  /\bgit\b[^\n;&|]*\bpush\b/i,
  /\brm\b[^\n;&|]*(?:-[a-z]*[rf][a-z]*\b|--recursive\b|--force\b)/i,
  /\bgit\b[^\n;&|]*\breset\b[^\n;&|]*--hard\b/i,
  /\bgit\b[^\n;&|]*\bclean\b[^\n;&|]*-[a-z]*f/i,
  /\bsudo\s/i,
  /\bchmod\b[^\n;&|]*\b(?:0?777|a\+rwx)\b/i,
  /\b(?:drop\s+(?:table|database)|truncate\s)/i,
  /--force(?:-with-lease)?\b|\bforce\b/i,
  /\b(?:curl|wget)\b[^\n;&|]*\|\s*(?:sudo\s+)?(?:\/(?:[\w.-]+\/)*)?(?:sh|bash|zsh|python3?|node)\b/i,
  /\bfind\b[^\n;&|]*\s-delete\b/i,
  /\brsync\b[^\n;&|]*--delete\b/i,
  /\bgit\b[^\n;&|]*\b(?:restore|checkout)\b[^\n;&|]*(?:\s--(?:\s|$)|\s-[fF]\b|\s\.(?:\s|$))/i,
  /\bgit\b[^\n;&|]*\bbranch\b[^\n;&|]*\s-[a-zA-Z]*D[a-zA-Z]*\b/,
  /\bgit\b[^\n;&|]*\bstash\s+(?:drop|clear)\b/i,
  /\bdd\s+|\bmkfs(?:\.[\w-]+)?\b/i,
  /\bkubectl\b[^\n;&|]*\bdelete\b/i,
  /\bterraform\b[^\n;&|]*\bdestroy\b/i,
];

export function isDangerousPermission(request: AgentPermissionRequest): boolean {
  // Inspect the complete payload, never just the truncated display summary.
  let input = "";
  try { input = JSON.stringify({ input: request.input, detail: request.detail }) ?? ""; } catch { return true; }
  const text = [request.name, request.title, request.description, ...Object.values(request.input ?? {}).filter((value) => typeof value === "string"), input.replace(/\\[nrt]/g, " ")].join(" ");
  return Boolean(request.actions?.some((action) => action.behavior === "allow" && action.variant === "danger")) || DANGEROUS_PATTERNS.some((pattern) => pattern.test(text));
}

export function permissionSummary(request: AgentPermissionRequest): string {
  const input = request.input;
  const candidates = [input?.command, input?.cmd, input?.file_path, input?.path, request.description, request.title, request.name];
  const summary = candidates.find((value): value is string => typeof value === "string" && value.trim().length > 0);
  return shortenName(summary || request.name, 160);
}

/** Ambiguous provider actions need the original conversation UI to choose intent. */
export function permissionResponse(
  request: AgentPermissionRequest,
  behavior: "allow" | "deny",
): AgentPermissionResponse | null {
  if (request.kind === "question") return null;
  if (behavior === "allow" && (request.kind !== "tool" || isDangerousPermission(request))) return null;
  const actions = request.actions?.filter((action) => action.behavior === behavior) ?? [];
  if (behavior === "allow" && request.actions?.length && actions.length !== 1) return null;
  return { behavior, ...(actions.length === 1 ? { selectedActionId: actions[0].id } : {}) };
}

/** Uses unfiltered host agents, including workers hidden by the board's visibility filters. */
export function collectPendingPermissions(hosts: readonly KanbanHost[]): PendingPermission[] {
  const items: PendingPermission[] = [];
  for (const host of hosts) {
    if (!host.reachable) continue;
    for (const agent of host.agents) {
      if (agent.archivedAt) continue;
      for (const request of agent.pendingPermissions ?? []) {
        const profile = agent.labels?.["profile-dispatch.profile"];
        const dangerous = isDangerousPermission(request);
        items.push({
          hostId: host.serverId, hostName: host.name, agentId: agent.id,
          agentTitle: agent.title?.trim() || providerLabel(agent.provider),
          parentAgentId: getParentAgentId(agent),
          profileId: typeof profile === "string" && profile.trim() ? profile.trim() : null,
          request, summary: permissionSummary(request), dangerous,
          mode: permissionResponse(request, "allow") ? "direct" : "open-only",
          attentionTimestampMs: parseTime(agent.attentionTimestamp) || null,
        });
      }
    }
  }
  // Dangerous requests and free-form questions share the urgent tier. Within
  // each tier show the longest wait first; stable ties retain host/agent order.
  return items.sort((a, b) => {
    const urgentA = a.dangerous || a.request.kind === "question";
    const urgentB = b.dangerous || b.request.kind === "question";
    if (urgentA !== urgentB) return urgentA ? -1 : 1;
    const timeA = a.attentionTimestampMs ?? Infinity;
    const timeB = b.attentionTimestampMs ?? Infinity;
    return timeA === timeB ? 0 : timeA - timeB;
  });
}
