import type {
  DebuggerEvent,
  DebuggerNetworkEvent,
  DebuggerPerformanceEvent,
} from "@browser-recorder/core";
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDebuggerPageRuntime } from "./index";

let posted: DebuggerEvent[];
let observers: Map<string, (list: { getEntries(): unknown[] }) => void>;
let page: Window & { __recorderCaptureConfig?: unknown };
let windowEvents: EventTarget;
let documentEvents: EventTarget;
let originalConsole: Record<"log" | "info" | "warn" | "error" | "debug", Mock>;

class TestElement extends EventTarget {
  tagName = "BUTTON";
  id = "capture-target";
  className = "";
  parentElement = null;
  textContent = "Synthetic control";
  getAttribute(name: string) {
    return name === "aria-label" ? "Synthetic label" : null;
  }
}
class TestInputElement extends TestElement {
  tagName = "INPUT";
  type = "text";
  get value() {
    return "abc";
  }
}
const secret = "repeated-original-secret";
const rawUrl = `https://example.test/request?token=${secret}`;

beforeEach(() => {
  vi.useFakeTimers();
  posted = [];
  observers = new Map();
  windowEvents = new EventTarget();
  documentEvents = new EventTarget();
  originalConsole = {
    log: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  class Observer {
    static supportedEntryTypes = ["resource", "navigation", "measure", "longtask"];
    constructor(private callback: (list: { getEntries(): unknown[] }) => void) {}
    observe(options: { type: string }) {
      observers.set(options.type, this.callback);
    }
    disconnect() {}
  }
  class Xhr {
    open() {}
    setRequestHeader() {}
    send() {}
  }
  const pageObject = {
    Request,
    fetch: async () =>
      new Response(JSON.stringify({ token: secret }), {
        headers: {
          "content-type": "application/json",
          "set-cookie": "private-cookie",
          "x-private": "private-header",
        },
      }),
    setTimeout,
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
    postMessage(message: { events: DebuggerEvent[] }) {
      posted.push(...message.events);
    },
  };
  vi.stubGlobal("window", pageObject);
  page = pageObject as unknown as typeof page;
  vi.stubGlobal("location", new URL("https://example.test/page"));
  vi.stubGlobal("history", { pushState: vi.fn(), replaceState: vi.fn() });
  vi.stubGlobal("document", {
    get title() {
      return "Synthetic page";
    },
    visibilityState: "visible",
    prerendering: false,
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
    dispatchEvent: documentEvents.dispatchEvent.bind(documentEvents),
  });
  vi.stubGlobal("XMLHttpRequest", Xhr);
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("console", { ...console, ...originalConsole });
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("HTMLInputElement", TestInputElement);
  vi.stubGlobal("HTMLTextAreaElement", class extends TestElement {});
  vi.stubGlobal("HTMLAnchorElement", class extends TestElement {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function emitResource() {
  observers.get("resource")?.({
    getEntries: () => [
      {
        name: rawUrl,
        startTime: 1,
        duration: 12,
        initiatorType: "fetch",
        transferSize: 100,
        encodedBodySize: 50,
        responseStart: 3,
      },
    ],
  });
}
async function fetchAndFlush() {
  await page.fetch(rawUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer private-authorization",
      "x-private": "private-header",
    },
    body: JSON.stringify({ nested: { token: secret } }),
  });
  emitResource();
  await vi.advanceTimersByTimeAsync(250);
}

function emitWindowEvent(type: string, properties: Record<string, unknown> = {}) {
  const event = new Event(type);
  for (const [key, value] of Object.entries(properties)) {
    Object.defineProperty(event, key, { value });
  }
  page.dispatchEvent(event);
}

function emitInteractions() {
  const target = new TestInputElement();
  for (const type of ["click", "input", "change"]) {
    const event = new Event(type);
    Object.defineProperty(event, "target", { value: target });
    document.dispatchEvent(event);
  }
  history.pushState(null, "", "/pushed");
  history.replaceState(null, "", "/replaced");
  emitWindowEvent("popstate");
  emitWindowEvent("hashchange");
}

function emitConsoleEvents(marker: string) {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    console[level](`${marker} ${level}`);
  }
  emitWindowEvent("error", { error: new Error(`${marker} uncaught`) });
  emitWindowEvent("error", { message: `${marker} message` });
  emitWindowEvent("unhandledrejection", { reason: new Error(`${marker} rejected`) });
  emitWindowEvent("unhandledrejection", { reason: { toString: () => `${marker} reason` } });
}

const consoleEvents = () =>
  posted.filter(
    (event): event is Extract<DebuggerEvent, { kind: "console" }> => event.kind === "console"
  );
const actionEvents = () =>
  posted.filter(
    (event): event is Extract<DebuggerEvent, { kind: "action" }> => event.kind === "action"
  );

function expectedConsoleMessages(marker: string) {
  return [
    ...["log", "info", "warn", "error", "debug"].map((level) => `${marker} ${level}`),
    `[uncaught] Error: ${marker} uncaught`,
    `[uncaught] ${marker} message`,
    `[unhandled rejection] Error: ${marker} rejected`,
    `[unhandled rejection] ${marker} reason`,
  ];
}

describe("page runtime capture privacy", () => {
  it("formats before the page bridge, correlates HTTP/resource URLs, and still omits protected headers", async () => {
    const config = {
      performance: true,
      network: {
        redaction: { mode: "digest" as const, suffixLength: 4 },
        redactionKey: Array.from({ length: 32 }, (_, index) => index),
        customRedactedHeaders: ["x-private"],
      },
    };
    page.__recorderCaptureConfig = config;
    installDebuggerPageRuntime(config);
    expect(page.__recorderCaptureConfig).toBeUndefined();
    await fetchAndFlush();
    const network = posted.find((event): event is DebuggerNetworkEvent => event.kind === "network");
    const resource = posted.find(
      (event): event is DebuggerPerformanceEvent =>
        event.kind === "performance" && event.metric === "resource"
    );
    if (!network?.requestBody || !network.responseBody)
      throw new Error("HTTP body capture is missing");
    expect(resource?.name).toBe(network?.url);
    const marker = new URL(network.url).searchParams.get("token");
    expect(marker).toMatch(/^\[REDACTED:hmac-sha256:[a-f0-9]{64}\]$/);
    expect(JSON.parse(network.requestBody).nested.token).toBe(marker);
    expect(JSON.parse(network.responseBody).token).toBe(marker);
    expect(network?.requestHeaders).not.toHaveProperty("authorization");
    expect(network?.requestHeaders).not.toHaveProperty("x-private");
    expect(network?.responseHeaders).not.toHaveProperty("set-cookie");
    expect(network?.responseHeaders).not.toHaveProperty("x-private");
    expect(JSON.stringify(posted)).not.toContain(secret);
    expect(JSON.stringify(posted)).not.toContain("redactionKey");
  });

  it("updates existing same-page hooks for later captures and options, including performance gating", async () => {
    installDebuggerPageRuntime({
      performance: true,
      network: { redaction: { mode: "suffix", suffixLength: 4 } },
    });
    await fetchAndFlush();
    const first = posted.filter((event): event is DebuggerNetworkEvent => event.kind === "network");
    expect(first).toHaveLength(1);
    expect(new URL(first[0].url).searchParams.get("token")).toBe("[REDACTED:…cret]");
    posted = [];
    installDebuggerPageRuntime({
      performance: false,
      network: {
        redaction: { mode: "replace", suffixLength: 4 },
        captureRequestBodies: false,
        captureXhrFetchResponseBodies: false,
      },
    });
    await fetchAndFlush();
    const second = posted.filter(
      (event): event is DebuggerNetworkEvent => event.kind === "network"
    );
    expect(second).toHaveLength(1);
    expect(new URL(second[0].url).searchParams.get("token")).toBe("[REDACTED]");
    expect(second[0].requestBody).toBeUndefined();
    expect(second[0].responseBody).toBeUndefined();
    expect(posted.some((event) => event.kind === "performance")).toBe(false);
  });
});

describe("page runtime channel switches", () => {
  it("keeps omitted switches enabled, including every navigation and error path", async () => {
    installDebuggerPageRuntime();
    emitConsoleEvents("legacy");
    emitInteractions();
    await vi.advanceTimersByTimeAsync(250);

    expect(consoleEvents().map((event) => event.message)).toEqual(
      expectedConsoleMessages("legacy")
    );
    expect(consoleEvents().map((event) => event.level)).toEqual([
      "log",
      "info",
      "warn",
      "error",
      "debug",
      "error",
      "error",
      "error",
      "error",
    ]);
    expect(actionEvents().map((event) => event.actionType)).toEqual([
      "navigation",
      "click",
      "input",
      "change",
      "navigation",
      "navigation",
      "navigation",
      "navigation",
    ]);
    expect(
      actionEvents()
        .filter((event) => event.actionType === "navigation")
        .map((event) => event.metadata?.mode)
    ).toEqual(["initial", "pushState", "replaceState", "popstate", "hashchange"]);
    expect(actionEvents().find((event) => event.actionType === "input")).toMatchObject({
      target: "input#capture-target",
      metadata: {
        label: "Synthetic label",
        text: "Synthetic control",
        inputType: "text",
        valueLength: 3,
      },
    });
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      expect(originalConsole[level]).toHaveBeenCalledTimes(1);
      expect(originalConsole[level]).toHaveBeenCalledWith(`legacy ${level}`);
    }
  });

  it.each([
    { console: false, interactions: true },
    { console: true, interactions: false },
    { console: false, interactions: false },
  ])("enforces independent initial switches %j", async (config) => {
    installDebuggerPageRuntime({ ...config, performance: true });
    emitConsoleEvents("initial");
    emitInteractions();
    await fetchAndFlush();

    expect(consoleEvents().map((event) => event.message)).toEqual(
      config.console ? expectedConsoleMessages("initial") : []
    );
    expect(actionEvents()).toHaveLength(config.interactions ? 8 : 0);
    expect(posted.filter((event) => event.kind === "network")).toHaveLength(1);
    expect(posted.filter((event) => event.kind === "performance")).toHaveLength(1);
  });

  it("does not inspect disabled-channel values or construct their payloads", async () => {
    const readArgument = vi.fn(() => "private argument");
    const argument = Object.defineProperty({}, "detail", { enumerable: true, get: readArgument });
    const readError = vi.fn(() => new Error("private error"));
    const errorEvent = new Event("error");
    Object.defineProperty(errorEvent, "error", { get: readError });
    const stringifyReason = vi.fn(() => "private rejection");
    const readReason = vi.fn(() => ({ toString: stringifyReason }));
    const rejectionEvent = new Event("unhandledrejection");
    Object.defineProperty(rejectionEvent, "reason", { get: readReason });
    const readTarget = vi.fn(() => new TestInputElement());
    const readTitle = vi.spyOn(document, "title", "get");
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;

    installDebuggerPageRuntime();
    const pushState = history.pushState;
    const replaceState = history.replaceState;
    console.log(argument);
    page.dispatchEvent(errorEvent);
    page.dispatchEvent(rejectionEvent);
    const enabledClick = new Event("click");
    Object.defineProperty(enabledClick, "target", { get: readTarget });
    document.dispatchEvent(enabledClick);
    history.pushState(null, "", "/enabled-push");
    await vi.advanceTimersByTimeAsync(250);
    expect(consoleEvents().map((event) => event.message)).toEqual([
      '{"detail":"private argument"}',
      "[uncaught] Error: private error",
      "[unhandled rejection] private rejection",
    ]);
    expect(actionEvents().map((event) => event.actionType)).toEqual([
      "navigation",
      "click",
      "navigation",
    ]);
    expect(readArgument).toHaveBeenCalledTimes(1);
    expect(readError).toHaveBeenCalled();
    expect(readReason).toHaveBeenCalledTimes(1);
    expect(stringifyReason).toHaveBeenCalledTimes(1);
    expect(readTarget).toHaveBeenCalled();
    expect(readTitle).toHaveBeenCalled();
    vi.clearAllMocks();
    posted = [];
    installDebuggerPageRuntime({ console: false, interactions: false });

    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      console[level](argument);
      expect(originalConsole[level]).toHaveBeenCalledTimes(1);
      expect(originalConsole[level].mock.calls[0][0]).toBe(argument);
    }
    page.dispatchEvent(errorEvent);
    page.dispatchEvent(rejectionEvent);
    for (const type of ["click", "input", "change"]) {
      const event = new Event(type);
      Object.defineProperty(event, "target", { get: readTarget });
      document.dispatchEvent(event);
    }
    history.pushState(null, "", "/disabled-push");
    history.replaceState(null, "", "/disabled-replace");
    emitWindowEvent("popstate");
    emitWindowEvent("hashchange");
    emitWindowEvent("pagehide");
    await vi.advanceTimersByTimeAsync(250);

    expect(readArgument).not.toHaveBeenCalled();
    expect(readError).not.toHaveBeenCalled();
    expect(readReason).not.toHaveBeenCalled();
    expect(stringifyReason).not.toHaveBeenCalled();
    expect(readTarget).not.toHaveBeenCalled();
    expect(readTitle).not.toHaveBeenCalled();
    expect(history.pushState).toBe(pushState);
    expect(history.replaceState).toBe(replaceState);
    expect(originalPushState).toHaveBeenCalledTimes(1);
    expect(originalPushState).toHaveBeenCalledWith(null, "", "/disabled-push");
    expect(originalReplaceState).toHaveBeenCalledTimes(1);
    expect(originalReplaceState).toHaveBeenCalledWith(null, "", "/disabled-replace");
    expect(posted).toEqual([]);
  });

  it.each([false, true])("re-enables initially enabled=%s hooks once", async (enabled) => {
    const originalLog = console.log;
    const originalPushState = history.pushState;
    installDebuggerPageRuntime({ console: enabled, interactions: enabled });
    if (!enabled) {
      expect(console.log).toBe(originalLog);
      expect(history.pushState).toBe(originalPushState);
    }
    emitConsoleEvents("first");
    emitInteractions();
    await vi.advanceTimersByTimeAsync(250);
    expect(consoleEvents().map((event) => event.message)).toEqual(
      enabled ? expectedConsoleMessages("first") : []
    );
    expect(actionEvents()).toHaveLength(enabled ? 8 : 0);

    for (const marker of ["second", "third"]) {
      posted = [];
      installDebuggerPageRuntime({ console: false, interactions: false });
      emitConsoleEvents("disabled");
      emitInteractions();
      await vi.advanceTimersByTimeAsync(250);
      expect(posted).toEqual([]);

      installDebuggerPageRuntime({ console: true, interactions: true });
      const installedLog = console.log;
      const installedPushState = history.pushState;
      installDebuggerPageRuntime({ console: true, interactions: true });
      expect(console.log).toBe(installedLog);
      expect(history.pushState).toBe(installedPushState);
      emitConsoleEvents(marker);
      emitInteractions();
      await vi.advanceTimersByTimeAsync(250);
      expect(consoleEvents().map((event) => event.message)).toEqual(
        expectedConsoleMessages(marker)
      );
      expect(actionEvents()).toHaveLength(!enabled && marker === "second" ? 8 : 7);
      expect(
        actionEvents()
          .filter((event) => event.actionType === "navigation")
          .map((event) => event.metadata?.mode)
      ).toEqual(
        !enabled && marker === "second"
          ? ["initial", "pushState", "replaceState", "popstate", "hashchange"]
          : ["pushState", "replaceState", "popstate", "hashchange"]
      );
    }
  });

  it.each(["console", "interactions"] as const)(
    "discards queued %s events on disable even when re-enabled before flushing",
    async (channel) => {
      installDebuggerPageRuntime({ performance: true });
      emitConsoleEvents("queued");
      emitInteractions();
      emitResource();
      installDebuggerPageRuntime({ [channel]: false, performance: true });
      installDebuggerPageRuntime({ performance: true });
      emitConsoleEvents("retained");
      emitInteractions();
      await vi.advanceTimersByTimeAsync(250);

      expect(consoleEvents().map((event) => event.message)).toEqual(
        channel === "console"
          ? expectedConsoleMessages("retained")
          : [...expectedConsoleMessages("queued"), ...expectedConsoleMessages("retained")]
      );
      expect(actionEvents()).toHaveLength(channel === "interactions" ? 7 : 15);
      expect(posted.filter((event) => event.kind === "performance")).toHaveLength(1);
    }
  );
});
