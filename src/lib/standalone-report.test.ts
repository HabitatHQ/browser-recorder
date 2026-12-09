import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createStandaloneReport,
  deleteStandaloneReport,
  listStandaloneReportFilenames,
  loadStandaloneReport,
  readStandaloneReportFile,
  saveStandaloneScreenshot,
  withStandaloneReportFiles,
} from "./standalone-report";
import type { AnnotationLayer } from "./types";

const layers: AnnotationLayer[] = [
  { kind: "blur", start: { x: 10, y: 20 }, end: { x: 90, y: 60 } },
  { kind: "arrow", start: { x: 0, y: 0 }, end: { x: 10, y: 20 }, color: "#ef4444" },
];

function fixture() {
  const local: Record<string, unknown> = { unrelatedSetting: "preserved" };
  const session: Record<string, unknown> = {
    screenshotFilenames: ["first.png", "second.png"],
    domSnapshotFilenames: ["first.html", "second.html"],
  };
  const files = new Map<string, Blob>([
    ["first.png", new Blob(["source one"], { type: "image/png" })],
    ["second.png", new Blob(["source two"], { type: "image/png" })],
    ["first.html", new Blob(["<html>one</html>"], { type: "text/html" })],
    ["second.html", new Blob(["<html>two</html>"], { type: "text/html" })],
  ]);
  const failures = {
    localSet: false,
    localGet: false,
    open: false,
    write: false,
    remove: false,
    registry: false,
  };
  function area(data: Record<string, unknown>, persistent: boolean) {
    return {
      get: async (key: string | null) => {
        if (persistent && failures.localGet) throw new Error("Metadata read denied");
        return structuredClone(key === null ? data : { [key]: data[key] });
      },
      set: async (values: Record<string, unknown>) => {
        if (persistent && failures.localSet) throw new Error("Metadata write denied");
        if (!persistent && failures.registry) throw new Error("Registry write denied");
        Object.assign(data, structuredClone(values));
      },
      remove: async (key: string) => {
        delete data[key];
      },
    };
  }
  let id = 0;
  vi.stubGlobal("crypto", { randomUUID: () => `id-${++id}` });
  vi.stubGlobal("chrome", { storage: { local: area(local, true), session: area(session, false) } });
  // Serialize the real unmanaged lock boundary without mocking any report operations.
  let queue = Promise.resolve();
  vi.stubGlobal("navigator", {
    locks: {
      request: (_name: string, operation: () => Promise<unknown>) => {
        const result = queue.then(operation);
        queue = result.then(
          () => undefined,
          () => undefined
        );
        return result;
      },
    },
    storage: {
      getDirectory: async () => ({
        getFileHandle: async (name: string, options?: { create?: boolean }) => {
          if (!files.has(name)) {
            if (!options?.create) throw new DOMException("Missing file", "NotFoundError");
            files.set(name, new Blob());
          }
          return {
            getFile: async () => {
              const file = files.get(name);
              if (!file) throw new DOMException("Missing file", "NotFoundError");
              return new File([file], name, { type: file.type });
            },
            createWritable: async () => {
              if (failures.open) throw new Error("OPFS open denied");
              let pending: Blob | null = null;
              return {
                write: async (blob: Blob) => {
                  if (failures.write) throw new Error("OPFS write denied");
                  pending = blob;
                },
                close: async () => {
                  if (pending) files.set(name, pending);
                },
                abort: async () => {},
              };
            },
          };
        },
        removeEntry: async (name: string) => {
          if (failures.remove) throw new Error("OPFS deletion denied");
          if (!files.delete(name)) throw new DOMException("Missing file", "NotFoundError");
        },
      }),
    },
  });
  return { local, session, files, failures };
}

afterEach(() => vi.unstubAllGlobals());

