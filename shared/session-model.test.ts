import assert from "node:assert/strict";
import test from "node:test";
import type { PaseoAgent, PaseoWorkspace } from "@getpaseo/client";
import { AGENT_ACTIVITIES, DEFAULT_ACTIVITY_FILTERS, type AgentActivity } from "./model";
import { buildGanttSections, buildLanes, buildSessionCards, filterSessionCards, modelFamily, parsePlanSummary } from "./session-model";

function agent(overrides: Record<string, unknown>): PaseoAgent {
  return {
    id: "agent",
    provider: "claude",
    model: "opus",
    title: "Fix the bug",
    status: "idle",
    labels: {},
    workspaceId: "ws1",
    archivedAt: null,
    createdAt: "2026-09-10T00:00:00.000Z",
    updatedAt: "2026-09-14T00:00:00.000Z",
    attentionTimestamp: null,
    pendingPermissions: [],
    requiresAttention: false,
    attentionReason: null,
    ...overrides,
  } as unknown as PaseoAgent;
}

function workspace(overrides: Record<string, unknown>): PaseoWorkspace {
  return {
    id: "ws1",
    projectId: "proj1",
    projectDisplayName: "Project One",
    name: "ws1",
    title: "Workspace One",
    archivingAt: null,
    labels: [],
    gitRuntime: { currentBranch: "main" },
    githubRuntime: { pullRequest: null },
    forge: "github",
    ...overrides,
  } as unknown as PaseoWorkspace;
}

test("reads only valid native unread metadata without cross-host id collisions", () => {
  for (const value of [null, 123, {}, "not-a-date", "", "2026", "2026-12-31"]) {
    const cards = buildSessionCards({ workspaces: [workspace({})], agents: [agent({ metadata: { "paseoKanban.unreadAt": value } })] });
    assert.equal(cards[0].activity, "idle");
    assert.equal(cards[0].unreadMarkedAt, null);
  }
  const timestamp = "2026-09-16T00:00:00.000Z";
  const marked = buildSessionCards({ workspaces: [workspace({})], agents: [agent({ metadata: { "paseoKanban.unreadAt": timestamp } })] });
  const otherHost = buildSessionCards({ workspaces: [workspace({})], agents: [agent({ metadata: {} })] });
  assert.equal(marked[0].activity, "unread");
  assert.equal(otherHost[0].activity, "idle");
  for (const status of ["running", "error"]) {
    const cards = buildSessionCards({ workspaces: [workspace({})], agents: [agent({ status, metadata: { "paseoKanban.unreadAt": timestamp } })] });
    assert.notEqual(cards[0].activity, "unread");
  }
});

test("preserves worker profile, model family, timing and pending counts with hidden sub-sessions", () => {
  const cards = buildSessionCards({ workspaces: [workspace({})], agents: [
    agent({ id: "root" }),
    agent({ id: "worker", provider: "opencode", model: "deepseek-v3", status: "running", labels: { "paseo.parent-agent-id": "root", "profile-dispatch.profile": "deep-coder" } }),
    agent({ id: "reviewer", model: "gpt-5", labels: { "paseo.parent-agent-id": "root", "profile-dispatch.profile": "cr-reviewer" }, pendingPermissions: [{ id: "p" }] }),
  ] });
  const hidden = filterSessionCards(cards, { hideSubagents: true });
  assert.equal(hidden[0].children.length, 2);
  const children = new Map(hidden[0].children.map((child) => [child.id, child]));
  assert.equal(children.get("worker")?.profileId, "deep-coder");
  assert.equal(children.get("worker")?.modelFamily, "DeepSeek");
  assert.equal(children.get("worker")?.provider, "opencode");
  assert.equal(children.get("worker")?.model, "deepseek-v3");
  assert.equal(children.get("worker")?.createdAtMs, Date.parse("2026-09-10T00:00:00.000Z"));
  assert.equal(children.get("reviewer")?.pendingPermissionCount, 1);
  assert.equal(children.get("reviewer")?.modelFamily, "GPT");
  for (const [model, family] of [["GLM-4", "GLM"], ["kimi-k2", "Kimi"], ["gemini-2.5", "Gemini"], ["claude-opus", "Claude"], ["gpt-5", "GPT"], ["unknown", "unknown"]]) {
    assert.equal(modelFamily(model, "opencode"), family);
  }
  assert.equal(modelFamily(null, "opencode"), null);
});

