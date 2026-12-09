import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendStandaloneScreenshotFilename,
  getSettings,
  getStandaloneScreenshotFilenames,
  saveSettings,
} from "./storage";
import { DEFAULT_CAPTURE_CONFIG, DEFAULT_NETWORK_FILTER, DEFAULT_VIDEO_CONFIG } from "./types";

function setup(local: Record<string, unknown> = {}) {
  const session: Record<string, unknown> = {};
  const area = (data: Record<string, unknown>) => ({
    get: async (keys: string | string[]) => {
      const snapshot = Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).map((key) => [key, structuredClone(data[key])])
      );
      await Promise.resolve();
      return snapshot;
    },
    set: vi.fn(async (values: Record<string, unknown>) => {
      Object.assign(data, structuredClone(values));
    }),
  });
  const sessionArea = area(session);
  vi.stubGlobal("chrome", { storage: { local: area(local), session: sessionArea } });
  let pending: Promise<unknown> = Promise.resolve();
  vi.stubGlobal("navigator", {
    locks: {
      request: (_name: string, work: () => Promise<unknown>) => {
        const next = pending.then(work);
        pending = next.catch(() => {});
        return next;
      },
    },
  });
  return { local, sessionArea };
}

afterEach(() => vi.unstubAllGlobals());

describe("redaction preferences", () => {
  it("retains older capture preferences while defaulting to full replacement", async () => {
    setup({ networkFilter: { captureRequestBodies: false } });
    const { networkFilter } = await getSettings();
    expect(networkFilter.captureRequestBodies).toBe(false);
    expect(networkFilter.redaction).toEqual({ mode: "replace", suffixLength: 4 });
  });

  it("normalizes persisted and submitted suffix limits", async () => {
    const { local } = setup({
      networkFilter: { redaction: { mode: "suffix", suffixLength: 100 } },
    });
    expect((await getSettings()).networkFilter.redaction).toEqual({
      mode: "suffix",
      suffixLength: 16,
    });
    await saveSettings(
      DEFAULT_CAPTURE_CONFIG,
      { ...DEFAULT_NETWORK_FILTER, redaction: { mode: "suffix", suffixLength: 0 } },
      DEFAULT_VIDEO_CONFIG
    );
    expect((local.networkFilter as typeof DEFAULT_NETWORK_FILTER).redaction).toEqual({
      mode: "suffix",
      suffixLength: 1,
    });
  });
});

describe("standalone capture registry", () => {
  it("retains both captures when screenshot registration overlaps", async () => {
    setup();
    await Promise.all([
      appendStandaloneScreenshotFilename("first.png"),
      appendStandaloneScreenshotFilename("second.png"),
    ]);
    expect(await getStandaloneScreenshotFilenames()).toEqual(["first.png", "second.png"]);
  });

  it("surfaces a failed registration and permits a later capture", async () => {
    const { sessionArea } = setup();
    sessionArea.set.mockRejectedValueOnce(new Error("Storage full"));
    await expect(appendStandaloneScreenshotFilename("failed.png")).rejects.toThrow("Storage full");
    await appendStandaloneScreenshotFilename("retained.png");
    expect(await getStandaloneScreenshotFilenames()).toEqual(["retained.png"]);
  });
});
