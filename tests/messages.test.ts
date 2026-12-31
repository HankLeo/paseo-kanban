import assert from "node:assert/strict";
import test from "node:test";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { describeRelativeTime, formatShortDate } from "../client/i18n";
import en from "../client/locales/en.json";
import zhCN from "../client/locales/zh-CN.json";
import { messages } from "../client/messages";

const SINGULAR_ZH_CASES = [
  ["hostCount", "1 台主机"],
  ["sessionCount", "1 个会话"],
  ["timeMinutes", "1分钟"],
  ["timeHours", "1小时"],
  ["timeDays", "1天"],
  ["workerWorking", "1 运行中"],
  ["planBlocking", "1 阻塞"],
  ["workerPermissions", "1 待批"],
] as const;

function flatten(resource: Record<string, unknown>, prefix = ""): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(resource)) {
    assert.ok(key.length > 0, "translation keys must not be empty");
    assert.ok(!key.includes("."), `translation key must not contain a dot: ${key}`);
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      entries.set(path, value);
    } else {
      assert.ok(value !== null && typeof value === "object" && !Array.isArray(value));
      for (const [nestedKey, nestedValue] of flatten(value as Record<string, unknown>, path)) {
        entries.set(nestedKey, nestedValue);
      }
    }
  }
  return entries;
}

function placeholders(value: string): string[] {
  return [
    ...new Set([...value.matchAll(/{{-?\s*([^},\s]+)(?:[^}]*)}}/g)].map((match) => match[1])),
  ].sort();
}

function localeSource(initial: string) {
  let locale = initial;
  const listeners = new Set<() => void>();
  return {
    getLocale: () => locale,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: string) {
      locale = next;
      for (const listener of listeners) listener();
    },
  };
}

test("en and zh-CN resources cover the same keys with matching placeholders", () => {
  const english = flatten(en);
  const chinese = flatten(zhCN);
  assert.ok(english.size > 0);
  for (const [key, value] of chinese) {
    const source = english.get(key);
    assert.ok(source !== undefined, `zh-CN key is missing from en: ${key}`);
    assert.ok(value.trim().length > 0, `zh-CN value is empty: ${key}`);
    assert.deepEqual(placeholders(value), placeholders(source), `placeholders differ: ${key}`);
  }
  for (const key of english.keys()) {
    if (chinese.has(key)) continue;
    const base = key.replace(/_(zero|one|two|few|many)$/, "");
    assert.ok(chinese.has(`${base}_other`), `zh-CN is missing a translation for: ${key}`);
  }
});

test("messages resolve in English and Simplified Chinese", () => {
  const source = localeSource("en");
  const runtime = new PluginTranslationRuntime(source);
  assert.equal(runtime.t(messages, "title"), "Kanban");
  assert.equal(runtime.t(messages, "openCommand"), "Open kanban board");
  assert.equal(runtime.t(messages, "hostCount", { count: 1 }), "1 host");
  assert.equal(runtime.t(messages, "hostCount", { count: 2 }), "2 hosts");
  assert.equal(runtime.t(messages, "timeMinutes", { count: 5 }), "5m");
  assert.equal(runtime.t(messages, "workerWorking", { count: 1 }), "1 running");
  assert.equal(runtime.t(messages, "hideSubagents"), "Hide sub-sessions (keep worker topology)");
  assert.equal(runtime.t(messages, "subagentBadge"), "Subagent");
  assert.equal(
    runtime.t(messages, "summary", {
      hosts: runtime.t(messages, "hostCount", { count: 2 }),
      sessions: runtime.t(messages, "sessionCount", { count: 37 }),
    }),
    "2 hosts · 37 sessions",
  );

  source.set("zh-CN");
  assert.equal(runtime.t(messages, "title"), "看板");
  assert.equal(runtime.t(messages, "openCommand"), "打开看板");
  assert.equal(runtime.t(messages, "hostCount", { count: 2 }), "2 台主机");
  assert.equal(runtime.t(messages, "sessionCount", { count: 37 }), "37 个会话");
  assert.equal(runtime.t(messages, "timeMinutes", { count: 5 }), "5分钟");
  assert.equal(runtime.t(messages, "workerWorking", { count: 2 }), "2 运行中");
  assert.equal(
    runtime.t(messages, "summary", {
      hosts: runtime.t(messages, "hostCount", { count: 2 }),
      sessions: runtime.t(messages, "sessionCount", { count: 37 }),
    }),
    "2 台主机 · 37 个会话",
  );
  assert.equal(
    runtime.t(messages, "viewAccessibility", { view: runtime.t(messages, "viewSwimlane") }),
    "泳道视图",
  );
  assert.equal(runtime.t(messages, "activityWaiting"), "等待回复");
  assert.equal(runtime.t(messages, "activityUnread"), "已完成（未读）");
  assert.equal(runtime.t(messages, "hideSubagents"), "隐藏子会话（保留 Worker 拓扑）");
  assert.equal(runtime.t(messages, "subagentBadge"), "子会话");
  runtime.dispose();
});

