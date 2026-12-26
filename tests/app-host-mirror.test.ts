import assert from "node:assert/strict";
import test from "node:test";
import {
  readMirrorPayload,
  type AppHostMirrorStorage,
  type AppHostSyncEntry,
} from "../client/app-host-mirror";

const REGISTRY_KEY = "@paseo:daemon-registry";
const APP_INSTANCE_KEY = "@paseo:kanban:app-instance";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      values.set(key, value);
    },
  };
}

test("skips mirroring on native platforms without touching storage", () => {
  for (const platform of ["ios", "android"]) {
    let storageCalls = 0;
    const result = readMirrorPayload({
      platform,
      getStorage: () => {
        storageCalls += 1;
        throw new Error("storage should not be accessed");
      },
    });
    assert.equal(result, null, platform);
    assert.equal(storageCalls, 0, platform);
  }
});

test("returns null when storage access throws", () => {
  assert.equal(
    readMirrorPayload({
      platform: "web",
      getStorage: () => {
        throw new Error("SecurityError");
      },
    }),
    null,
  );

  const getItemThrows: AppHostMirrorStorage = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {},
  };
  assert.equal(readMirrorPayload({ platform: "web", getStorage: () => getItemThrows }), null);

  const appIdGetItemThrows: AppHostMirrorStorage = {
    getItem(key) {
      if (key === REGISTRY_KEY) return "[]";
      throw new Error("SecurityError");
    },
    setItem() {},
  };
  assert.equal(readMirrorPayload({ platform: "web", getStorage: () => appIdGetItemThrows }), null);

  const setItemThrows: AppHostMirrorStorage = {
    getItem(key) {
      return key === REGISTRY_KEY ? "[]" : null;
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  assert.equal(readMirrorPayload({ platform: "web", getStorage: () => setItemThrows }), null);
});

test("returns null when the registry is missing or malformed", () => {
  const cases: Array<[name: string, registry: string | null]> = [
    ["missing key", null],
    ["corrupt json", "{not json"],
    ["non-array object", "{}"],
    ["non-array null", "null"],
  ];
  for (const [name, registry] of cases) {
    const storage = memoryStorage(registry === null ? {} : { [REGISTRY_KEY]: registry });
    assert.equal(readMirrorPayload({ platform: "web", getStorage: () => storage }), null, name);
    // Unreadable registries must not create an app instance id as a side effect.
    assert.equal(storage.getItem(APP_INSTANCE_KEY), null, name);
  }
});

test("returns a persisted appId with empty hosts for a valid empty registry", () => {
  const storage = memoryStorage({ [REGISTRY_KEY]: "[]" });
  const first = readMirrorPayload({ platform: "web", getStorage: () => storage });
  assert.ok(first);
  assert.deepEqual(first.hosts, []);
  assert.match(first.appId, /^[A-Za-z0-9_-]{8,64}$/);
  assert.equal(storage.getItem(APP_INSTANCE_KEY), first.appId);

  const second = readMirrorPayload({ platform: "web", getStorage: () => storage });
  assert.ok(second);
  assert.equal(second.appId, first.appId);
  assert.deepEqual(second.hosts, []);
});

test("returns null for a non-empty registry with no valid entries", () => {
  const cases: Array<[name: string, registry: string]> = [
    ["array of invalid objects", "[null, {}]"],
    ["blank serverId", '[{"serverId":"   "}]'],
  ];
  for (const [name, registry] of cases) {
    const storage = memoryStorage({ [REGISTRY_KEY]: registry });
    assert.equal(readMirrorPayload({ platform: "web", getStorage: () => storage }), null, name);
    assert.equal(storage.getItem(APP_INSTANCE_KEY), null, name);
  }
});

test("reads profiles in priority order with a stable persisted appId", () => {
  const registry = [
    {
      serverId: "srv_tcp",
      label: " devbox ",
      connections: [
        { id: "ssh", type: "remoteSsh", host: "devbox" },
        { id: "loop", type: "directTcp", endpoint: "127.0.0.1:6767" },
        { id: "tcp", type: "directTcp", endpoint: "devbox:6767", useTls: true, password: "secret" },
        { id: "relay", type: "relay", relayEndpoint: "relay:443", daemonPublicKeyB64: "pk" },
      ],
    },
    {
      serverId: "srv_relay",
      label: "relay box",
      preferredConnectionId: "relay2",
      connections: [
        { id: "loop", type: "directTcp", endpoint: "localhost:6767" },
        { id: "relay1", type: "relay", relayEndpoint: "relay1:443", daemonPublicKeyB64: "pk1" },
        { id: "relay2", type: "relay", relayEndpoint: "relay2:443", daemonPublicKeyB64: "pk2", useTls: false },
      ],
    },
    { serverId: "srv_local", label: "MacBookPro" },
    { serverId: "   ", label: "ignored" },
  ];
  const storage = memoryStorage({ [REGISTRY_KEY]: JSON.stringify(registry) });
  const first = readMirrorPayload({ platform: "web", getStorage: () => storage });
  assert.ok(first);
  assert.equal(storage.getItem(APP_INSTANCE_KEY), first.appId);

  const expectedHosts: AppHostSyncEntry[] = [
    {
      serverId: "srv_tcp",
      label: "devbox",
      connection: { type: "directTcp", endpoint: "devbox:6767", useTls: true, password: "secret" },
    },
    {
      serverId: "srv_relay",
      label: "relay box",
      connection: { type: "relay", relayEndpoint: "relay2:443", useTls: false, daemonPublicKeyB64: "pk2" },
    },
    { serverId: "srv_local", label: "MacBookPro" },
  ];
  assert.deepEqual(first.hosts, expectedHosts);

  const second = readMirrorPayload({ platform: "web", getStorage: () => storage });
  assert.ok(second);
  assert.equal(second.appId, first.appId);
  assert.deepEqual(second.hosts, expectedHosts);
});

test("omits loopback connections when mirroring to a remote target daemon", () => {
  const registry = [
    {
      serverId: "srv_home",
      label: "Hanks-MacBook-Pro.local",
      connections: [
        { id: "sock", type: "directSocket", path: "/tmp/paseo.sock" },
        { id: "loop", type: "directTcp", endpoint: "localhost:6767" },
      ],
    },
    {
      serverId: "srv_work",
      label: "Work-MBP",
      connections: [
        { id: "relay", type: "relay", relayEndpoint: "relay.paseo.sh:443", useTls: true, daemonPublicKeyB64: "pk-work" },
      ],
    },
    {
      serverId: "srv_cloud",
      label: "Sandbox",
      connections: [
        { id: "tcp", type: "directTcp", endpoint: "sandbox.example.test:443", useTls: true },
      ],
    },
  ];
  const storage = memoryStorage({ [REGISTRY_KEY]: JSON.stringify(registry) });
  const payload = readMirrorPayload({
    platform: "web",
    targetServerId: "srv_work",
    getStorage: () => storage,
  });
  assert.ok(payload);
  assert.deepEqual(payload.hosts, [
    // Loopback-only local daemon omits its connection so it cannot poison the remote daemon.
    { serverId: "srv_home", label: "Hanks-MacBook-Pro.local" },
    {
      serverId: "srv_work",
      label: "Work-MBP",
      connection: { type: "relay", relayEndpoint: "relay.paseo.sh:443", useTls: true, daemonPublicKeyB64: "pk-work" },
    },
    {
      serverId: "srv_cloud",
      label: "Sandbox",
      connection: { type: "directTcp", endpoint: "sandbox.example.test:443", useTls: true },
    },
  ]);

  // Unknown targetServerId is also treated as remote and never forwards loopback endpoints.
  const unknownTarget = readMirrorPayload({
    platform: "web",
    targetServerId: "srv_unknown",
    getStorage: () => storage,
  });
  assert.ok(unknownTarget);
  assert.equal(unknownTarget.hosts.find((h) => h.serverId === "srv_home")?.connection, undefined);
});

test("allows loopback connections for sibling daemons when the target daemon is local", () => {
  const registry = [
    {
      serverId: "srv_local",
      label: "Work-MBP",
      connections: [{ id: "sock", type: "directSocket", path: "/tmp/paseo.sock" }],
    },
    {
      serverId: "srv_sibling",
      label: "Local-Test",
      connections: [{ id: "loop2", type: "directTcp", endpoint: "127.0.0.1:6768" }],
    },
  ];
  const storage = memoryStorage({ [REGISTRY_KEY]: JSON.stringify(registry) });
  const payload = readMirrorPayload({
    platform: "web",
    targetServerId: "srv_local",
    getStorage: () => storage,
  });
  assert.ok(payload);
  assert.deepEqual(payload.hosts, [
    { serverId: "srv_local", label: "Work-MBP" },
    {
      serverId: "srv_sibling",
      label: "Local-Test",
      connection: { type: "directTcp", endpoint: "127.0.0.1:6768" },
    },
  ]);
});