test("parses and attaches workspace plan summaries and rejects malformed metadata", () => {
  const summary = { title: "Release", total: 4, done: 2, ready: 1, running: 1, failed: 0, openBlocking: 1, updatedAt: "2026-12-31T00:00:00.000Z" };
  assert.deepEqual(parsePlanSummary(summary), summary);
  for (const value of [null, [], "{}", 1, {}, { ...summary, total: -1 }, { ...summary, done: 5 }, { ...summary, ready: 0.5 }, { ...summary, failed: NaN }, { ...summary, openBlocking: "1" }, { ...summary, updatedAt: "invalid" }, { ...summary, title: " " }, { ...summary, running: Infinity }]) {
    assert.equal(parsePlanSummary(value), null, JSON.stringify(value));
  }
  const cards = buildSessionCards({ workspaces: [workspace({ metadata: { "profileDispatch.planSummary": summary } })], agents: [agent({ id: "a" }), agent({ id: "b" })] });
  assert.deepEqual(cards.map(({ planSummary }) => planSummary), [summary, summary]);
  const completed = { ...summary, done: 4, ready: 0, running: 0, openBlocking: 0 };
  assert.deepEqual(parsePlanSummary(completed), completed);
});

test("builds cards for root sessions and skips archived or archiving entries", () => {
  const cards = buildSessionCards({
    workspaces: [workspace({}), workspace({ id: "ws-archiving", archivingAt: "2026-09-14T00:00:00.000Z" })],
    agents: [
      agent({ id: "live" }),
      agent({ id: "archived", archivedAt: "2026-09-13T00:00:00.000Z" }),
      agent({ id: "in-archiving-ws", workspaceId: "ws-archiving" }),
      agent({ id: "no-workspace", workspaceId: undefined }),
    ],
  });
  assert.deepEqual(cards.map((card) => card.id), ["live"]);
  assert.equal(cards[0]?.activity, "idle");
  assert.equal(cards[0]?.workspaceName, "Workspace One");
  assert.equal(cards[0]?.branch, "main");
});

test("default activity filters exclude idle while preserving the remaining activity order", () => {
  const expected: readonly AgentActivity[] = AGENT_ACTIVITIES.filter((activity) => activity !== "idle");
  assert.equal(DEFAULT_ACTIVITY_FILTERS.includes("idle"), false);
  assert.equal(AGENT_ACTIVITIES.includes("idle"), true);
  assert.deepEqual(DEFAULT_ACTIVITY_FILTERS, expected);
  assert.deepEqual([...DEFAULT_ACTIVITY_FILTERS], ["waiting", "unread", "working", "failing"]);
  // Every activity in AGENT_ACTIVITIES is either idle or included in the defaults.
  assert.deepEqual(
    AGENT_ACTIVITIES.filter((activity) => activity === "idle" || DEFAULT_ACTIVITY_FILTERS.includes(activity)),
    [...AGENT_ACTIVITIES],
  );
});

test("an active unread mark promotes an idle session to unread", () => {
  const marked = "2026-09-14T12:00:00.000Z";
  const cards = buildSessionCards({
    workspaces: [workspace({})],
    agents: [
      agent({ id: "marked", metadata: { "paseoKanban.unreadAt": marked } }),
      agent({ id: "stale-mark", updatedAt: "2026-09-15T00:00:00.000Z", attentionTimestamp: "2026-09-15T00:00:00.000Z", metadata: { "paseoKanban.unreadAt": "2026-09-13T00:00:00.000Z" } }),
    ],
  });
  const byId = new Map(cards.map((card) => [card.id, card]));
  assert.equal(byId.get("marked")?.activity, "unread");
  assert.equal(byId.get("marked")?.unreadMarkedAt, marked);
  // A mark older than the session's own activity is superseded by the real state.
  assert.equal(byId.get("stale-mark")?.activity, "idle");
  assert.equal(byId.get("stale-mark")?.unreadMarkedAt, null);
});

