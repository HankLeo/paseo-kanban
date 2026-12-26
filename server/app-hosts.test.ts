import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  appHostConnectionString,
  isLoopbackHost,
  mergeAppHostRecords,
  pruneAppHost,
  readAppHosts,
  toAppHostRecords,
  writeAppHosts,
} from "./app-hosts";
import { clientTarget } from "./snapshot";

test("synthesizes direct TCP connection strings the inventory parser accepts", () => {
  const host = appHostConnectionString(
    { type: "directTcp", endpoint: "devbox.example.test:6767", useTls: true, password: "secret" },
    "srv_devbox",
  );
  const target = clientTarget(host);
  assert.equal(target.config.url, "wss://devbox.example.test:6767/ws");
  assert.equal(target.config.password, "secret");
  assert.equal(target.serverId, null);
});

test("synthesizes relay pairing URLs that round-trip through the pairing parser", () => {
  const host = appHostConnectionString(
    { type: "relay", relayEndpoint: "relay.example.test:443", useTls: true, daemonPublicKeyB64: "public-key" },
    "srv_remote",
  );
  const target = clientTarget(host);
  assert.equal(target.serverId, "srv_remote");
  assert.match(target.config.url, /^wss:\/\/relay\.example\.test\/ws\?/);
  assert.match(target.config.url, /serverId=srv_remote/);
  assert.deepEqual(target.config.e2ee, { enabled: true, daemonPublicKeyB64: "public-key" });
});

test("maps registry entries to records with local exclusion and name deduplication", () => {
  const records = toAppHostRecords(
    [
      {
        serverId: "srv_local",
        label: "My laptop",
        connection: { type: "directTcp", endpoint: "localhost:6767" },
      },
      {
        serverId: "srv_a",
        label: "build box!",
        connection: { type: "directTcp", endpoint: "a:6767" },
      },
      {
        serverId: "srv_b",
        label: "build box!",
        connection: { type: "relay", relayEndpoint: "relay:443", daemonPublicKeyB64: "pk" },
      },
    ],
    { localServerId: "srv_local", reservedNames: new Set(["manual"]) },
  );
  assert.equal(records.length, 2);
  assert.equal(records[0]?.name, "build-box");
  assert.equal(records[0]?.serverId, "srv_a");
  // Same label on a second host gets a deterministic suffix instead of a collision.
  assert.match(records[1]?.name ?? "", /^build-box-[0-9a-f]{6}$/);
  assert.notEqual(records[1]?.name, records[0]?.name);
  assert.equal(records[1]?.serverId, "srv_b");
});

test("persists the mirror with change detection", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-app-hosts-"));
  process.env.PASEO_HOME = home;
  const { writeAppHosts: writeFresh, readAppHosts: readFresh } = await import(`./app-hosts?test=${Date.now()}`);
  const entries = [
    {
      serverId: "srv_a",
      label: "devbox",
      connection: { type: "directTcp" as const, endpoint: "a:6767" },
    },
  ];
  const first = writeFresh(entries, { appId: "app-a" });
  assert.deepEqual(first, { synced: 1, changed: true });
  // An identical sync is a no-op: the stored timestamp is reused, not bumped.
  const second = writeFresh(entries, { appId: "app-a" });
  assert.deepEqual(second, { synced: 1, changed: false });
  const third = writeFresh([], { appId: "app-a" });
  assert.deepEqual(third, { synced: 0, changed: true });
  assert.deepEqual(readFresh(), []);
});

test("partitions the mirror per syncing app so apps do not clobber each other", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-app-hosts-partitions-"));
  process.env.PASEO_HOME = home;
  const { writeAppHosts: writeFresh, readAppHosts: readFresh } = await import(
    `./app-hosts?test=${Date.now()}partitions`
  );
  const workHosts = [
    { serverId: "srv_8c16g", label: "8C16G", connection: { type: "directTcp" as const, endpoint: "8c16g:6767" } },
    { serverId: "srv_4c8g", label: "4C8G", connection: { type: "directTcp" as const, endpoint: "4c8g:6767" } },
  ];
  const homeHosts = [
    { serverId: "srv_home", label: "home", connection: { type: "directTcp" as const, endpoint: "home:6767" } },
  ];
  writeFresh(workHosts, { appId: "work-app" });
  // The home app syncing an unrelated registry keeps the work app's hosts.
  writeFresh(homeHosts, { appId: "home-app" });
  let names = readFresh().map((record: { name: string }) => record.name).sort();
  assert.deepEqual(names, ["4C8G", "8C16G", "home"]);
  // Removing a host in one app only drops that app's partition.
  writeFresh([], { appId: "home-app" });
  names = readFresh().map((record: { name: string }) => record.name).sort();
  assert.deepEqual(names, ["4C8G", "8C16G"]);
});

