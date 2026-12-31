import assert from "node:assert/strict";
import test from "node:test";
import type { PaseoAgent } from "@getpaseo/client";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import type { KanbanHost } from "./contracts";
import { collectPendingPermissions, isDangerousPermission, permissionResponse, permissionSummary } from "./permissions";

const request = (overrides: Partial<AgentPermissionRequest> = {}): AgentPermissionRequest => ({
  id: "request", provider: "codex", name: "shell", kind: "tool", input: { command: "npm test" }, ...overrides,
});
const host = (id: string, agents: PaseoAgent[], reachable = true): KanbanHost => ({
  id, serverId: id, name: "Host " + id, reachable, error: null, workspaces: [], agents,
});

test("collects all requests across online hosts including hidden workers and agents without workspaces", () => {
  const agent = (id: string, overrides = {}) => ({ id, title: id, provider: "codex", pendingPermissions: [request()], ...overrides }) as PaseoAgent;
  const items = collectPendingPermissions([
    host("a", [agent("root"), agent("child", { labels: { "paseo.parent-agent-id": "root", "profile-dispatch.profile": "deep-coder" }, pendingPermissions: [request(), request({ id: "second" })] })]),
    host("b", [agent("remote"), agent("archived", { archivedAt: "2026-12-31" })]),
    host("offline", [agent("offline-agent")], false),
  ]);
  assert.equal(items.length, 4);
  assert.deepEqual(items.map(({ hostId }) => hostId), ["a", "a", "a", "b"]);
  assert.equal(items[1].parentAgentId, "root");
  assert.equal(items[1].profileId, "deep-coder");
  assert.equal(items[1].hostName, "Host a");
});

test("questions and ambiguous or non-tool requests must open the original session", () => {
  for (const kind of ["question", "plan", "mode", "other"] as const) {
    const item = request({ kind });
    assert.equal(permissionResponse(item, "allow"), null);
    if (kind === "question") assert.equal(permissionResponse(item, "deny"), null);
  }
  const ambiguous = request({ actions: [{ id: "once", label: "Once", behavior: "allow" }, { id: "always", label: "Always", behavior: "allow" }] });
  assert.equal(permissionResponse(ambiguous, "allow"), null);
  const items = collectPendingPermissions([host("a", [{ id: "q", provider: "codex", pendingPermissions: [request({ kind: "question" })] } as PaseoAgent])]);
  assert.equal(items[0].mode, "open-only");
});

test("dangerous commands cannot be blindly allowed but can be denied", () => {
  for (const command of ["git push", "git -C repo push origin main", "rm -rf /tmp/repo", "rm -fr /tmp/repo", "rm -r -f repo", "rm repo -rf", "rm --recursive repo", "git reset --hard HEAD", "git clean -fdx", "sudo apt install x", "chmod 777 file", "DROP TABLE users", "truncate users", "git push --force-with-lease", "deploy --force", "echo ok\nsudo reboot"]) {
    const item = request({ input: { command } });
    assert.ok(isDangerousPermission(item), command);
    assert.equal(permissionResponse(item, "allow"), null, command);
    assert.deepEqual(permissionResponse(item, "deny"), { behavior: "deny" });
  }
  for (const command of ["npm test", "git status", "rg permission src", "cat README.md"]) {
    assert.equal(isDangerousPermission(request({ input: { command } })), false, command);
  }
  const longCommand = "echo " + "a".repeat(200) + "; rm -rf repo";
  assert.equal(permissionSummary(request({ input: { command: longCommand } })).length, 160);
  assert.equal(isDangerousPermission(request({ input: { command: longCommand } })), true);
  assert.equal(isDangerousPermission(request({ actions: [{ id: "yes", label: "Yes", behavior: "allow", variant: "danger" }] })), true);
});

test("uses action behavior rather than translated labels and preserves explicit action ids", () => {
  const item = request({ actions: [{ id: "yes", label: "允许", behavior: "allow" }, { id: "no", label: "拒绝", behavior: "deny" }] });
  assert.deepEqual(permissionResponse(item, "allow"), { behavior: "allow", selectedActionId: "yes" });
  assert.deepEqual(permissionResponse(item, "deny"), { behavior: "deny", selectedActionId: "no" });
  assert.deepEqual(permissionResponse(request(), "allow"), { behavior: "allow" });
  assert.equal(permissionResponse(request({ actions: [{ id: "no", label: "No", behavior: "deny" }] }), "allow"), null);
  assert.equal(permissionSummary(request({ input: { file_path: "/repo/app.ts" } })), "/repo/app.ts");
  assert.equal(permissionSummary(request({ input: { cmd: "git status" } })), "git status");
});
