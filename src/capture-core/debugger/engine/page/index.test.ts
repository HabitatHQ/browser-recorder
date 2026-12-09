import type {
  DebuggerEvent,
  DebuggerNetworkEvent,
  DebuggerPerformanceEvent,
} from "@browser-recorder/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDebuggerPageRuntime } from "./index";

let posted: DebuggerEvent[];
let observers: Map<string, (list: { getEntries(): unknown[] }) => void>;
let page: Window & { __recorderCaptureConfig?: unknown };
const secret = "repeated-original-secret";
const rawUrl = `https://example.test/request?token=${secret}`;

beforeEach(() => {
  vi.useFakeTimers();
  posted = [];
  observers = new Map();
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
    addEventListener() {},
    postMessage(message: { events: DebuggerEvent[] }) {
      posted.push(...message.events);
    },
  };
  vi.stubGlobal("window", pageObject);
  page = pageObject as unknown as typeof page;
  vi.stubGlobal("location", new URL("https://example.test/page"));
  vi.stubGlobal("history", { pushState() {}, replaceState() {} });
  vi.stubGlobal("document", {
    title: "Synthetic page",
    visibilityState: "visible",
    prerendering: false,
    addEventListener() {},
  });
  vi.stubGlobal("XMLHttpRequest", Xhr);
  vi.stubGlobal("PerformanceObserver", Observer);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("console", { ...console, log() {}, info() {}, warn() {}, error() {}, debug() {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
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