test("keeps the owning app's mirror of a shared daemon until it stops listing it", () => {
  const previous = toAppHostRecords(
    [{ serverId: "srv_x", label: "shared", connection: { type: "directTcp", endpoint: "shared.internal:6767" } }],
    { appId: "app-a", now: "2026-09-16T08:00:00.000Z" },
  );
  const incoming = toAppHostRecords(
    [{ serverId: "srv_x", label: "shared", connection: { type: "relay", relayEndpoint: "relay:443", daemonPublicKeyB64: "pk" } }],
    { appId: "app-b", now: "2026-09-16T09:00:00.000Z" },
  );
  let merged = mergeAppHostRecords(previous, incoming, "app-b", new Set());
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.appId, "app-a");
  assert.match(merged[0]?.host ?? "", /^tcp:\/\//);
  // Once the owner drops the daemon, the other app's mirror takes over.
  merged = mergeAppHostRecords(merged, incoming, "app-a", new Set());
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.appId, "app-b");
  assert.match(merged[0]?.host ?? "", /^https:\/\/app\.paseo\.sh/);
});

test("replaces another app's loopback record when a routable connection arrives", () => {
  const loopback = toAppHostRecords(
    [{ serverId: "srv_home", label: "Hanks-MacBook-Pro.local", connection: { type: "directTcp", endpoint: "localhost:6767" } }],
    { appId: "app-remote", now: "2026-12-26T08:59:22.000Z" },
  );
  const routable = toAppHostRecords(
    [{ serverId: "srv_home", label: "Hank's MacBook Pro", connection: { type: "relay", relayEndpoint: "relay.paseo.sh:443", useTls: true, daemonPublicKeyB64: "pk" } }],
    { appId: "app-local", now: "2026-12-26T09:05:00.000Z" },
  );
  // A routable connection takes over from a loopback mirror.
  const healed = mergeAppHostRecords(loopback, routable, "app-local", new Set());
  assert.equal(healed.length, 1);
  assert.equal(healed[0]?.appId, "app-local");
  assert.match(healed[0]?.host ?? "", /^https:\/\/app\.paseo\.sh\/#offer=/);

  // A subsequent loopback sync from the remote app cannot overwrite the routable mirror.
  const kept = mergeAppHostRecords(healed, loopback, "app-remote", new Set());
  assert.equal(kept.length, 1);
  assert.equal(kept[0]?.appId, "app-local");
  assert.match(kept[0]?.host ?? "", /^https:\/\/app\.paseo\.sh\/#offer=/);
});

test("detects loopback host URLs and prunes matching poisoned records", async () => {
  assert.equal(isLoopbackHost("tcp://localhost:6767"), true);
  assert.equal(isLoopbackHost("tcp://127.0.0.1:6767?ssl=true"), true);
  assert.equal(isLoopbackHost("tcp://[::1]:6767"), true);
  assert.equal(isLoopbackHost("127.0.0.1:6767"), true);
  assert.equal(isLoopbackHost("tcp://devbox.example.test:6767"), false);
  assert.equal(isLoopbackHost("https://app.paseo.sh/#offer=abc"), false);

  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-app-hosts-prune-"));
  const originalPaseoHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const {
      writeAppHosts: writeFresh,
      readAppHosts: readFresh,
      pruneAppHost: pruneFresh,
    } = await import(`./app-hosts?test=${Date.now()}prune`);
    writeFresh(
      [
        { serverId: "srv_bad", label: "bad", connection: { type: "directTcp" as const, endpoint: "localhost:6767" } },
        { serverId: "srv_good", label: "good", connection: { type: "directTcp" as const, endpoint: "good.example.test:6767" } },
      ],
      { appId: "app-remote" },
    );
    assert.equal(pruneFresh("srv_bad", "tcp://other:6767"), false);
    assert.equal(pruneFresh("srv_bad", "tcp://localhost:6767"), true);
    assert.deepEqual(
      readFresh().map((r: { serverId: string }) => r.serverId),
      ["srv_good"],
    );
  } finally {
    if (originalPaseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalPaseoHome;
  }
  void pruneAppHost;
});

test("refreshes the stored timestamp only when the mirrored connection changes", () => {
  const base = { serverId: "srv_a", label: "devbox", connection: { type: "directTcp" as const, endpoint: "a:6767" } };
  const first = toAppHostRecords([base], { appId: "app-a", now: "2026-09-16T08:00:00.000Z" });
  const resync = toAppHostRecords([base], { appId: "app-a", now: "2026-09-16T09:00:00.000Z" });
  let merged = mergeAppHostRecords(first, resync, "app-a", new Set());
  assert.equal(merged[0]?.syncedAt, "2026-09-16T08:00:00.000Z");
  const moved = toAppHostRecords(
    [{ ...base, connection: { type: "directTcp", endpoint: "a-new:6767" } }],
    { appId: "app-a", now: "2026-09-16T10:00:00.000Z" },
  );
  merged = mergeAppHostRecords(merged, moved, "app-a", new Set());
  assert.equal(merged[0]?.syncedAt, "2026-09-16T10:00:00.000Z");
});

test("claims pre-partition records it lists and keeps unclaimed ones", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-app-hosts-legacy-"));
  process.env.PASEO_HOME = home;
  const { writeAppHosts: writeFresh, readAppHosts: readFresh } = await import(
    `./app-hosts?test=${Date.now()}legacy`
  );
  writeFresh([{ serverId: "srv_old", label: "old", connection: { type: "directTcp" as const, endpoint: "old:6767" } }], {});
  // An app whose registry knows nothing about the legacy host keeps it instead of wiping it.
  writeFresh([{ serverId: "srv_new", label: "new", connection: { type: "directTcp" as const, endpoint: "new:6767" } }], {
    appId: "app-a",
  });
  let records = readFresh();
  assert.deepEqual(records.map((record: { name: string }) => record.name).sort(), ["new", "old"]);
  // An app that lists the legacy daemon claims it into its own partition.
  writeFresh([{ serverId: "srv_old", label: "old", connection: { type: "directTcp" as const, endpoint: "old:6767" } }], {
    appId: "app-b",
  });
  records = readFresh();
  assert.deepEqual(records.map((record: { name: string }) => record.name).sort(), ["new", "old"]);
  assert.equal(records.find((record: { serverId: string }) => record.serverId === "srv_old")?.appId, "app-b");
  // The claiming app can then remove it; other partitions are untouched.
  writeFresh([], { appId: "app-b" });
  records = readFresh();
  assert.deepEqual(records.map((record: { name: string }) => record.name), ["new"]);
});

test("skips entries without a reproducible connection but keeps their local label", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-local-name-"));
  process.env.PASEO_HOME = home;
  const { writeAppHosts: writeFresh, readLocalHostName: readName } = await import(
    `./app-hosts?test=${Date.now()}local`
  );
  const result = writeFresh(
    [
      { serverId: "srv_local", label: "MacBookPro" },
      { serverId: "srv_a", label: "devbox", connection: { type: "directTcp" as const, endpoint: "a:6767" } },
    ],
    { localServerId: "srv_local" },
  );
  assert.deepEqual(result, { synced: 1, changed: true });
  assert.equal(readName(), "MacBookPro");
});

