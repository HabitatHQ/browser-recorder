import { afterEach, describe, expect, it, vi } from "vitest";
import { clearExtensionCaches, restartExtensionWorkers } from "./recovery";
import {
  clearActiveSession,
  getRingConfig,
  getSettings,
  resetPreferences,
  restoreSessionAfterReload,
} from "./storage";
import {
  DEFAULT_CAPTURE_CONFIG,
  DEFAULT_NETWORK_FILTER,
  DEFAULT_RING_CONFIG,
  DEFAULT_VIDEO_CONFIG,
} from "./types";

function storageArea(data: Record<string, unknown>) {
  return {
    get: async (keys: string | string[] | null) =>
      structuredClone(
        keys === null
          ? data
          : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, data[key]]))
      ),
    set: async (values: Record<string, unknown>) => {
      Object.assign(data, structuredClone(values));
    },
    remove: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("extension cache recovery", () => {
  it("removes origin Cache Storage caches and reports the actual count", async () => {
    const entries = new Set(["asset-cache", "replay-cache"]);
    vi.stubGlobal("caches", {
      keys: async () => [...entries, "already-gone"],
      delete: async (name: string) => entries.delete(name),
    });
    expect(await clearExtensionCaches()).toBe(2);
    expect([...entries]).toEqual([]);
    expect(await clearExtensionCaches()).toBe(0);
  });

  it("surfaces partial deletion failure rather than claiming the cache was cleared", async () => {
    const entries = new Set(["asset-cache", "locked-cache"]);
    vi.stubGlobal("caches", {
      keys: async () => [...entries],
      delete: async (name: string) => {
        if (name === "locked-cache") throw new Error("Cache deletion denied");
        return entries.delete(name);
      },
    });
    await expect(clearExtensionCaches()).rejects.toThrow("Cache deletion denied");
    expect([...entries]).toEqual(["locked-cache"]);
  });

  it("explains unavailable Cache Storage", async () => {
    vi.stubGlobal("caches", undefined);
    await expect(clearExtensionCaches()).rejects.toThrow("Cache Storage is unavailable");
  });
});

describe("preference recovery", () => {
  it("restores defaults while preserving session recovery, artifacts, and diagnostics", async () => {
    const preservedLocal = {
      crashSession: { id: "capture", status: "recording" },
      diagnostics: { errors: ["synthetic error"] },
      errorLog: ["synthetic error"],
      debugLog: { enabled: true, entries: [{ at: 1, event: "synthetic.marker" }] },
      unrelated: "preserved",
    };
    const preservedSession = {
      session: { id: "capture", status: "recording" },
      counts: { console: 3 },
      screenshotFilenames: ["capture.png"],
      domSnapshotFilenames: ["snapshot.html"],
      ringSnapshot: { console: ["captured"] },
    };
    const local: Record<string, unknown> = {
      ...preservedLocal,
      captureConfig: { console: false },
      networkFilter: { captureRequestBodies: false },
      videoConfig: { fps: 60 },
      ringConfig: { enabled: true },
    };
    const session: Record<string, unknown> = { ...preservedSession, ringPins: ["example.test"] };
    vi.stubGlobal("chrome", {
      storage: { local: storageArea(local), session: storageArea(session) },
    });
    await resetPreferences();
    expect(await getSettings()).toEqual({
      captureConfig: DEFAULT_CAPTURE_CONFIG,
      networkFilter: DEFAULT_NETWORK_FILTER,
      videoConfig: DEFAULT_VIDEO_CONFIG,
    });
    expect(await getRingConfig()).toEqual(DEFAULT_RING_CONFIG);
    expect(local).toEqual(preservedLocal);
    expect(session).toEqual(preservedSession);
  });

  it("surfaces storage failure without attempting an extension reload", async () => {
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          remove: async () => {
            throw new Error("Storage is locked");
          },
        },
      },
    });
    await expect(resetPreferences()).rejects.toThrow("Storage is locked");
  });
});

describe("worker restart session handoff", () => {
  it("restores artifact registries and diagnostics after Chrome clears session storage", async () => {
    const original = {
      screenshotFilenames: ["capture.png"],
      domSnapshotFilenames: ["snapshot.html"],
      ringPins: ["example.test"],
      diagnostics: { errors: [{ message: "synthetic" }] },
      counts: { console: 2 },
    };
    const session: Record<string, unknown> = structuredClone(original);
    const local: Record<string, unknown> = { captureConfig: { console: false } };
    let reloads = 0;
    vi.stubGlobal("chrome", {
      storage: { local: storageArea(local), session: storageArea(session) },
      runtime: {
        reload: () => {
          reloads++;
          for (const key of Object.keys(session)) delete session[key];
        },
      },
    });
    await restartExtensionWorkers();
    expect(reloads).toBe(1);
    expect(session).toEqual({});
    await restoreSessionAfterReload();
    expect(session).toEqual(original);
    expect(local).toEqual({ captureConfig: { console: false } });
    session.screenshotFilenames = ["new-capture.png"];
    await restoreSessionAfterReload();
    expect(session.screenshotFilenames).toEqual(["new-capture.png"]);
    await clearActiveSession();
    expect(session.screenshotFilenames).toEqual(["new-capture.png"]);
    expect(session.domSnapshotFilenames).toEqual(["snapshot.html"]);
  });

  it("does not reload if the preservation checkpoint cannot be saved", async () => {
    let reloaded = false;
    const session = { screenshotFilenames: ["capture.png"] };
    vi.stubGlobal("chrome", {
      storage: {
        session: storageArea(session),
        local: {
          set: async () => {
            throw new Error("Local storage quota exceeded");
          },
        },
      },
      runtime: {
        reload: () => {
          reloaded = true;
        },
      },
    });
    await expect(restartExtensionWorkers()).rejects.toThrow("Local storage quota exceeded");
    expect(reloaded).toBe(false);
    expect(session.screenshotFilenames).toEqual(["capture.png"]);
  });

  it("drops the checkpoint if reload throws, so future startup cannot restore stale state", async () => {
    const session: Record<string, unknown> = { screenshotFilenames: ["capture.png"] };
    const local: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: { local: storageArea(local), session: storageArea(session) },
      runtime: {
        reload: () => {
          throw new Error("Reload unavailable");
        },
      },
    });
    await expect(restartExtensionWorkers()).rejects.toThrow("Reload unavailable");
    session.screenshotFilenames = ["new-capture.png"];
    await restoreSessionAfterReload();
    expect(session.screenshotFilenames).toEqual(["new-capture.png"]);
    expect(local).toEqual({});
  });
});