test("nests subagent sessions under their parent and keeps foreign-workspace children as roots", () => {
  const cards = buildSessionCards({
    workspaces: [workspace({}), workspace({ id: "ws2", title: "Workspace Two" })],
    agents: [
      agent({ id: "parent" }),
      agent({ id: "child", title: "Child task", labels: { "paseo.parent-agent-id": "parent" } }),
      agent({
        id: "child-elsewhere",
        title: "Child in ws2",
        workspaceId: "ws2",
        labels: { "paseo.parent-agent-id": "parent" },
      }),
    ],
  });
  const byId = new Map(cards.map((card) => [card.id, card]));
  assert.equal(cards.length, 2);
  assert.deepEqual(byId.get("parent")?.children.map((child) => child.id), ["child", "child-elsewhere"]);
  assert.equal(byId.get("parent")?.hasParent, false);
  assert.equal(byId.get("parent")?.parentAgentId, null);
  assert.equal(byId.get("child-elsewhere")?.workspaceId, "ws2");
  assert.equal(byId.get("child-elsewhere")?.hasParent, true);
  assert.equal(byId.get("child-elsewhere")?.parentAgentId, "parent");
  assert.equal(byId.get("child-elsewhere")?.parentServerId, null);
});

test("records parent metadata for nested, detached, orphan, and cross-host subagents", () => {
  const cards = buildSessionCards({
    workspaces: [workspace({}), workspace({ id: "ws2", title: "Workspace Two" })],
    agents: [
      agent({ id: "root" }),
      agent({ id: "child", labels: { "paseo.parent-agent-id": "root" } }),
      agent({
        id: "foreign",
        workspaceId: "ws2",
        labels: { "paseo.parent-agent-id": "root" },
      }),
      agent({
        id: "remote-child",
        labels: { "paseo.parent-agent-id": "remote-parent", "paseo.parent-server-id": "server-b" },
      }),
      agent({ id: "orphan", labels: { "paseo.parent-agent-id": "ghost" } }),
    ],
  });
  const byId = new Map(cards.map((card) => [card.id, card]));
  assert.equal(byId.get("root")?.hasParent, false);
  assert.equal(byId.get("root")?.parentAgentId, null);
  assert.equal(byId.get("root")?.parentServerId, null);
  assert.deepEqual(byId.get("root")?.children.map((child) => child.id), ["child", "foreign"]);
  assert.equal(byId.get("child"), undefined);
  assert.equal(byId.get("foreign")?.hasParent, true);
  assert.equal(byId.get("foreign")?.parentAgentId, "root");
  assert.equal(byId.get("remote-child")?.hasParent, true);
  assert.equal(byId.get("remote-child")?.parentAgentId, "remote-parent");
  assert.equal(byId.get("remote-child")?.parentServerId, "server-b");
  assert.equal(byId.get("orphan")?.hasParent, true);
  assert.equal(byId.get("orphan")?.parentAgentId, "ghost");
});

test("filterSessionCards hides standalone subagent cards and retains worker topology when requested", () => {
  const cards = buildSessionCards({
    workspaces: [workspace({}), workspace({ id: "ws2", title: "Workspace Two" })],
    agents: [
      agent({ id: "root" }),
      agent({ id: "child", labels: { "paseo.parent-agent-id": "root" } }),
      agent({
        id: "foreign",
        workspaceId: "ws2",
        labels: { "paseo.parent-agent-id": "root" },
      }),
    ],
  });

  const shown = filterSessionCards(cards);
  assert.deepEqual(shown.map((card) => card.id).sort(), ["foreign", "root"]);
  assert.equal(shown.find((card) => card.id === "root")?.children.length, 2);

  const hidden = filterSessionCards(cards, { hideSubagents: true });
  assert.deepEqual(hidden.map((card) => card.id), ["root"]);
  assert.equal(hidden[0]?.children.length, 2);
});

