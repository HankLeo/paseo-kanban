import type { PaseoAgent, PaseoWorkspace } from "@getpaseo/client";
import {
  AGENT_ACTIVITY_RANK,
  type AgentActivity,
  type DashPullRequest,
  deriveAgentActivity,
  getParentAgentId,
  getParentServerId,
  isWorkspaceRootAgent,
  parseTime,
  providerLabel,
  shortenName,
  toDashPullRequest,
  workspaceDisplayName,
} from "./model";

/**
 * Session-granularity board model. A card is a root agent session; subagent sessions nest inside
 * their parent's card. Everything here is pure so both runtimes and tests can import it.
 */

export interface SessionChild {
  id: string;
  title: string;
  shortName: string;
  activity: AgentActivity;
  starting: boolean;
  lastActivityAtMs: number;
  profileId: string | null;
  provider: string;
  model: string | null;
  modelFamily: string | null;
  createdAtMs: number;
  pendingPermissionCount: number;
  planSummary: PlanSummary | null;
}

export interface SessionCard {
  id: string;
  title: string;
  shortName: string;
  provider: string;
  providerName: string;
  model: string | null;
  activity: AgentActivity;
  /** True while the provider session is still starting; rendered as working. */
  starting: boolean;
  /** Epoch milliseconds; 0 when the daemon did not report the field. */
  createdAtMs: number;
  lastActivityAtMs: number;
  workspaceId: string;
  workspaceName: string;
  projectId: string;
  projectName: string;
  branch: string | null;
  pullRequest: DashPullRequest | null;
  workspaceLabels: readonly string[];
  /** Parent agent id from Paseo's `paseo.parent-agent-id` label; null for root sessions. */
  parentAgentId: string | null;
  /** Parent daemon server id from `paseo.parent-server-id`; null means same host or unset. */
  parentServerId: string | null;
  /** True when the session has a parent label, i.e. it is a subagent session. */
  hasParent: boolean;
  /** Subagent sessions owned by this session, most important first. */
  children: readonly SessionChild[];
  /** ISO timestamp of an active plugin-owned unread mark, or null. */
  unreadMarkedAt: string | null;
  planSummary: PlanSummary | null;
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export interface PlanSummary {
  title: string;
  total: number;
  done: number;
  ready: number;
  running: number;
  failed: number;
  openBlocking: number;
  updatedAt: string;
}

/** Metadata belongs to another plugin: reject malformed or inconsistent summaries. */
export function parsePlanSummary(value: unknown): PlanSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (typeof data.title !== "string" || !data.title.trim()) return null;
  if (typeof data.updatedAt !== "string" || !ISO_TIMESTAMP.test(data.updatedAt) || !Number.isFinite(Date.parse(data.updatedAt))) return null;
  const counts = ["total", "done", "ready", "running", "failed", "openBlocking"] as const;
  for (const key of counts) {
    if (!Number.isSafeInteger(data[key]) || (data[key] as number) < 0) return null;
  }
  const { total, done, ready, running, failed, openBlocking } = data as unknown as PlanSummary;
  if (done + ready + running + failed > total) return null;
  return { title: data.title.trim(), total, done, ready, running, failed, openBlocking, updatedAt: data.updatedAt };
}

export function modelFamily(model: string | null | undefined, provider: string): string | null {
  const name = (model || "").toLowerCase();
  if (/deepseek/.test(name)) return "DeepSeek";
  if (/glm/.test(name)) return "GLM";
  if (/kimi/.test(name)) return "Kimi";
  if (/gemini/.test(name)) return "Gemini";
  if (/claude|sonnet|opus|haiku/.test(name)) return "Claude";
  if (/gpt|codex|(?:^|[/])o[1-9](?:-|$)/.test(name)) return "GPT";
  if (provider === "claude") return "Claude";
  if (provider === "codex") return "GPT";
  if (provider === "gemini") return "Gemini";
  return model || null;
}

export interface HostCards<Host = unknown> {
  host: Host;
  cards: readonly SessionCard[];
}

/**
 * A plugin-owned unread mark promotes an idle session to unread until the user opens it, or
 * until the session produces newer activity, at which point the real state supersedes it.
 */
