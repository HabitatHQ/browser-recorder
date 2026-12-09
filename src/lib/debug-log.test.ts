import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as DebugLogModule from "./debug-log";
import type { DebugLog } from "./debug-log";

let stored: Record<string, unknown>;
let debug: typeof DebugLogModule;
let storage: {
  get: Mock<(key: string) => Promise<Record<string, unknown>>>;
  set: Mock<(changes: Record<string, unknown>) => Promise<void>>;
};

// Reloading the module intentionally simulates a new background service worker.
beforeEach(async () => {
  vi.resetModules();
  stored = {};
  storage = {
    get: vi.fn(async (key: string) => ({ [key]: structuredClone(stored[key]) })),
    set: vi.fn(async (changes: Record<string, unknown>) => {
      Object.assign(stored, structuredClone(changes));
    }),
  };
  vi.stubGlobal("chrome", { storage: { local: storage } });
  debug = await import("./debug-log");
  await debug.loadDebugLog();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("debug log", () => {
  it("defaults off and does not record or persist events while disabled", () => {
    debug.recordDebugEvent("session.start.requested");
    expect(debug.getDebugLog()).toEqual({ enabled: false, entries: [] });
    expect(stored).toEqual({});
  });

  it("persists the toggle and history across a background restart", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1234);
    await debug.setDebugMode(true);
    debug.recordDebugEvent("session.start.requested");
    await debug.setDebugMode(false);
    debug.recordDebugEvent("session.stop.requested");

    vi.resetModules();
    const restarted = await import("./debug-log");
    await restarted.loadDebugLog();
    expect(restarted.getDebugLog()).toEqual({
      enabled: false,
      entries: [{ at: 1234, event: "session.start.requested" }],
    });
  });

  it("keeps the newest 200 events and returns independent snapshots", async () => {
    await debug.setDebugMode(true);
    for (let i = 0; i < 205; i++) debug.recordDebugEvent(`lifecycle.${i}`);
    await debug.setDebugMode(true);

    const snapshot = debug.getDebugLog();
    expect(snapshot.entries).toHaveLength(200);
    expect(snapshot.entries[0].event).toBe("lifecycle.5");
    expect(snapshot.entries[199].event).toBe("lifecycle.204");
    snapshot.enabled = false;
    snapshot.entries[0].event = "changed";
    snapshot.entries.length = 0;
    expect(debug.getDebugLog()).toEqual(stored.debugLog);
  });

  it("clears history without disabling logging, even with an older write in flight", async () => {
    await debug.setDebugMode(true);
    const { promise: writeBlocked, resolve: releaseWrite } = Promise.withResolvers<void>();
    storage.set.mockImplementationOnce(async (changes: Record<string, unknown>) => {
      await writeBlocked;
      Object.assign(stored, structuredClone(changes));
    });
    debug.recordDebugEvent("session.start.requested");
    await Promise.resolve();
    const clearing = debug.clearDebugLog();
    releaseWrite();
    await clearing;

    expect(debug.getDebugLog()).toEqual({ enabled: true, entries: [] });
    expect(stored.debugLog).toEqual({ enabled: true, entries: [] });
    debug.recordDebugEvent("session.stop.requested");
    await debug.setDebugMode(true);
    expect((stored.debugLog as DebugLog).entries[0].event).toBe("session.stop.requested");
  });

  it("bounds and validates restored entries, dropping unknown fields", async () => {
    stored.debugLog = {
      enabled: true,
      entries: [
        ...Array.from({ length: 205 }, () => ({ at: 1000, event: "worker.ready", extra: "omit" })),
        null,
        { at: "invalid", event: "worker.ready" },
        { at: 1e100, event: "worker.ready" },
        { at: 1000, event: "x".repeat(121) },
      ],
      extra: "omit",
    };
    await debug.loadDebugLog();
    const snapshot = debug.getDebugLog();
    expect(snapshot.enabled).toBe(true);
    expect(snapshot.entries).toHaveLength(196);
    expect(snapshot.entries.every((entry) => Object.keys(entry).length === 2)).toBe(true);
    expect(snapshot.entries[0]).toEqual({ at: 1000, event: "worker.ready" });
  });

  it("reports toggle and clear persistence failures to their callers", async () => {
    storage.set.mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(debug.setDebugMode(true)).rejects.toThrow("storage unavailable");
    storage.set.mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(debug.clearDebugLog()).rejects.toThrow("storage unavailable");
    await debug.setDebugMode(false);
    expect(stored.debugLog).toEqual({ enabled: false, entries: [] });
  });
});
