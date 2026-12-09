import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ExportInput, exportReportAsZip } from "./export";

let download: Blob | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  download = undefined;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    download = blob as Blob;
    return "blob:test-download";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.stubGlobal("chrome", {
    runtime: { id: "test", getManifest: () => ({}) },
    management: { getAll: async () => [] },
  });
  vi.stubGlobal("navigator", { userAgent: "Test Browser", platform: "test", maxTouchPoints: 0 });
  vi.stubGlobal("window", {
    screen: { width: 1280, height: 720 },
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
  });
  vi.stubGlobal("document", { createElement: () => ({ href: "", download: "", click() {} }) });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function input(): ExportInput {
  return {
    session: null,
    counts: {
      console: 0,
      network: 0,
      interactions: 0,
      websocket: 0,
      sse: 0,
      domSnapshots: 0,
      screenshots: 0,
      errors: 0,
    },
    formValues: { title: "Privacy report", description: "", notes: "" },
    screenshots: [],
    domSnapshots: {},
    nestInFolder: false,
    debuggerEvents: {
      console: [],
      network: [],
      interactions: [],
      websocket: [],
      sse: [],
      performance: [],
    },
  };
}
async function exportFiles(report: ExportInput): Promise<Record<string, string>> {
  await exportReportAsZip(report);
  if (!download) throw new Error("Export did not produce a download");
  const bytes = new Uint8Array(await download.arrayBuffer());
  // Inspect the real archive, not mocked serializer/build helpers.
  return Object.fromEntries(
    Object.entries(unzipSync(bytes)).map(([name, value]) => [name, strFromU8(value)])
  );
}
const privateUrl = "https://example.test/removed?token=legacy-original-secret&view=detail";
const safeResource = "https://example.test/unrelated?view=other";
function perf(name: string, timestamp = 30) {
  return {
    kind: "performance",
    timestamp,
    metric: "resource",
    name,
    value: 50,
    unit: "ms",
    metadata: { url: name, initiatorType: "fetch" },
  };
}

describe("exportReportAsZip privacy projection", () => {
  it("removes dropped request URLs from actual performance/timeline/HTML ZIP artifacts", async () => {
    const report = input();
    report.debuggerEvents.network = [
      {
        kind: "network",
        timestamp: 20,
        method: "GET",
        url: "https://example.test/removed?token=%5BREDACTED%5D&view=detail",
      },
    ];
    report.debuggerEvents.performance = [perf(privateUrl), perf(safeResource)];
    report.networkEdits = { 0: { drop: true } };
    const files = await exportFiles(report);
    const all = Object.values(files).join("\n");
    expect(all).not.toContain("legacy-original-secret");
    expect(all).not.toContain("example.test/removed");
    expect(all).toContain("example.test/unrelated");
    expect(files["network.json"]).toBeUndefined();
    expect(JSON.parse(files["performance.json"]).events).toHaveLength(1);
  });

  it.each(["suffix", "digest"] as const)(
    "uses chosen %s formatting consistently across every ZIP alias",
    async (mode) => {
      const report = input();
      report.debuggerEvents.network = [
        {
          kind: "network",
          timestamp: 20,
          method: "POST",
          url: privateUrl,
          requestBody: '{"token":"legacy-original-secret"}',
        },
      ];
      report.debuggerEvents.performance = [perf(privateUrl)];
      report.networkEdits = { 0: { redactFields: [{ area: "url" }, { area: "requestBody" }] } };
      report.redaction = { mode, suffixLength: 4 };
      const files = await exportFiles(report);
      const network = JSON.parse(files["network.json"]);
      const performance = JSON.parse(files["performance.json"]);
      expect(performance.events[0].name).toBe(network[0].url);
      expect(performance.events[0].metadata.url).toBe(network[0].url);
      const marker = new URL(network[0].url).searchParams.get("token");
      expect(JSON.parse(network[0].requestBody).token).toBe(marker);
      expect(Object.values(files).join("\n")).not.toContain("legacy-original-secret");
      expect(Object.values(files).join("\n")).not.toContain("redactionKey");
      expect(files["events.json"]).toContain(network[0].url);
      expect(files["report.html"]).toContain(network[0].url);
      if (mode === "suffix") expect(marker).toBe("[REDACTED:…cret]");
      else expect(marker).toMatch(/^\[REDACTED:hmac-sha256:[a-f0-9]{64}\]$/);
    }
  );

  it("writes chronological kind-tagged HTTP, WebSocket and SSE records", async () => {
    const report = input();
    report.debuggerEvents.network = [
      { kind: "network", timestamp: 20, method: "GET", url: "https://example.test/http" },
    ];
    report.debuggerEvents.websocket = [
      {
        kind: "websocket",
        timestamp: 30,
        event: "message",
        url: "wss://example.test/ws",
        data: "ws-body",
      },
    ];
    report.debuggerEvents.sse = [
      {
        kind: "sse",
        timestamp: 10,
        event: "message",
        url: "https://example.test/sse",
        data: "sse-body",
      },
    ];
    const files = await exportFiles(report);
    expect(JSON.parse(files["network.json"]).map((event: { kind: string }) => event.kind)).toEqual([
      "sse",
      "network",
      "websocket",
    ]);
    expect(files["events.json"]).toContain("ws-body");
    expect(files["events.json"]).toContain("sse-body");
  });

  it.each(["websocket", "sse"] as const)("includes %s-only network reports", async (kind) => {
    const report = input();
    report.debuggerEvents[kind] = [
      {
        kind,
        timestamp: 10,
        event: "message",
        url: "https://example.test/stream",
        data: "stream-body",
      },
    ];
    const files = await exportFiles(report);
    expect(JSON.parse(files["network.json"])).toHaveLength(1);
    expect(JSON.parse(files["network.json"])[0].kind).toBe(kind);
  });

  it("unchecked network gates streams and resource aliases in all derived artifacts", async () => {
    const report = input();
    report.debuggerEvents.network = [
      { kind: "network", timestamp: 20, method: "GET", url: privateUrl },
    ];
    report.debuggerEvents.websocket = [
      {
        kind: "websocket",
        timestamp: 30,
        event: "message",
        url: "wss://example.test/ws",
        data: "private-ws-body",
      },
    ];
    report.debuggerEvents.sse = [
      {
        kind: "sse",
        timestamp: 10,
        event: "message",
        url: "https://example.test/sse",
        data: "private-sse-body",
      },
    ];
    report.debuggerEvents.performance = [
      perf(privateUrl),
      {
        kind: "performance",
        timestamp: 40,
        metric: "long-task",
        name: "longtask",
        value: 90,
        unit: "ms",
      },
    ];
    report.include = {
      console: true,
      network: false,
      interactions: true,
      screenshots: true,
      domSnapshots: true,
      replay: true,
      performance: true,
      video: true,
    };
    const files = await exportFiles(report);
    expect(files["network.json"]).toBeUndefined();
    const all = Object.values(files).join("\n");
    expect(all).not.toContain("legacy-original-secret");
    expect(all).not.toContain("private-ws-body");
    expect(all).not.toContain("private-sse-body");
    expect(
      JSON.parse(files["performance.json"]).events.map((event: { metric: string }) => event.metric)
    ).toEqual(["long-task"]);
  });
});
