import { afterEach, describe, expect, it, vi } from "vitest";
import { copyScreenshot, screenshotPng } from "./screenshot";
import type { ScreenshotEntry } from "./types";

const source: ScreenshotEntry = {
  dataUrl: "data:image/png;base64,iVBORw0KGgo=",
  annotatedBlob: null,
  layers: [],
};

afterEach(() => vi.unstubAllGlobals());

describe("screenshot PNG selection", () => {
  it("selects the exact final render for sharing, not the unredacted editing base", async () => {
    const png = new Blob([new Uint8Array([137, 80, 78, 71, 42])], { type: "image/png" });
    const entry: ScreenshotEntry = {
      ...source,
      annotatedBlob: png,
      layers: [{ kind: "blur", start: { x: 0, y: 0 }, end: { x: 20, y: 20 } }],
    };
    expect(screenshotPng(entry)).toBe(png);
    expect(new Uint8Array(await screenshotPng(entry).arrayBuffer())).toEqual(
      new Uint8Array([137, 80, 78, 71, 42])
    );
    expect(entry.dataUrl).toBe(source.dataUrl);
    expect(entry.layers).toHaveLength(1);
  });

  it("decodes the original PNG only when no committed annotation exists", async () => {
    const png = screenshotPng(source);
    expect(png.type).toBe("image/png");
    expect(new Uint8Array(await png.arrayBuffer())).toEqual(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    );
  });

  it("rejects non-PNG sources and renders rather than mislabelling their bytes", () => {
    expect(() => screenshotPng({ ...source, dataUrl: "data:image/jpeg;base64,AAAA" })).toThrow(
      "not a PNG"
    );
    expect(() =>
      screenshotPng({ ...source, annotatedBlob: new Blob(["html"], { type: "text/html" }) })
    ).toThrow("not a PNG");
  });
});

describe("native image clipboard writing", () => {
  it("writes image/png immediately from the same final Blob used for download, with no clipboard read", async () => {
    const png = new Blob(["final render"], { type: "image/png" });
    const entry = { ...source, annotatedBlob: png };
    const items: Record<string, Blob>[] = [];
    let writeCalled = false;
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(data: Record<string, Blob>) {
          items.push(data);
        }
      }
    );
    vi.stubGlobal("navigator", {
      clipboard: {
        write: async () => {
          writeCalled = true;
        },
        get read() {
          throw new Error("Product must not read the clipboard");
        },
      },
    });
    const writing = copyScreenshot(entry);
    // No asynchronous conversion before write: retain activation from the user's click.
    expect(writeCalled).toBe(true);
    await writing;
    expect(items).toHaveLength(1);
    expect(Object.keys(items[0])).toEqual(["image/png"]);
    expect(items[0]["image/png"]).toBe(screenshotPng(entry));
    expect(entry.annotatedBlob).toBe(png);
  });

  it("does not report completion until the browser's write resolves", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vi.stubGlobal("ClipboardItem", class {});
    vi.stubGlobal("navigator", { clipboard: { write: () => promise } });
    let completed = false;
    const writing = copyScreenshot(source).then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    resolve();
    await writing;
    expect(completed).toBe(true);
  });

  it("propagates denied writes without fake success or alternate clipboard APIs", async () => {
    const denied = new DOMException("Clipboard permission denied", "NotAllowedError");
    vi.stubGlobal("ClipboardItem", class {});
    vi.stubGlobal("navigator", {
      clipboard: {
        write: async () => {
          throw denied;
        },
      },
    });
    await expect(copyScreenshot(source)).rejects.toBe(denied);
  });

  it("surfaces ClipboardItem construction failure", async () => {
    let wrote = false;
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor() {
          throw new Error("PNG not supported");
        }
      }
    );
    vi.stubGlobal("navigator", {
      clipboard: {
        write: async () => {
          wrote = true;
        },
      },
    });
    await expect(copyScreenshot(source)).rejects.toThrow("PNG not supported");
    expect(wrote).toBe(false);
  });

  it.each(["clipboard", "ClipboardItem"])("explains unavailable %s", async (unavailable) => {
    vi.stubGlobal("ClipboardItem", unavailable === "ClipboardItem" ? undefined : class {});
    vi.stubGlobal("navigator", {
      clipboard: unavailable === "clipboard" ? undefined : { write: async () => {} },
    });
    await expect(copyScreenshot(source)).rejects.toThrow("unavailable");
  });
});