describe("standalone report persistence", () => {
  it("keeps sidecar creation serialized behind a protected startup sweep", async () => {
    const { files } = fixture();
    const id = await createStandaloneReport("screenshot", "first.png");
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const sweep = withStandaloneReportFiles(async (protectedFiles) => {
      expect(protectedFiles).toEqual(["first.png"]);
      entered.resolve();
      await release.promise;
      // The sidecar cannot appear after this snapshot but before the sweep's deletes.
      expect([...files.keys()].filter((name) => name.includes("annotation"))).toEqual([]);
    });
    await entered.promise;
    const save = saveStandaloneScreenshot(id, new Blob(["render"], { type: "image/png" }), layers);
    await Promise.resolve();
    expect([...files.keys()].filter((name) => name.includes("annotation"))).toEqual([]);
    release.resolve();
    await Promise.all([sweep, save]);
    expect((await loadStandaloneReport(id)).annotatedFilename).not.toBeNull();
  });

  it("reloads concurrent screenshot and DOM reports without consuming files or global registries", async () => {
    const { local, session, files } = fixture();
    const originalSession = structuredClone(session);
    const [first, second, snapshot] = await Promise.all([
      createStandaloneReport("screenshot", "first.png"),
      createStandaloneReport("screenshot", "second.png"),
      createStandaloneReport("snapshot", "first.html"),
    ]);
    expect(new Set([first, second, snapshot]).size).toBe(3);
    for (let reload = 0; reload < 3; reload++) {
      expect((await loadStandaloneReport(first)).filename).toBe("first.png");
      expect((await loadStandaloneReport(second)).filename).toBe("second.png");
      expect(
        await (
          await readStandaloneReportFile((await loadStandaloneReport(snapshot)).filename)
        ).text()
      ).toBe("<html>one</html>");
      expect(await (await readStandaloneReportFile("first.png")).text()).toBe("source one");
    }
    expect(session).toEqual(originalSession);
    expect(files.size).toBe(4);
    expect(local.unrelatedSetting).toBe("preserved");
  });

  it("restores typed layers and the exact committed PNG across page and extension reload", async () => {
    const { files, session } = fixture();
    const id = await createStandaloneReport("screenshot", "first.png");
    const png = new Blob([new Uint8Array([137, 80, 78, 71, 42])], { type: "image/png" });
    await saveStandaloneScreenshot(id, png, layers);
    // Chrome clears session storage on a full extension reload; metadata remains local.
    for (const key of Object.keys(session)) delete session[key];
    const restored = await loadStandaloneReport(id);
    expect(restored.layers).toEqual(layers);
    if (!restored.annotatedFilename) throw new Error("The saved PNG is missing");
    expect(
      await (await readStandaloneReportFile(restored.annotatedFilename)).arrayBuffer()
    ).toEqual(await png.arrayBuffer());
    expect(files.get("first.png")).not.toBe(png);
    expect(await listStandaloneReportFilenames()).toEqual([
      "first.png",
      restored.annotatedFilename,
    ]);
  });

  it("persists intentional Undo and Clear as new renders while retaining the source", async () => {
    const { files } = fixture();
    const id = await createStandaloneReport("screenshot", "first.png");
    await saveStandaloneScreenshot(id, new Blob(["both"], { type: "image/png" }), layers);
    await saveStandaloneScreenshot(
      id,
      new Blob(["undo"], { type: "image/png" }),
      layers.slice(0, 1)
    );
    expect((await loadStandaloneReport(id)).layers).toEqual(layers.slice(0, 1));
    await saveStandaloneScreenshot(id, new Blob(["clear"], { type: "image/png" }), []);
    const restored = await loadStandaloneReport(id);
    expect(restored.layers).toEqual([]);
    expect(await files.get(restored.annotatedFilename ?? "")?.text()).toBe("clear");
    expect(await files.get("first.png")?.text()).toBe("source one");
    const retainedRenders = [...files.keys()].filter((name) =>
      name.startsWith("chrome-recorder-annotation-")
    );
    expect(retainedRenders).toEqual([restored.annotatedFilename]);
  });

  it("deletes only the chosen report, its revisions, and its own registry entry", async () => {
    const { local, session, files } = fixture();
    const first = await createStandaloneReport("screenshot", "first.png");
    const second = await createStandaloneReport("screenshot", "second.png");
    const snapshot = await createStandaloneReport("snapshot", "first.html");
    await saveStandaloneScreenshot(first, new Blob(["v1"], { type: "image/png" }), layers);
    await saveStandaloneScreenshot(first, new Blob(["v2"], { type: "image/png" }), []);
    const revisions = (await loadStandaloneReport(first)).annotationFiles;
    await Promise.all([deleteStandaloneReport(first), deleteStandaloneReport(snapshot)]);
    expect(files.has("first.png")).toBe(false);
    expect(revisions.some((name) => files.has(name))).toBe(false);
    expect(files.has("first.html")).toBe(false);
    expect(files.has("second.png")).toBe(true);
    expect(session.screenshotFilenames).toEqual(["second.png"]);
    expect(session.domSnapshotFilenames).toEqual(["second.html"]);
    expect((await loadStandaloneReport(second)).filename).toBe("second.png");
    await expect(loadStandaloneReport(first)).rejects.toThrow("unavailable");
    expect(local.unrelatedSetting).toBe("preserved");
  });

  it("protects a source still owned by another report", async () => {
    const { session, files } = fixture();
    const first = await createStandaloneReport("screenshot", "first.png");
    const second = await createStandaloneReport("screenshot", "first.png");
    await deleteStandaloneReport(first);
    expect(files.has("first.png")).toBe(true);
    expect(session.screenshotFilenames).toEqual(["first.png", "second.png"]);
    expect((await loadStandaloneReport(second)).filename).toBe("first.png");
  });

  it.each(["open", "write", "localSet"] as const)(
    "preserves the prior save when %s fails and surfaces the failure",
    async (failure) => {
      const { files, failures } = fixture();
      const id = await createStandaloneReport("screenshot", "first.png");
      await saveStandaloneScreenshot(id, new Blob(["saved"], { type: "image/png" }), layers);
      const before = await loadStandaloneReport(id);
      const names = [...files.keys()];
      failures[failure] = true;
      await expect(
        saveStandaloneScreenshot(id, new Blob(["failed"], { type: "image/png" }), [])
      ).rejects.toThrow("denied");
      expect(await loadStandaloneReport(id)).toEqual(before);
      expect([...files.keys()]).toEqual(names);
      expect(await files.get(before.annotatedFilename ?? "")?.text()).toBe("saved");
    }
  );

  it("does not erase metadata or other reports on cleanup failure, and supports retry", async () => {
    const { files, failures } = fixture();
    const first = await createStandaloneReport("snapshot", "first.html");
    const second = await createStandaloneReport("snapshot", "second.html");
    failures.remove = true;
    await expect(deleteStandaloneReport(first)).rejects.toThrow("deletion denied");
    expect((await loadStandaloneReport(first)).filename).toBe("first.html");
    expect(files.has("first.html")).toBe(true);
    failures.remove = false;
    failures.registry = true;
    await expect(deleteStandaloneReport(first)).rejects.toThrow("Registry write denied");
    expect((await loadStandaloneReport(first)).filename).toBe("first.html");
    failures.registry = false;
    await deleteStandaloneReport(first);
    expect((await loadStandaloneReport(second)).filename).toBe("second.html");
    expect(files.has("second.html")).toBe(true);
  });

  it("fails closed on missing/corrupt metadata, storage failures, and missing source bytes", async () => {
    const { local, files, failures } = fixture();
    failures.localSet = true;
    await expect(createStandaloneReport("screenshot", "first.png")).rejects.toThrow("write denied");
    expect(files.has("first.png")).toBe(true);
    failures.localSet = false;
    await expect(loadStandaloneReport("missing")).rejects.toThrow("unavailable");
    const id = await createStandaloneReport("screenshot", "first.png");
    files.delete("first.png");
    await expect(
      readStandaloneReportFile((await loadStandaloneReport(id)).filename)
    ).rejects.toThrow("Missing file");
    failures.localGet = true;
    await expect(listStandaloneReportFilenames()).rejects.toThrow("Metadata read denied");
    failures.localGet = false;
    local[`standaloneReport:${id}`] = {
      ...(local[`standaloneReport:${id}`] as object),
      layers: [{ kind: "blur" }],
    };
    await expect(loadStandaloneReport(id)).rejects.toThrow("invalid");
    await expect(listStandaloneReportFilenames()).rejects.toThrow("invalid");
  });
});
