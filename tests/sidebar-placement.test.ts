import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPACT_SIDEBAR_MAX_WIDTH,
  bindSidebarPlacement,
  isNativeSidebarPlatform,
  resolveSidebarSection,
  type SidebarPlacementInput,
  type SidebarSection,
} from "../client/sidebar-placement";

test("compact threshold matches Paseo's 600pt compact viewport width", () => {
  assert.equal(COMPACT_SIDEBAR_MAX_WIDTH, 600);
  assert.equal(isNativeSidebarPlatform("ios"), true);
  assert.equal(isNativeSidebarPlatform("android"), true);
  assert.equal(isNativeSidebarPlatform("web"), false);
  assert.equal(isNativeSidebarPlatform("macos"), false);
});

test("resolveSidebarSection places entries by platform and compact/wide viewport", () => {
  const cases: Array<[string, SidebarPlacementInput, SidebarSection]> = [
    ["iPhone portrait (compact)", { platform: "ios", width: 390, isPad: false }, "header"],
    ["iPhone wide landscape (>=600 wide)", { platform: "ios", width: 844, isPad: false }, "footer"],
    ["iPad portrait 768 (wide)", { platform: "ios", width: 768, isPad: true }, "footer"],
    ["iPad 820 (wide)", { platform: "ios", width: 820, isPad: true }, "footer"],
    ["iPad landscape 1024 (wide)", { platform: "ios", width: 1024, isPad: true }, "footer"],
    ["iPad Pro 1194 (wide)", { platform: "ios", width: 1194, isPad: true }, "footer"],
    ["iPad Slide Over 375 (compact)", { platform: "ios", width: 375, isPad: true }, "header"],
    ["iPad startup width 0 fallback", { platform: "ios", width: 0, isPad: true }, "footer"],
    ["iPhone startup width 0 fallback", { platform: "ios", width: 0, isPad: false }, "header"],
    ["iPad NaN width fallback", { platform: "ios", width: Number.NaN, isPad: true }, "footer"],
    ["iPhone negative width fallback", { platform: "ios", width: -1, isPad: false }, "header"],
    ["compact boundary 599", { platform: "ios", width: 599, isPad: false }, "header"],
    ["wide boundary 600", { platform: "ios", width: 600, isPad: false }, "footer"],
    ["Android phone", { platform: "android", width: 390 }, "header"],
    ["Android tablet wide", { platform: "android", width: 800 }, "footer"],
    ["Web wide", { platform: "web", width: 1280 }, "footer"],
    ["Web narrow", { platform: "web", width: 390 }, "footer"],
  ];

  for (const [name, input, expected] of cases) {
    assert.equal(resolveSidebarSection(input), expected, name);
  }
});

type Harness = ReturnType<typeof createHarness>;

interface HarnessOptions {
  readonly failRegister?: (section: SidebarSection) => boolean;
  readonly throwOnUnsubscribe?: boolean;
}

function createHarness(input: SidebarPlacementInput, options: HarnessOptions = {}) {
  const events: string[] = [];
  const activeItems = new Set<string>();
  let capturedListener: ((width: number) => void) | null = null;
  let listening = false;

  const register = (section: SidebarSection) => () => {
    if (options.failRegister?.(section)) {
      events.push(`fail:${section}`);
      throw new Error(`register ${section} failed`);
    }
    const key = `${section}:${events.length}`;
    events.push(`add:${section}`);
    activeItems.add(key);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      events.push(`remove:${section}`);
      activeItems.delete(key);
    };
  };

  const binding = bindSidebarPlacement({
    platform: input.platform,
    width: input.width,
    isPad: input.isPad,
    registerHeader: register("header"),
    registerFooter: register("footer"),
    subscribeDimensions: (onWidthChange) => {
      events.push("subscribe");
      capturedListener = onWidthChange;
      listening = true;
      return () => {
        events.push("unsubscribe");
        listening = false;
        if (options.throwOnUnsubscribe) throw new Error("unsubscribe failed");
      };
    },
  });

  return {
    binding,
    events,
    activeCount: () => activeItems.size,
    hasListener: () => listening,
    emitWidth(width: number) {
      if (listening) capturedListener?.(width);
    },
    deliverLateWidth(width: number) {
      capturedListener?.(width);
    },
  };
}