export function isUnreadMarkActive(
  markedAt: string | undefined,
  agentActivityAtMs: number,
): boolean {
  if (!markedAt || !ISO_TIMESTAMP.test(markedAt)) return false;
  const marked = parseTime(markedAt);
  return marked > 0 && marked >= agentActivityAtMs;
}

const CHILD_ROLLUP_ACTIVITIES = new Set<AgentActivity>(["waiting", "failing", "working"]);
const CHILD_ROLLUP_PRIORITY: Record<AgentActivity, number> = {
  waiting: 0,
  failing: 1,
  working: 2,
  unread: 3,
  idle: 4,
};

function toSessionChild(agent: PaseoAgent, workspace: PaseoWorkspace | undefined): SessionChild {
  const title = agent.title?.trim() || providerLabel(agent.provider);
  return {
    id: agent.id,
    title,
    shortName: shortenName(title),
    activity: deriveAgentActivity(agent),
    starting: agent.status === "initializing",
    profileId: agent.labels?.["profile-dispatch.profile"]?.trim() || null,
    provider: agent.provider,
    model: agent.model ?? null,
    modelFamily: modelFamily(agent.model, agent.provider),
    createdAtMs: parseTime(agent.createdAt),
    pendingPermissionCount: agent.pendingPermissions?.length ?? 0,
    lastActivityAtMs: Math.max(parseTime(agent.updatedAt), parseTime(agent.attentionTimestamp)),
    planSummary: parsePlanSummary(workspace?.metadata?.["profileDispatch.planSummary"]),
  };
}

function compareCards(a: SessionCard, b: SessionCard): number {
  const rank = AGENT_ACTIVITY_RANK[a.activity] - AGENT_ACTIVITY_RANK[b.activity];
  if (rank !== 0) return rank;
  if (a.lastActivityAtMs !== b.lastActivityAtMs) return b.lastActivityAtMs - a.lastActivityAtMs;
  return a.id.localeCompare(b.id);
}