test("describeRelativeTime breaks timestamps into locale-neutral parts", () => {
  const now = 1_000_000_000_000;
  assert.deepEqual(describeRelativeTime(0, now), { kind: "empty" });
  assert.deepEqual(describeRelativeTime(now - 10_000, now), { kind: "now" });
  assert.deepEqual(describeRelativeTime(now - 5 * 60_000, now), { kind: "minutes", count: 5 });
  assert.deepEqual(describeRelativeTime(now - 2 * 3_600_000, now), { kind: "hours", count: 2 });
  assert.deepEqual(describeRelativeTime(now - 3 * 86_400_000, now), { kind: "days", count: 3 });
  assert.deepEqual(describeRelativeTime(now - 10 * 86_400_000, now), {
    kind: "date",
    timestampMs: now - 10 * 86_400_000,
  });
});

test("zh-CN singular counts render in Chinese", () => {
  const source = localeSource("zh-CN");
  const runtime = new PluginTranslationRuntime(source);
  for (const [key, expected] of SINGULAR_ZH_CASES) {
    assert.equal(runtime.t(messages, key, { count: 1 }), expected);
  }
  runtime.dispose();
});

test("zh-CN singular counts stay Chinese without Chinese Intl.PluralRules data", () => {
  const source = localeSource("zh-CN");
  const originalDescriptor = Object.getOwnPropertyDescriptor(Intl, "PluralRules");
  let pluralRuleRequests = 0;
  Object.defineProperty(Intl, "PluralRules", {
    configurable: true,
    writable: true,
    value: class {
      constructor() {
        pluralRuleRequests += 1;
        throw new RangeError("Unsupported locale for plural rules");
      }
    },
  });
  try {
    const runtime = new PluginTranslationRuntime(source);
    for (const [key, expected] of SINGULAR_ZH_CASES) {
      assert.equal(runtime.t(messages, key, { count: 1 }), expected);
    }
    assert.ok(pluralRuleRequests > 0, "expected plural rules lookup to hit the stub");
    runtime.dispose();
  } finally {
    if (originalDescriptor) Object.defineProperty(Intl, "PluralRules", originalDescriptor);
    else Reflect.deleteProperty(Intl, "PluralRules");
  }
});

test("formatShortDate reuses locale formatters and falls back for invalid locales", () => {
  const timestamp = Date.UTC(2026, 8, 14, 12);
  assert.match(formatShortDate(timestamp, "en-US"), /Sep/);
  assert.match(formatShortDate(timestamp, "zh-CN"), /9月/);
  assert.equal(formatShortDate(timestamp, "en-US"), formatShortDate(timestamp, "en-US"));
  assert.equal(typeof formatShortDate(timestamp, "not a locale !!!"), "string");
});