test("bindSidebarPlacement registers exactly one item initially", () => {
  const iphone = createHarness({ platform: "ios", width: 390, isPad: false });
  assert.deepEqual(iphone.events, ["add:header", "subscribe"]);
  assert.equal(iphone.activeCount(), 1);
  assert.equal(iphone.binding.getSection(), "header");

  const ipad = createHarness({ platform: "ios", width: 1024, isPad: true });
  assert.deepEqual(ipad.events, ["add:footer", "subscribe"]);
  assert.equal(ipad.activeCount(), 1);
  assert.equal(ipad.binding.getSection(), "footer");

  const web = createHarness({ platform: "web", width: 390 });
  assert.deepEqual(web.events, ["add:footer"]);
  assert.equal(web.activeCount(), 1);
  assert.equal(web.binding.getSection(), "footer");
  assert.equal(web.hasListener(), false);
});

test("bindSidebarPlacement ignores width changes that stay on the same side of 600", () => {
  const ipad = createHarness({ platform: "ios", width: 1024, isPad: true });
  const initialEvents = [...ipad.events];

  ipad.emitWidth(834);
  ipad.emitWidth(601);
  assert.deepEqual(ipad.events, initialEvents);
  assert.equal(ipad.activeCount(), 1);
  assert.equal(ipad.binding.getSection(), "footer");

  const iphone = createHarness({ platform: "ios", width: 390, isPad: false });
  const phoneEvents = [...iphone.events];
  iphone.emitWidth(320);
  iphone.emitWidth(599);
  assert.deepEqual(iphone.events, phoneEvents);
  assert.equal(iphone.activeCount(), 1);
  assert.equal(iphone.binding.getSection(), "header");
});

test("bindSidebarPlacement registers the new item before removing the old one across 600", () => {
  const ipad = createHarness({ platform: "ios", width: 1024, isPad: true });
  assert.equal(ipad.binding.getSection(), "footer");

  ipad.emitWidth(375);
  assert.equal(ipad.binding.getSection(), "header");
  assert.equal(ipad.activeCount(), 1);
  assert.deepEqual(ipad.events.slice(2), ["add:header", "remove:footer"]);

  ipad.emitWidth(1024);
  assert.equal(ipad.binding.getSection(), "footer");
  assert.equal(ipad.activeCount(), 1);
  assert.deepEqual(ipad.events.slice(2), [
    "add:header",
    "remove:footer",
    "add:footer",
    "remove:header",
  ]);
});

test("bindSidebarPlacement can switch a phone from compact to wide and back", () => {
  const phone = createHarness({ platform: "ios", width: 390, isPad: false });
  phone.emitWidth(844);
  assert.equal(phone.binding.getSection(), "footer");
  assert.equal(phone.activeCount(), 1);

  phone.emitWidth(390);
  assert.equal(phone.binding.getSection(), "header");
  assert.equal(phone.activeCount(), 1);
  assert.deepEqual(phone.events.filter((event) => event !== "subscribe"), [
    "add:header",
    "add:footer",
    "remove:header",
    "add:header",
    "remove:footer",
  ]);
});

test("bindSidebarPlacement dispose removes the current item, unsubscribes and ignores late events", () => {
  const ipad = createHarness({ platform: "ios", width: 1024, isPad: true });
  ipad.emitWidth(375);
  const eventsBeforeDispose = [...ipad.events];

  ipad.binding.dispose();
  assert.equal(ipad.binding.getSection(), null);
  assert.equal(ipad.activeCount(), 0);
  assert.equal(ipad.hasListener(), false);
  assert.deepEqual(ipad.events.slice(eventsBeforeDispose.length), ["unsubscribe", "remove:header"]);

  const eventsAfterDispose = [...ipad.events];
  ipad.deliverLateWidth(1024);
  ipad.deliverLateWidth(375);
  ipad.binding.syncCompact(true);
  ipad.binding.syncCompact(false);
  ipad.binding.dispose();
  assert.deepEqual(ipad.events, eventsAfterDispose);
});

test("bindSidebarPlacement does not subscribe on web or desktop", () => {
  for (const platform of ["web", "macos", "windows"]) {
    const harness = createHarness({ platform, width: 390 });
    assert.deepEqual(harness.events, ["add:footer"], platform);
    assert.equal(harness.hasListener(), false, platform);
    assert.equal(harness.activeCount(), 1, platform);
  }
});

test("bindSidebarPlacement ignores invalid runtime widths without flickering", () => {
  const ipadCompact = createHarness({ platform: "ios", width: 375, isPad: true });
  const initialEvents = [...ipadCompact.events];
  ipadCompact.emitWidth(0);
  ipadCompact.emitWidth(Number.NaN);
  ipadCompact.emitWidth(-10);
  ipadCompact.emitWidth(375);
  assert.deepEqual(ipadCompact.events, initialEvents);
  assert.equal(ipadCompact.binding.getSection(), "header");
  assert.equal(ipadCompact.activeCount(), 1);

  const ipadWide = createHarness({ platform: "ios", width: 1024, isPad: true });
  const wideEvents = [...ipadWide.events];
  ipadWide.emitWidth(0);
  ipadWide.emitWidth(Number.NaN);
  ipadWide.emitWidth(-1);
  assert.deepEqual(ipadWide.events, wideEvents);
  assert.equal(ipadWide.binding.getSection(), "footer");
  assert.equal(ipadWide.activeCount(), 1);
});