export function buildSessionCards(input: {
  workspaces: Iterable<PaseoWorkspace>;
  agents: Iterable<PaseoAgent>;
  serverId?: string;
}): SessionCard[] {
  const workspacesById = new Map<string, PaseoWorkspace>();
  for (const workspace of input.workspaces) {
    if (workspace.archivingAt) continue;
    workspacesById.set(workspace.id, workspace);
  }

  const agentsById = new Map<string, PaseoAgent>();
  for (const agent of input.agents) {
    if (agent.archivedAt || !agent.workspaceId) continue;
    if (!workspacesById.has(agent.workspaceId)) continue;
    agentsById.set(agent.id, agent);
  }

  const childrenByParent = new Map<string, SessionChild[]>();
  for (const agent of agentsById.values()) {
    const parentId = getParentAgentId(agent);
    const parentServerId = getParentServerId(agent);
    if (parentServerId && input.serverId && parentServerId !== input.serverId) continue;
    if (!parentId || !agentsById.has(parentId) || parentId === agent.id) continue;
    const list = childrenByParent.get(parentId) ?? [];
    list.push(toSessionChild(agent, workspacesById.get(agent.workspaceId as string)));
    childrenByParent.set(parentId, list);
  }

  const cards: SessionCard[] = [];
  for (const agent of agentsById.values()) {
    const parentHost = getParentServerId(agent);
    const remoteParent = Boolean(parentHost && input.serverId && parentHost !== input.serverId);
    if (!remoteParent && !isWorkspaceRootAgent(agent, agentsById)) continue;
    const workspace = workspacesById.get(agent.workspaceId as string);
    if (!workspace) continue;
    let lastActivityAtMs = Math.max(
      parseTime(agent.updatedAt),
      parseTime(agent.attentionTimestamp),
    );
    const metadataMark = agent.metadata?.["paseoKanban.unreadAt"];
    const mark = typeof metadataMark === "string" ? metadataMark : undefined;
    // Metadata writes advance updatedAt themselves. Only semantic attention
    // activity can supersede a mark; otherwise a successful write erases itself.
    const marked = isUnreadMarkActive(mark, parseTime(agent.attentionTimestamp));
    const parentAgentId = getParentAgentId(agent);
    const parentServerId = getParentServerId(agent);
    let activity = deriveAgentActivity(agent);
    let unreadMarkedAt: string | null = null;
    if (activity === "idle" && marked && mark) {
      activity = "unread";
      unreadMarkedAt = mark;
    }
    const title = agent.title?.trim() || providerLabel(agent.provider);
    const children = (childrenByParent.get(agent.id) ?? []).sort((a, b) => {
      const rank = AGENT_ACTIVITY_RANK[a.activity] - AGENT_ACTIVITY_RANK[b.activity];
      return rank !== 0 ? rank : b.lastActivityAtMs - a.lastActivityAtMs;
    });
    // Roll up active child worker urgency (waiting > failing > working > unread > idle) so a
    // parent waiting on background workers sits in Working/Failed/Waiting instead of Finished.
    for (const child of children) {
      if (CHILD_ROLLUP_ACTIVITIES.has(child.activity)) {
        if (CHILD_ROLLUP_PRIORITY[child.activity] < CHILD_ROLLUP_PRIORITY[activity]) {
          activity = child.activity;
        }
        if (child.lastActivityAtMs > lastActivityAtMs) {
          lastActivityAtMs = child.lastActivityAtMs;
        }
      }
    }
    const ownPlan = parsePlanSummary(workspace.metadata?.["profileDispatch.planSummary"]);
    const childPlan =
      children.find((child) => CHILD_ROLLUP_ACTIVITIES.has(child.activity) && child.planSummary)?.planSummary ??
      children.find((child) => child.planSummary)?.planSummary ??
      null;
    cards.push({
      id: agent.id,
      title,
      shortName: shortenName(title),
      provider: agent.provider,
      providerName: providerLabel(agent.provider),
      model: agent.model ?? null,
      activity,
      starting: agent.status === "initializing",
      createdAtMs: parseTime(agent.createdAt),
      lastActivityAtMs,
      workspaceId: workspace.id,
      workspaceName: workspaceDisplayName(workspace, [title]),
      projectId: workspace.projectId ?? workspace.id,
      projectName: workspace.projectDisplayName ?? workspace.name,
      branch: normalizeBranch(workspace.gitRuntime?.currentBranch),
      pullRequest: toDashPullRequest(workspace),
      workspaceLabels: workspace.labels ?? [],
      parentAgentId,
      parentServerId,
      hasParent: parentAgentId !== null,
      children,
      unreadMarkedAt,
      planSummary: ownPlan ?? childPlan,
    });
  }
  return cards.sort(compareCards);
}

export interface SessionCardFilterOptions {
  /** Hide standalone subagent cards; keep topology data on their parents. */
  hideSubagents?: boolean;
}

/**
 * Applies board visibility filters to built cards. A subagent session either nests under its
 * parent card or, when the parent is absent or in another workspace, appears as a standalone
 * card; hiding subagents removes both forms.
 */
export function filterSessionCards(
  cards: readonly SessionCard[],
  options: SessionCardFilterOptions = {},
): SessionCard[] {
  if (!options.hideSubagents) return [...cards];
  const visible: SessionCard[] = [];
  for (const card of cards) {
    if (card.hasParent) continue;
    visible.push(card);
  }
  return visible;
}

function normalizeBranch(branch: string | null | undefined): string | null {
  const trimmed = branch?.trim();
  return trimmed ? trimmed : null;
}

// ---------------------------------------------------------------------------
// Swimlanes
// ---------------------------------------------------------------------------

export const LANE_DIMENSIONS = ["workspace", "project", "host"] as const;
export type LaneDimension = (typeof LANE_DIMENSIONS)[number];

export const LANE_DIMENSION_LABELS: Record<LaneDimension, string> = {
  workspace: "By workspace",
  host: "By host",
  project: "By project",
};

export interface Lane<Host = unknown> {
  id: string;
  title: string;
  subtitle: string | null;
  host: Host;
  /** Set only for the workspace dimension; used by workspace quick actions. */
  workspaceId: string | null;
  cards: readonly SessionCard[];
}

