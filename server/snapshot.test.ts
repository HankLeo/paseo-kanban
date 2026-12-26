import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { HostDirectory, PaseoApi } from "@getpaseo/client";
import type { KanbanHost } from "../shared/contracts";
import { workspaceDisplayName } from "../shared/model";
import { clientTarget, listAgents, offlineHost, updateWorkspaceTitle, withDeadline } from "./snapshot";

test("builds direct and encrypted relay SDK targets", () => {
  const direct = clientTarget("tcp://example.test:6767?ssl=true&password=secret");
  assert.equal(direct.config.url, "wss://example.test:6767/ws");
  assert.equal(direct.config.password, "secret");
  assert.equal(direct.serverId, null);

  const payload = Buffer.from(JSON.stringify({
    v: 2,
    serverId: "srv_remote",
    daemonPublicKeyB64: "public-key",
    relay: { endpoint: "relay.example.test:443", useTls: true },
  })).toString("base64url");
  const relay = clientTarget(`https://app.paseo.sh/#offer=${payload}`);
  assert.match(relay.config.url, /^wss:\/\/relay\.example\.test\/ws\?/);
  assert.match(relay.config.url, /serverId=srv_remote/);
  assert.match(relay.config.url, /role=client/);
  assert.deepEqual(relay.config.e2ee, { enabled: true, daemonPublicKeyB64: "public-key" });
  assert.equal(relay.serverId, "srv_remote");
});

test("uses an agent title when a workspace has only a generated name", () => {
  assert.equal(
    workspaceDisplayName({ name: "ah-generated-branch", title: null }, ["Review PR #42"]),
    "Review PR #42",
  );
  assert.equal(
    workspaceDisplayName({ name: "generated", title: "Pinned workspace title" }, ["Agent title"]),
    "Pinned workspace title",
  );
});

test("updates a local workspace title through the SDK", async () => {
  let received: string | null | undefined;
  const paseo = {
    workspaces: {
      ref: (id: string) => ({
        setTitle: async (title: string | null) => {
          assert.equal(id, "workspace");
          received = title;
          return { title };
        },
      }),
    },
  } as unknown as PaseoApi;
  assert.deepEqual(await updateWorkspaceTitle(paseo, "local", "workspace", "New title"), { title: "New title" });
  assert.equal(received, "New title");
});

test("keeps the last successful inventory when a host goes offline", () => {
  const previous = {
    id: "remote",
    name: "Remote",
    serverId: "srv_remote",
    reachable: true,
    error: null,
    agents: [{ id: "agent" }],
    workspaces: [{ id: "workspace" }],
  };
  const offline = offlineHost("remote", "Remote", "timed out", previous as unknown as KanbanHost);
  assert.equal(offline.reachable, false);
  assert.equal(offline.error, "timed out");
  assert.equal(offline.serverId, "srv_remote");
  assert.equal(offline.agents.length, 1);
  assert.equal(offline.workspaces.length, 1);
});

test("bounds host collection and rejects repeated pagination cursors", async () => {
  await assert.rejects(withDeadline(new Promise<never>(() => {}), "Remote", 5), /Remote timed out/);

  const paseo = {
    agents: {
      list: async () => ({
        entries: [],
        pageInfo: { hasMore: true, nextCursor: "same", prevCursor: null },
      }),
    },
  } as unknown as PaseoApi;
  await assert.rejects(listAgents(paseo), /invalid pagination cursor/);
});