test("bindSidebarPlacement syncCompact corrects placement on native platforms only", () => {
  const ipad = createHarness({ platform: "ios", width: 1024, isPad: true });
  ipad.binding.syncCompact(true);
  assert.equal(ipad.binding.getSection(), "header");
  assert.equal(ipad.activeCount(), 1);
  assert.deepEqual(ipad.events.slice(2), ["add:header", "remove:footer"]);

  const afterCompact = [...ipad.events];
  ipad.binding.syncCompact(true);
  assert.deepEqual(ipad.events, afterCompact);

  ipad.binding.syncCompact(false);
  assert.equal(ipad.binding.getSection(), "footer");
  assert.equal(ipad.activeCount(), 1);
  assert.deepEqual(ipad.events.slice(afterCompact.length), ["add:footer", "remove:header"]);

  const phone = createHarness({ platform: "ios", width: 390, isPad: false });
  phone.binding.syncCompact(false);
  assert.equal(phone.binding.getSection(), "footer");
  assert.equal(phone.activeCount(), 1);
  const afterWide = [...phone.events];
  phone.binding.syncCompact(false);
  assert.deepEqual(phone.events, afterWide);

  const androidTablet = createHarness({ platform: "android", width: 800 });
  androidTablet.binding.syncCompact(true);
  assert.equal(androidTablet.binding.getSection(), "header");
  assert.equal(androidTablet.activeCount(), 1);

  for (const platform of ["web", "macos", "windows"]) {
    const nonNative = createHarness({ platform, width: 390 });
    const initialEvents = [...nonNative.events];
    nonNative.binding.syncCompact(true);
    nonNative.binding.syncCompact(false);
    assert.equal(nonNative.binding.getSection(), "footer", platform);
    assert.equal(nonNative.activeCount(), 1, platform);
    assert.deepEqual(nonNative.events, initialEvents, platform);
  }
});

test("bindSidebarPlacement surfaces initial registration errors to the host", () => {
  assert.throws(
    () =>
      createHarness(
        { platform: "ios", width: 390, isPad: false },
        { failRegister: () => true },
      ),
    /register header failed/,
  );
});

test("bindSidebarPlacement keeps the old entry when replacement registration throws", () => {
  let failHeader = true;
  const ipad = createHarness(
    { platform: "ios", width: 1024, isPad: true },
    { failRegister: (section) => section === "header" && failHeader },
  );
  const originalWarn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    assert.doesNotThrow(() => ipad.emitWidth(375));
    assert.equal(ipad.binding.getSection(), "footer");
    assert.equal(ipad.activeCount(), 1);
    assert.deepEqual(ipad.events.slice(2), ["fail:header"]);
    assert.equal(warnings.length, 1);

    assert.doesNotThrow(() => ipad.binding.syncCompact(true));
    assert.equal(ipad.binding.getSection(), "footer");
    assert.equal(ipad.activeCount(), 1);
    assert.deepEqual(ipad.events.slice(2), ["fail:header", "fail:header"]);

    failHeader = false;
    assert.doesNotThrow(() => ipad.binding.syncCompact(true));
    assert.equal(ipad.binding.getSection(), "header");
    assert.equal(ipad.activeCount(), 1);
    assert.deepEqual(ipad.events.slice(2), [
      "fail:header",
      "fail:header",
      "add:header",
      "remove:footer",
    ]);
  } finally {
    console.warn = originalWarn;
  }
});

test("bindSidebarPlacement dispose still removes the entry when unsubscribing throws", () => {
  const ipad = createHarness(
    { platform: "ios", width: 1024, isPad: true },
    { throwOnUnsubscribe: true },
  );
  assert.throws(() => ipad.binding.dispose(), /unsubscribe failed/);
  assert.equal(ipad.binding.getSection(), null);
  assert.equal(ipad.activeCount(), 0);
  assert.equal(ipad.hasListener(), false);
  const eventsAfterDispose = [...ipad.events];
  assert.deepEqual(eventsAfterDispose, [
    "add:footer",
    "subscribe",
    "unsubscribe",
    "remove:footer",
  ]);
  assert.doesNotThrow(() => ipad.binding.dispose());
  assert.deepEqual(ipad.events, eventsAfterDispose);
});
