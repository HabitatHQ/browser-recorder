import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_LISTENER_FLAG } from "../capture-core/debugger/constants";
import { type BgMessage, type BgResponse, DEFAULT_CAPTURE_CONFIG, type Session } from "./types";

type Listener = (
  message: BgMessage,
  sender: object,
  reply: (response: BgResponse<unknown>) => void
) => boolean | undefined;

function storageArea() {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: vi.fn(async (keys: string | string[]) => {
      const selected = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(selected.map((key) => [key, data[key]])));
    }),
    set: vi.fn(async (values: Record<string, unknown>) => {
      Object.assign(data, structuredClone(values));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
    }),
  };
}

const captureConfig = { ...DEFAULT_CAPTURE_CONFIG, domSnapshots: false };

async function startBackground() {
  const listeners: Listener[] = [];
  const event = () => ({ addListener: vi.fn() });
  const local = storageArea();
  const session = storageArea();
  const executeScript = vi.fn(
    async (_options: chrome.scripting.ScriptInjection<unknown[], unknown>) => []
  );
  const query = vi.fn(async () => [{ id: 1, url: "https://example.test/", title: "Test" }]);
  vi.stubGlobal("chrome", {
    runtime: { onMessage: { addListener: (listener: Listener) => listeners.push(listener) } },
    storage: { local, session },
    scripting: { executeScript },
    tabs: { query, onUpdated: event(), onRemoved: event(), onActivated: event() },
    commands: { onCommand: event() },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
  });
  vi.stubGlobal("defineBackground", (main: () => void) => main());
  // Each test exercises a fresh worker's module initialization and message gate.
  await import("../entrypoints/background");
  const send = <T>(message: BgMessage) => {
    const { promise, resolve } = Promise.withResolvers<BgResponse<T>>();
    for (const listener of listeners) {
      if (listener(message, {}, (response) => resolve(response as BgResponse<T>))) break;
    }
    return promise;
  };
  // This reply waits for the real initialization gate, not a timing assumption.
  await send({ type: "get-session" });
  return { send, executeScript, query, local, session };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (globalThis as Record<string, unknown>)[BACKGROUND_LISTENER_FLAG];
});

describe("session startup", () => {
  it("rejects restricted pages without creating a session", async () => {
    const bg = await startBackground();
    bg.query.mockResolvedValue([
      { id: 1, url: "https://chromewebstore.google.com/detail/test", title: "Store" },
    ]);
    const response = await bg.send({ type: "start-session", captureConfig });
    expect(response).toEqual({
      ok: false,
      error: expect.stringContaining("Extension stores block recording"),
    });
    expect(await bg.send({ type: "get-session" })).toEqual({ ok: true, data: null });
    expect(bg.local.data.crashSession).toBeUndefined();
  });

  it("rolls back failed injection and permits a subsequent start", async () => {
    const bg = await startBackground();
    bg.executeScript.mockImplementation(async (options) => {
      if ("files" in options && options.files?.includes("debugger-page.js")) {
        throw new Error("Cannot access contents of the page");
      }
      return [];
    });
    const failed = await bg.send({ type: "start-session", captureConfig });
    expect(failed).toEqual({
      ok: false,
      error: expect.stringContaining("page-capture: Cannot access"),
    });
    expect(await bg.send({ type: "get-session" })).toEqual({ ok: true, data: null });
    expect(bg.local.data.crashSession).toBeUndefined();
    expect(bg.session.data.session).toBeUndefined();
    bg.executeScript.mockResolvedValue([]);
    const retried = await bg.send<Session>({ type: "start-session", captureConfig });
    expect(retried.ok && retried.data.status).toBe("recording");
  });

  it.each(["configuration", "runtime"])(
    "times out pending %s injection, ignores late completion, and allows retry",
    async (phase) => {
      const bg = await startBackground();
      const injection = Promise.withResolvers<never[]>();
      bg.executeScript.mockImplementation(async (options) => {
        const isRuntime = "files" in options && options.files?.includes("debugger-page.js");
        if (
          (phase === "runtime" && isRuntime) ||
          (phase === "configuration" && "func" in options)
        ) {
          return injection.promise;
        }
        return [];
      });
      const result = bg.send({ type: "start-session", captureConfig });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await result).toEqual({
        ok: false,
        error: expect.stringContaining("Page capture did not respond within 10 seconds"),
      });
      expect(await bg.send({ type: "get-session" })).toEqual({ ok: true, data: null });
      injection.resolve([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(await bg.send({ type: "get-session" })).toEqual({ ok: true, data: null });
      bg.executeScript.mockResolvedValue([]);
      const retried = await bg.send<Session>({ type: "start-session", captureConfig });
      expect(retried.ok && retried.data.status).toBe("recording");
    }
  );

  it("rolls back when session persistence fails after page capture starts", async () => {
    const bg = await startBackground();
    bg.local.set.mockImplementation(async (values) => {
      if ((values.crashSession as Session | undefined)?.status === "recording") {
        throw new Error("Storage quota exceeded");
      }
      Object.assign(bg.local.data, structuredClone(values));
    });
    const response = await bg.send({ type: "start-session", captureConfig });
    expect(response).toEqual({
      ok: false,
      error: expect.stringContaining("Storage quota exceeded"),
    });
    expect(await bg.send({ type: "get-session" })).toEqual({ ok: true, data: null });
    expect(bg.local.data.crashSession).toBeUndefined();
    expect(bg.session.data.session).toBeUndefined();
  });
});