test("sorts cards by activity rank then recency", () => {
  const cards = buildSessionCards({
    workspaces: [workspace({})],
    agents: [
      agent({ id: "idle-recent", updatedAt: "2026-09-15T00:00:00.000Z" }),
      agent({ id: "waiting-old", status: "idle", attentionReason: "permission", updatedAt: "2026-09-10T00:00:00.000Z" }),
      agent({ id: "idle-old", updatedAt: "2026-09-11T00:00:00.000Z" }),
    ],
  });
  assert.deepEqual(cards.map((card) => card.id), ["waiting-old", "idle-recent", "idle-old"]);
});

test("builds lanes per workspace, host, and project dimension", () => {
  const hostA = { id: "local", name: "This host" };
  const hostB = { id: "remote", name: "Remote" };
  const cardsA = buildSessionCards({
    workspaces: [workspace({}), workspace({ id: "ws2", title: "Workspace Two" })],
    agents: [agent({ id: "a1" }), agent({ id: "a2", workspaceId: "ws2" })],
  });
  const cardsB = buildSessionCards({
    workspaces: [workspace({})],
    agents: [agent({ id: "b1" })],
  });
  const entries = [
    { host: hostA, cards: cardsA },
    { host: hostB, cards: cardsB },
  ];

  const byWorkspace = buildLanes(entries, "workspace");
  assert.equal(byWorkspace.length, 3);
  // Same workspace id on different hosts stays in different lanes.
  assert.deepEqual(
    byWorkspace.find((lane) => lane.host === hostB)?.cards.map((card) => card.id),
    ["b1"],
  );

  const byHost = buildLanes(entries, "host");
  assert.deepEqual(byHost.map((lane) => lane.title).sort(), ["Remote", "This host"]);
  assert.equal(byHost.find((lane) => lane.host === hostA)?.cards.length, 2);

  const byProject = buildLanes(entries, "project");
  assert.equal(byProject.length, 2);
  assert.equal(byProject.find((lane) => lane.host === hostB)?.subtitle, "Remote");
});

