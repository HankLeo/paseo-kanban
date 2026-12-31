import assert from "node:assert/strict";
import test from "node:test";
import type { PluginHostSummary } from "@getpaseo/plugin/client";
import { ArchiveBlockedError, createHostActions, fetchHost, fetchMultiHost, type ClientResolver } from "../client/multi-host";

const host = (serverId: string, status: PluginHostSummary["status"] = "online"): PluginHostSummary => ({ serverId, label: serverId, status });
const page = <T>(entries: T[], nextCursor: string | null = null) => ({ entries, pageInfo: { hasMore: nextCursor !== null, nextCursor } });

test("fetches hosts and both directories concurrently, paginates and excludes archived records", async () => {
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const resolveClient: ClientResolver = (serverId) => ({
    workspaces: { list: async ({ page: pagination }: any) => {
      calls.push(serverId + ":workspaces:" + (pagination.cursor ?? "first"));
      await gate;
      return pagination.cursor ? page([{ id: "ws2" }, { id: "archiving", archivingAt: "now" }]) : page([{ id: "ws1" }], "next");
    } },
    agents: { list: async ({ page: pagination, filter }: any) => {
      assert.equal(filter.includeArchived, false);
      calls.push(serverId + ":agents:" + (pagination.cursor ?? "first"));
      await gate;
      return pagination.cursor ? page([{ agent: { id: "agent2" } }, { agent: { id: "archived", archivedAt: "now" } }]) : page([{ agent: { id: "agent1" } }], "next");
    } },
  }) as unknown as ReturnType<ClientResolver>;
  const result = fetchMultiHost([host("a"), host("b")], resolveClient);
  assert.deepEqual(calls, ["a:workspaces:first", "a:agents:first", "b:workspaces:first", "b:agents:first"]);
  release();
  const hosts = await result;
  assert.equal(hosts.length, 2);
  for (const entry of hosts) {
    assert.equal(entry.reachable, true);
    assert.deepEqual(entry.workspaces.map(({ id }) => id), ["ws1", "ws2"]);
    assert.deepEqual(entry.agents.map(({ id }) => id), ["agent1", "agent2"]);
  }
});

test("isolates failed and timed-out hosts and never resolves clients for offline hosts", async () => {
  const resolved: string[] = [];
  const resolver: ClientResolver = (id) => {
    resolved.push(id);
    if (id === "failed") throw new Error("connection lost");
    const list = () => id === "slow" ? new Promise(() => {}) : Promise.resolve(page([]));
    return { workspaces: { list }, agents: { list } } as unknown as ReturnType<ClientResolver>;
  };
  const entries = await fetchMultiHost([host("ok"), host("failed"), host("slow"), host("offline", "offline"), host("connecting", "connecting")], resolver, 10);
  assert.deepEqual(entries.map(({ reachable }) => reachable), [true, false, false, false, false]);
  assert.equal(entries[1].error, "connection lost");
  assert.match(entries[2].error!, /timed out/);
  assert.deepEqual(entries[3].agents, []);
  assert.equal(entries[4].serverId, "connecting");
  assert.deepEqual(resolved, ["ok", "failed", "slow"]);
});

test("rejects repeated pagination cursors instead of looping", async () => {
  const list = async () => page([], "repeated");
  const entry = await fetchHost(host("bad-pages"), () => ({ workspaces: { list }, agents: { list } }) as unknown as ReturnType<ClientResolver>);
  assert.equal(entry.reachable, false);
  assert.match(entry.error!, /pagination/);
});

test("routes all mutations by serverId and writes native unread metadata including null removal", async () => {
  const calls: unknown[] = [];
  const actions = createHostActions((serverId) => ({
    workspaces: { ref: (id: string) => ({
      archive: async () => { calls.push([serverId, id, "archiveWorkspace"]); return { archivedAt: "now" }; },
      setTitle: async (title: string | null) => { calls.push([serverId, id, "setTitle", title]); },
    }) },
    agents: { ref: (id: string) => ({
      archive: async () => { calls.push([serverId, id, "archiveAgent"]); },
      setMetadata: async (patch: unknown) => { calls.push([serverId, id, "setMetadata", patch]); },
      respondToPermission: async (options: unknown) => { calls.push([serverId, id, "respond", options]); },
    }) },
  }) as unknown as ReturnType<ClientResolver>);
  await actions.archiveWorkspace("a", "ws");
  await actions.renameWorkspace("b", "ws", "Title");
  await actions.archiveAgent("b", "agent");
  await actions.setAgentUnread("a", "agent", "2026-12-31T00:00:00.000Z");
  await actions.setAgentUnread("b", "agent", null);
  await actions.respondToPermission("b", "agent", "req", { behavior: "allow", selectedActionId: "yes" });
  assert.deepEqual(calls, [
    ["a", "ws", "archiveWorkspace"], ["b", "ws", "setTitle", "Title"], ["b", "agent", "archiveAgent"],
    ["a", "agent", "setMetadata", { "paseoKanban.unreadAt": "2026-12-31T00:00:00.000Z" }],
    ["b", "agent", "setMetadata", { "paseoKanban.unreadAt": null }],
    ["b", "agent", "respond", { requestId: "req", response: { behavior: "allow", selectedActionId: "yes" } }],
  ]);
});

test("propagates metadata rejection and archive warnings to the UI without claiming success", async () => {
  const actions = createHostActions(() => ({
    workspaces: { ref: () => ({ archive: async () => ({ archivedAt: null, error: "blocked" }) }) },
    agents: { ref: () => ({ setMetadata: async () => { throw new Error("entityMetadata not supported"); } }) },
  }) as unknown as ReturnType<ClientResolver>);
  await assert.rejects(actions.setAgentUnread("a", "agent", null), /entityMetadata/);
  await assert.rejects(actions.archiveWorkspace("a", "ws"), /blocked/);
});

test("ArchiveBlockedError preserves plan-incomplete warnings and daemon error details", async () => {
  const warnings = [
    { code: "plan-incomplete", message: "Plan has 2 incomplete tasks and 1 blocking feedback." },
    { message: "A worker is still running." },
  ];
  const actions = createHostActions(() => ({
    workspaces: { ref: () => ({ archive: async () => ({ archivedAt: null, error: null, warnings }) }) },
  }) as unknown as ReturnType<ClientResolver>);
  await assert.rejects(actions.archiveWorkspace("a", "ws"), (cause: unknown) => {
    assert.ok(cause instanceof ArchiveBlockedError);
    assert.equal(cause.name, "ArchiveBlockedError");
    assert.deepEqual(cause.warnings, warnings);
    assert.equal(cause.warnings.map(({ message }) => message).join("；"), "Plan has 2 incomplete tasks and 1 blocking feedback.；A worker is still running.");
    return true;
  });
  const error = new ArchiveBlockedError([], "daemon refused archive");
  assert.equal(error.message, "daemon refused archive");
  assert.deepEqual(error.warnings, []);
});