test("collects daemon connected hosts, deduplicates mirrored entries by serverId, and disposes routed clients", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-snapshot-connected-"));
  const originalPaseoHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    mkdirSync(join(home, "plugin-data", "paseo-kanban"), { recursive: true });
    writeFileSync(join(home, "server-id"), "srv_local\n");
    // Seed a poisoned loopback app-host entry for srv_home: connected hosts must take precedence.
    writeFileSync(
      join(home, "plugin-data", "paseo-kanban", "app-hosts.json"),
      JSON.stringify([
        {
          appId: "app-remote",
          name: "Hanks-MacBook-Pro.local",
          host: "tcp://localhost:6767",
          serverId: "srv_home",
          syncedAt: "2026-12-26T08:59:22.000Z",
        },
      ]),
    );

    const { getSnapshot: getFreshSnapshot, updateWorkspaceTitle: updateFreshTitle } = await import(
      `./snapshot?test=${Date.now()}connected`
    );

    const emptyPage = { entries: [], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } };
    const directory: HostDirectory = {
      self: { serverId: "srv_local", label: "Work-MBP" },
      hosts: [
        {
          registrationId: "hst_home",
          serverId: "srv_home",
          label: "Hank's MacBook Pro",
          source: { id: "owner", key: "k1" },
          metadata: {},
          enabled: true,
          status: "online",
          targetDescription: "relay://relay.paseo.sh:443/srv_home",
          lastOnlineAt: "2026-12-26T09:00:00.000Z",
          nextRetryAt: null,
          error: null,
        },
        {
          registrationId: "hst_offline",
          serverId: "srv_offline",
          label: "Sleeping Box",
          source: { id: "owner", key: "k2" },
          metadata: {},
          enabled: true,
          status: "offline",
          targetDescription: "relay://relay.paseo.sh:443/srv_offline",
          lastOnlineAt: null,
          nextRetryAt: null,
          error: { code: "host_offline", message: "Peer disconnected" },
        },
        {
          registrationId: "hst_disabled",
          serverId: "srv_disabled",
          label: "Disabled Box",
          source: { id: "owner", key: "k3" },
          metadata: {},
          enabled: false,
          status: "disabled",
          targetDescription: "relay://relay.paseo.sh:443/srv_disabled",
          lastOnlineAt: null,
          nextRetryAt: null,
          error: null,
        },
      ],
    };

    let disposed = 0;
    let renamed: { workspaceId: string; title: string | null } | null = null;
    const paseo = {
      agents: { list: async () => emptyPage },
      workspaces: { list: async () => emptyPage },
      hosts: {
        list: async () => directory,
        client: async (serverId: string) => {
          assert.equal(serverId, "srv_home");
          return {
            agents: { list: async () => emptyPage },
            workspaces: {
              list: async () => emptyPage,
              ref: (workspaceId: string) => ({
                setTitle: async (title: string | null) => {
                  renamed = { workspaceId, title };
                  return { title };
                },
              }),
            },
            dispose: async () => {
              disposed += 1;
            },
          } as unknown as PaseoApi;
        },
      },
    } as unknown as PaseoApi;

    const snapshot = await getFreshSnapshot(paseo, true);
    assert.deepEqual(
      snapshot.hosts.map((h: KanbanHost) => ({
        id: h.id,
        name: h.name,
        serverId: h.serverId,
        reachable: h.reachable,
        error: h.error,
      })),
      [
        { id: "local", name: "Work-MBP", serverId: null, reachable: true, error: null },
        { id: "srv_home", name: "Hank's MacBook Pro", serverId: "srv_home", reachable: true, error: null },
        { id: "srv_offline", name: "Sleeping Box", serverId: "srv_offline", reachable: false, error: "Peer disconnected" },
      ],
    );
    assert.equal(disposed, 1);

    await updateFreshTitle(paseo, "srv_home", "wks_1", "Renamed remote");
    assert.deepEqual(renamed, { workspaceId: "wks_1", title: "Renamed remote" });
    assert.equal(disposed, 2);
  } finally {
    if (originalPaseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalPaseoHome;
  }
});

test("degrades gracefully when daemon does not support connected hosts", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-snapshot-legacy-"));
  const originalPaseoHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const { getSnapshot: getFreshSnapshot } = await import(`./snapshot?test=${Date.now()}legacy`);
    const emptyPage = { entries: [], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } };
    const paseo = {
      agents: { list: async () => emptyPage },
      workspaces: { list: async () => emptyPage },
      hosts: {
        list: async () => {
          throw new Error("Unsupported method hosts.list.request");
        },
      },
    } as unknown as PaseoApi;

    const snapshot = await getFreshSnapshot(paseo, true);
    assert.equal(snapshot.hosts.length, 1);
    assert.equal(snapshot.hosts[0]?.id, "local");
    assert.equal(snapshot.hosts[0]?.reachable, true);
  } finally {
    if (originalPaseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalPaseoHome;
  }
});