test("clears the persisted local name when the mirror drops the local profile", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-local-name-clear-"));
  process.env.PASEO_HOME = home;
  const { writeAppHosts: writeFresh, readLocalHostName: readName } = await import(
    `./app-hosts?test=${Date.now()}clear`
  );
  writeFresh([{ serverId: "srv_local", label: "MacBookPro" }], {
    appId: "app-desktop",
    localServerId: "srv_local",
  });
  assert.equal(readName(), "MacBookPro");
  const result = writeFresh([], { appId: "app-desktop", localServerId: "srv_local" });
  assert.equal(result.changed, true);
  assert.equal(readName(), null);
});

test("preserves desktop mirror and local name when a legacy app syncs an empty mirror", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-local-name-preserve-"));
  const originalPaseoHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const { writeAppHosts: writeFresh, readAppHosts: readFresh, readLocalHostName: readName } = await import(
      `./app-hosts?test=${Date.now()}preserve`
    );
    assert.deepEqual(
      writeFresh(
        [
          { serverId: "srv_local", label: "MacBookPro" },
          { serverId: "srv_devbox", label: "devbox", connection: { type: "directTcp" as const, endpoint: "devbox:6767" } },
        ],
        { appId: "app-desktop", localServerId: "srv_local" },
      ),
      { synced: 1, changed: true },
    );
    const hostsFile = join(home, "plugin-data", "paseo-kanban", "app-hosts.json");
    const localNameFile = join(home, "plugin-data", "paseo-kanban", "local-host.json");
    const hostsBefore = readFileSync(hostsFile, "utf8");
    const localNameBefore = readFileSync(localNameFile, "utf8");
    assert.equal(readName(), "MacBookPro");

    // Mobile native / pre-partition clients have no appId and send an empty mirror.
    assert.deepEqual(writeFresh([], { localServerId: "srv_local" }), { synced: 1, changed: false });
    assert.deepEqual(
      readFresh().map((record: { appId: string; serverId: string; name: string }) => ({
        appId: record.appId,
        serverId: record.serverId,
        name: record.name,
      })),
      [{ appId: "app-desktop", serverId: "srv_devbox", name: "devbox" }],
    );
    assert.equal(readName(), "MacBookPro");
    assert.equal(readFileSync(hostsFile, "utf8"), hostsBefore);
    assert.equal(readFileSync(localNameFile, "utf8"), localNameBefore);
  } finally {
    if (originalPaseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalPaseoHome;
  }
});

