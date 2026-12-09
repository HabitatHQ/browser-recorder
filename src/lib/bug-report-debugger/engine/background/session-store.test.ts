import { DEBUGGER_SESSIONS_STORAGE_KEY } from "@/capture-core/debugger/constants";
import { createSecretFormatter } from "@browser-recorder/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeCaptureConfig } from "./injection";
import { createDebuggerSessionStore } from "./session-store";

let persisted: Record<string, unknown>;
let handoffs: BridgeCaptureConfig[];
beforeEach(() => {
  vi.useFakeTimers();
  persisted = {};
  handoffs = [];
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => structuredClone(persisted),
        set: async (values: Record<string, unknown>) => {
          Object.assign(persisted, structuredClone(values));
        },
      },
    },
    scripting: {
      executeScript: async (injection: { args?: BridgeCaptureConfig[] }) => {
        if (injection.args) handoffs.push(structuredClone(injection.args[0]));
        return [];
      },
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const digest = {
  network: { redaction: { mode: "digest", suffixLength: 4 } },
  performance: true,
} satisfies BridgeCaptureConfig;

describe("private capture configuration recovery", () => {
  it("persists the private context before start and reuses it for navigation and worker recovery", async () => {
    const first = createDebuggerSessionStore();
    const started = await first.startSession(
      { captureTabId: 7, captureType: "screenshot" },
      digest
    );
    const config = handoffs[0];
    const key = config.network?.redactionKey;
    expect(key).toHaveLength(32);
    expect(persisted[`${DEBUGGER_SESSIONS_STORAGE_KEY}:private-capture-config`]).toBeDefined();
    await first.ensureDebuggerScriptForTab(7, "https://example.test/next");
    expect(handoffs.at(-1)).toEqual(config);
    const reloaded = createDebuggerSessionStore();
    await reloaded.injectDebuggerScriptForTab(7);
    expect(handoffs.at(-1)).toEqual(config);
    expect(JSON.stringify(await reloaded.getSessionSnapshot(started.sessionId))).not.toContain(
      "redactionKey"
    );
    expect(JSON.stringify(persisted[DEBUGGER_SESSIONS_STORAGE_KEY])).not.toContain("redactionKey");
    const firstDigest = createSecretFormatter(digest.network.redaction, key)("repeated");
    expect(
      createSecretFormatter(
        digest.network.redaction,
        handoffs.at(-1)?.network?.redactionKey
      )("repeated")
    ).toBe(firstDigest);
  });

  it("gives each same-page capture a new key and current policy, without requiring navigation", async () => {
    const store = createDebuggerSessionStore();
    await store.startSession({ captureTabId: 7, captureType: "screenshot" }, digest);
    const previous = handoffs.at(-1)?.network?.redactionKey;
    await store.startSession(
      { captureTabId: 7, captureType: "screenshot" },
      {
        network: {
          redaction: { mode: "suffix", suffixLength: 2 },
          captureRequestBodies: false,
          customRedactedHeaders: ["x-private"],
        },
      }
    );
    expect(handoffs.at(-1)?.network?.redactionKey).not.toEqual(previous);
    expect(handoffs.at(-1)?.network).toMatchObject({
      redaction: { mode: "suffix", suffixLength: 2 },
      captureRequestBodies: false,
      customRedactedHeaders: ["x-private"],
    });
    await store.ensureDebuggerScriptForTab(7, "https://example.test/navigation");
    expect(handoffs.at(-1)?.network?.redaction?.mode).toBe("suffix");
  });

  it("retains mixed and stream-only channels across persisted snapshot recovery", async () => {
    const store = createDebuggerSessionStore();
    const { sessionId } = await store.startSession(
      { captureTabId: 7, captureType: "screenshot" },
      digest
    );
    const events = [
      {
        kind: "websocket",
        timestamp: 1,
        url: "wss://example.test/ws",
        event: "message",
        data: "  payload  ",
      },
      {
        kind: "sse",
        timestamp: 2,
        url: "https://example.test/sse",
        event: "message",
        data: "",
        eventType: "update",
        lastEventId: "id-2",
      },
      {
        kind: "performance",
        timestamp: 3,
        metric: "web-vital",
        name: "CLS",
        value: 0.123,
        unit: "score",
        rating: "good",
      },
    ];
    await store.appendPageEvents(7, events);
    expect((await store.getSessionSnapshot(sessionId))?.events).toMatchObject(events);
    await vi.advanceTimersByTimeAsync(250);
    const recovered = await createDebuggerSessionStore().getSessionSnapshot(sessionId);
    expect(recovered?.events).toMatchObject(events);
    expect(JSON.stringify(recovered)).not.toContain("redactionKey");
  });

  it("deletes only the discarded session's private configuration", async () => {
    const store = createDebuggerSessionStore();
    const one = await store.startSession({ captureTabId: 7, captureType: "screenshot" }, digest);
    const two = await store.startSession({ captureTabId: 8, captureType: "screenshot" }, digest);
    await store.discardSession(one.sessionId);
    await vi.advanceTimersByTimeAsync(250);
    const configs = persisted[`${DEBUGGER_SESSIONS_STORAGE_KEY}:private-capture-config`] as Record<
      string,
      unknown
    >;
    expect(configs[one.sessionId]).toBeUndefined();
    expect(configs[two.sessionId]).toBeDefined();
  });

  it.each([
    { console: false, interactions: false },
    { console: false, interactions: true },
    { console: true, interactions: false },
    { console: true, interactions: true },
  ])("enforces channel switches before retention and after recovery: %j", async (channels) => {
    let store = createDebuggerSessionStore();
    const { sessionId } = await store.startSession(
      { captureTabId: 7, captureType: "screenshot" },
      channels
    );
    const events = [
      { kind: "console", timestamp: Date.now(), level: "log", message: "private-console" },
      { kind: "action", timestamp: Date.now(), actionType: "click", target: "private-target" },
      { kind: "network", timestamp: Date.now(), method: "GET", url: "https://example.test/" },
    ];
    const expected = events.filter(
      (event) =>
        !(event.kind === "console" && !channels.console) &&
        !(event.kind === "action" && !channels.interactions)
    );
    for (let recovery = 0; recovery < 2; recovery++) {
      expect(await store.appendPageEvents(7, events)).toMatchObject(expected);
      await vi.advanceTimersByTimeAsync(250);
      const snapshot = await store.getSessionSnapshot(sessionId);
      if (!channels.console) expect(JSON.stringify(snapshot)).not.toContain("private-console");
      if (!channels.interactions) expect(JSON.stringify(snapshot)).not.toContain("private-target");
      store = createDebuggerSessionStore();
      await store.ensureDebuggerScriptForTab(7, "https://example.test/next");
      expect(handoffs.at(-1)).toMatchObject(channels);
    }
    const saved = JSON.stringify(persisted[DEBUGGER_SESSIONS_STORAGE_KEY]);
    if (!channels.console) expect(saved).not.toContain("private-console");
    if (!channels.interactions) expect(saved).not.toContain("private-target");
  });

  it("does not seed disabled channels from a preceding capture's lookback", async () => {
    const store = createDebuggerSessionStore();
    await store.startSession({ captureTabId: 7, captureType: "screenshot" });
    await store.appendPageEvents(7, [
      { kind: "console", timestamp: Date.now(), level: "log", message: "old-console" },
      { kind: "action", timestamp: Date.now(), actionType: "click", target: "old-target" },
    ]);
    const { sessionId } = await store.startSession(
      { captureTabId: 7, captureType: "screenshot", instantReplayLookbackMs: 60_000 },
      { console: false, interactions: false }
    );
    expect((await store.getSessionSnapshot(sessionId))?.events).toEqual([]);
  });

  it("rejects events from tabs without an active capture", async () => {
    const store = createDebuggerSessionStore();
    expect(
      await store.appendPageEvents(8, [
        { kind: "console", timestamp: Date.now(), level: "log", message: "unsolicited" },
      ])
    ).toEqual([]);
    const { sessionId } = await store.startSession({
      captureTabId: 8,
      captureType: "screenshot",
      instantReplayLookbackMs: 60_000,
    });
    expect((await store.getSessionSnapshot(sessionId))?.events).toEqual([]);
  });
});