test("clamps gantt bars to the window, extends working bars to now, and drops stale sessions", () => {
  const now = Date.parse("2026-09-15T00:00:00.000Z");
  const host = { id: "local", name: "This host" };
  const cards = buildSessionCards({
    workspaces: [workspace({})],
    agents: [
      agent({ id: "old-but-live", createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-09-14T00:00:00.000Z" }),
      agent({ id: "working", status: "running", createdAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-14T12:00:00.000Z" }),
      agent({ id: "stale", createdAt: "2026-08-01T00:00:00.000Z", updatedAt: "2026-08-20T00:00:00.000Z" }),
    ],
  });
  const sections = buildGanttSections([{ host, cards }], "7d", now);
  assert.equal(sections.length, 1);
  const bars = new Map(sections[0]?.bars.map((bar) => [bar.card.id, bar]));
  assert.equal(bars.has("stale"), false);
  // Session created before the window starts at the window edge, not at creation.
  assert.equal(bars.get("old-but-live")?.startMs, now - 7 * 24 * 60 * 60 * 1000);
  assert.equal(bars.get("working")?.endMs, now);
});

test("metadata writes advancing updatedAt do not expire a fresh unread mark", () => {
  const cards = buildSessionCards({ workspaces: [workspace({})], agents: [agent({
    updatedAt: "2026-12-31T00:00:01.000Z",
    attentionTimestamp: "2026-12-30T00:00:00.000Z",
    metadata: { "paseoKanban.unreadAt": "2026-12-31T00:00:00.000Z" },
  })] });
  assert.equal(cards[0].activity, "unread");
  assert.equal(cards[0].unreadMarkedAt, "2026-12-31T00:00:00.000Z");
});


test("does not attach a remote-parent worker to an unrelated local agent with the same id", () => {
  const cards = buildSessionCards({ serverId: "a", workspaces: [workspace({})], agents: [
    agent({ id: "same-id" }),
    agent({ id: "worker", labels: { "paseo.parent-agent-id": "same-id", "paseo.parent-server-id": "b" } }),
  ] });
  assert.equal(cards.length, 2);
  assert.equal(cards.find(({ id }) => id === "same-id")?.children.length, 0);
  assert.equal(cards.find(({ id }) => id === "worker")?.parentServerId, "b");
});

test("rolls up active child worker status and cross-worktree planSummary onto an idle parent", () => {
  const summary = {
    title: "P3 rollout",
    total: 2,
    done: 1,
    ready: 0,
    running: 1,
    failed: 0,
    openBlocking: 0,
    updatedAt: "2026-12-31T00:05:00.000Z",
  };
  const cards = buildSessionCards({
    workspaces: [
      workspace({ id: "ws-main" }),
      workspace({ id: "ws-wt", metadata: { "profileDispatch.planSummary": summary } }),
    ],
    agents: [
      agent({ id: "parent", workspaceId: "ws-main", status: "idle", updatedAt: "2026-12-31T00:00:00.000Z" }),
      agent({
        id: "child-worker",
        workspaceId: "ws-wt",
        status: "running",
        updatedAt: "2026-12-31T00:06:00.000Z",
        labels: { "paseo.parent-agent-id": "parent", "profile-dispatch.profile": "deep-coder" },
      }),
    ],
  });
  const visible = filterSessionCards(cards, { hideSubagents: true });
  assert.equal(visible.length, 1);
  assert.equal(visible[0].id, "parent");
  assert.equal(visible[0].activity, "working");
  assert.equal(visible[0].lastActivityAtMs, Date.parse("2026-12-31T00:06:00.000Z"));
  assert.deepEqual(visible[0].planSummary, summary);
});

test("active child workers promote an unread parent from Finished into Working or Failed", () => {
  const workingCards = buildSessionCards({
    workspaces: [workspace({ id: "ws-main" }), workspace({ id: "ws-wt" })],
    agents: [
      agent({ id: "parent", workspaceId: "ws-main", status: "idle", requiresAttention: true }),
      agent({ id: "w1", workspaceId: "ws-wt", status: "running", labels: { "paseo.parent-agent-id": "parent" } }),
    ],
  });
  assert.equal(filterSessionCards(workingCards, { hideSubagents: true })[0].activity, "working");

  const failingCards = buildSessionCards({
    workspaces: [workspace({ id: "ws-main" }), workspace({ id: "ws-wt" })],
    agents: [
      agent({ id: "parent", workspaceId: "ws-main", status: "idle", requiresAttention: true }),
      agent({ id: "w1", workspaceId: "ws-wt", status: "running", labels: { "paseo.parent-agent-id": "parent" } }),
      agent({ id: "w2", workspaceId: "ws-wt", status: "error", labels: { "paseo.parent-agent-id": "parent" } }),
    ],
  });
  assert.equal(filterSessionCards(failingCards, { hideSubagents: true })[0].activity, "failing");

  const waitingParent = buildSessionCards({
    workspaces: [workspace({ id: "ws-main" }), workspace({ id: "ws-wt" })],
    agents: [
      agent({ id: "parent", workspaceId: "ws-main", status: "idle", pendingPermissions: [{ id: "p1" }] }),
      agent({ id: "w1", workspaceId: "ws-wt", status: "running", labels: { "paseo.parent-agent-id": "parent" } }),
    ],
  });
  assert.equal(filterSessionCards(waitingParent, { hideSubagents: true })[0].activity, "waiting");
});