test("merges no-appId syncs into the empty partition without touching named partitions", () => {
  const previous = [
    ...toAppHostRecords(
      [{ serverId: "srv_shared", label: "shared", connection: { type: "directTcp", endpoint: "shared:6767" } }],
      { appId: "app-desktop", now: "2026-09-16T08:00:00.000Z" },
    ),
    ...toAppHostRecords(
      [{ serverId: "srv_other", label: "other", connection: { type: "directTcp", endpoint: "other:6767" } }],
      { appId: "app-laptop", now: "2026-09-16T08:00:00.000Z" },
    ),
    ...toAppHostRecords(
      [{ serverId: "srv_stale", label: "stale", connection: { type: "directTcp", endpoint: "stale:6767" } }],
      { now: "2026-09-16T08:00:00.000Z" },
    ),
  ];
  const incoming = toAppHostRecords(
    [
      {
        serverId: "srv_shared",
        label: "shared-legacy",
        connection: { type: "relay", relayEndpoint: "relay:443", daemonPublicKeyB64: "pk" },
      },
      { serverId: "srv_legacy", label: "legacy", connection: { type: "directTcp", endpoint: "legacy:6767" } },
    ],
    { now: "2026-09-16T09:00:00.000Z" },
  );
  const merged = mergeAppHostRecords(previous, incoming, "", new Set());
  const byServerId = new Map(merged.map((record) => [record.serverId, record]));
  assert.deepEqual([...byServerId.keys()].sort(), ["srv_legacy", "srv_other", "srv_shared"]);
  // The named partitions keep their records, including ownership of the shared daemon.
  assert.equal(byServerId.get("srv_shared")?.appId, "app-desktop");
  assert.ok(byServerId.get("srv_shared")?.host.startsWith("tcp://"));
  assert.equal(byServerId.get("srv_other")?.appId, "app-laptop");
  // The "" partition is replaced: the stale pre-partition record is dropped.
  assert.equal(byServerId.get("srv_legacy")?.appId, "");
  assert.equal(byServerId.get("srv_stale"), undefined);
});

test("keeps named partitions when a no-appId sync writes non-empty entries", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-app-hosts-legacy-partition-"));
  const originalPaseoHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const { writeAppHosts: writeFresh, readAppHosts: readFresh } = await import(
      `./app-hosts?test=${Date.now()}legacy-partition`
    );
    writeFresh(
      [{ serverId: "srv_stale", label: "stale", connection: { type: "directTcp" as const, endpoint: "stale:6767" } }],
      {},
    );
    writeFresh(
      [{ serverId: "srv_shared", label: "shared", connection: { type: "directTcp" as const, endpoint: "shared:6767" } }],
      { appId: "app-desktop" },
    );
    const result = writeFresh(
      [
        {
          serverId: "srv_shared",
          label: "shared-legacy",
          connection: { type: "directTcp" as const, endpoint: "shared-legacy:6767" },
        },
        { serverId: "srv_legacy", label: "legacy", connection: { type: "directTcp" as const, endpoint: "legacy:6767" } },
      ],
      {},
    );
    assert.deepEqual(result, { synced: 2, changed: true });
    const records = readFresh();
    assert.deepEqual(
      records
        .map((record: { appId: string; serverId: string }) => `${record.appId}:${record.serverId}`)
        .sort(),
      [":srv_legacy", "app-desktop:srv_shared"],
    );
    const shared = records.find((record: { serverId: string }) => record.serverId === "srv_shared");
    assert.equal(shared?.name, "shared");
    assert.equal(shared?.host, "tcp://shared:6767");
    const legacy = records.find((record: { serverId: string }) => record.serverId === "srv_legacy");
    assert.equal(legacy?.appId, "");
    assert.equal(legacy?.name, "legacy");
  } finally {
    if (originalPaseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = originalPaseoHome;
  }
});

test("readAppHosts tolerates a corrupt mirror file", async () => {
  const home = mkdtempSync(join(tmpdir(), "paseo-kanban-app-hosts-corrupt-"));
  process.env.PASEO_HOME = home;
  const { writeAppHosts: writeFresh, readAppHosts: readFresh } = await import(`./app-hosts?test=${Date.now()}c`);
  writeFresh(
    [{ serverId: "srv_a", label: "devbox", connection: { type: "directTcp" as const, endpoint: "a:6767" } }],
    {},
  );
  const file = join(home, "plugin-data", "paseo-kanban", "app-hosts.json");
  assert.equal(readFresh().length, 1);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(file, "not json");
  assert.deepEqual(readFresh(), []);
});