export function buildLanes<Host extends { id: string; name: string }>(
  entries: readonly HostCards<Host>[],
  dimension: LaneDimension,
): Lane<Host>[] {
  const lanes = new Map<string, Lane<Host> & { latestMs: number }>();
  const push = (laneId: string, host: Host, workspaceId: string | null, title: string, subtitle: string | null, card: SessionCard) => {
    const existing = lanes.get(laneId);
    if (existing) {
      (existing.cards as SessionCard[]).push(card);
      existing.latestMs = Math.max(existing.latestMs, card.lastActivityAtMs);
    } else {
      lanes.set(laneId, {
        id: laneId,
        title,
        subtitle,
        host,
        workspaceId,
        cards: [card],
        latestMs: card.lastActivityAtMs,
      });
    }
  };

  for (const { host, cards } of entries) {
    for (const card of cards) {
      switch (dimension) {
        case "workspace":
          push(`${host.id}:${card.workspaceId}`, host, card.workspaceId, card.workspaceName, card.projectName, card);
          break;
        case "host":
          push(host.id, host, null, host.name, null, card);
          break;
        case "project":
          push(`${host.id}:${card.projectId}`, host, null, card.projectName, host.name, card);
          break;
      }
    }
  }

  return [...lanes.values()]
    .sort((a, b) => b.latestMs - a.latestMs || a.title.localeCompare(b.title))
    .map(({ latestMs: _latestMs, ...lane }) => lane);
}

// ---------------------------------------------------------------------------
// Gantt
// ---------------------------------------------------------------------------

export const GANTT_WINDOW_IDS = ["24h", "7d", "30d"] as const;
export type GanttWindowId = (typeof GANTT_WINDOW_IDS)[number];

const GANTT_WINDOW_MS: Record<GanttWindowId, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

export function ganttWindowMs(windowId: GanttWindowId): number {
  return GANTT_WINDOW_MS[windowId];
}

export interface GanttBar {
  card: SessionCard;
  /** Clamped to the visible window. */
  startMs: number;
  endMs: number;
}

export interface GanttSection<Host = unknown> {
  id: string;
  title: string;
  subtitle: string | null;
  host: Host;
  workspaceId: string;
  bars: readonly GanttBar[];
}

/**
 * One bar per session: created → last activity, extended to now while the session is working.
 * Paseo reports no status history, so bars show lifespan, not state transitions.
 */
export function buildGanttSections<Host extends { id: string; name: string }>(
  entries: readonly HostCards<Host>[],
  windowId: GanttWindowId,
  nowMs: number,
): GanttSection<Host>[] {
  const windowStart = nowMs - GANTT_WINDOW_MS[windowId];
  const sections = new Map<string, GanttSection<Host> & { latestMs: number }>();

  for (const { host, cards } of entries) {
    for (const card of cards) {
      const activeEnd = card.activity === "working" ? nowMs : card.lastActivityAtMs;
      const endMs = Math.max(activeEnd, card.createdAtMs);
      // Skip sessions whose entire lifespan predates the window.
      if (endMs < windowStart && card.activity !== "working") continue;
      const startMs = Math.max(card.createdAtMs || endMs, windowStart);
      const id = `${host.id}:${card.workspaceId}`;
      const bar: GanttBar = { card, startMs, endMs: Math.max(endMs, startMs) };
      const existing = sections.get(id);
      if (existing) {
        (existing.bars as GanttBar[]).push(bar);
        existing.latestMs = Math.max(existing.latestMs, card.lastActivityAtMs);
      } else {
        sections.set(id, {
          id,
          title: card.workspaceName,
          subtitle: card.projectName,
          host,
          workspaceId: card.workspaceId,
          bars: [bar],
          latestMs: card.lastActivityAtMs,
        });
      }
    }
  }

  return [...sections.values()]
    .sort((a, b) => b.latestMs - a.latestMs || a.title.localeCompare(b.title))
    .map(({ latestMs: _latestMs, ...section }) => ({
      ...section,
      bars: [...section.bars].sort((a, b) => a.startMs - b.startMs || a.card.id.localeCompare(b.card.id)),
    }));
}
