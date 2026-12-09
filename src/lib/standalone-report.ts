import { reportNonFatalError } from "@/shared/lib/errors";
import { STANDALONE_REPORT_LOCK } from "./storage";
import type { AnnotationLayer } from "./types";

export type StandaloneReportKind = "screenshot" | "snapshot";

export interface StandaloneReport {
  id: string;
  kind: StandaloneReportKind;
  filename: string;
  layers: AnnotationLayer[];
  annotatedFilename: string | null;
  // Superseded renders are removed only after a replacement has committed.
  annotationFiles: string[];
}

const KEY_PREFIX = "standaloneReport:";

function reportKey(id: string): string {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error("Invalid standalone report ID");
  return `${KEY_PREFIX}${id}`;
}

function isLayer(value: unknown): value is AnnotationLayer {
  if (!value || typeof value !== "object") return false;
  const layer = value as AnnotationLayer;
  const isPoint = (point: AnnotationLayer["start"]) =>
    !!point && Number.isFinite(point.x) && Number.isFinite(point.y);
  return (
    isPoint(layer.start) &&
    isPoint(layer.end) &&
    (layer.kind === "blur" ||
      ((layer.kind === "arrow" || layer.kind === "rect") && typeof layer.color === "string"))
  );
}

function parseReport(value: unknown, id: string): StandaloneReport {
  const report = value as StandaloneReport | undefined;
  if (
    !report ||
    report.id !== id ||
    (report.kind !== "screenshot" && report.kind !== "snapshot") ||
    typeof report.filename !== "string" ||
    !Array.isArray(report.layers) ||
    !report.layers.every(isLayer) ||
    !Array.isArray(report.annotationFiles) ||
    !report.annotationFiles.every((name) => typeof name === "string") ||
    (report.annotatedFilename !== null &&
      (typeof report.annotatedFilename !== "string" ||
        !report.annotationFiles.includes(report.annotatedFilename)))
  )
    throw new Error("Standalone report is unavailable or its metadata is invalid");
  return report;
}

export async function createStandaloneReport(
  kind: StandaloneReportKind,
  filename: string
): Promise<string> {
  return navigator.locks.request(STANDALONE_REPORT_LOCK, async () => {
    const id = crypto.randomUUID();
    const report: StandaloneReport = {
      id,
      kind,
      filename,
      layers: [],
      annotatedFilename: null,
      annotationFiles: [],
    };
    await chrome.storage.local.set({ [reportKey(id)]: report });
    return id;
  });
}

export async function loadStandaloneReport(id: string): Promise<StandaloneReport> {
  const key = reportKey(id);
  const stored = await chrome.storage.local.get(key);
  return parseReport(stored[key], id);
}

async function readReportFilenames(): Promise<string[]> {
  const stored = await chrome.storage.local.get(null);
  const filenames = new Set<string>();
  for (const [key, value] of Object.entries(stored)) {
    if (!key.startsWith(KEY_PREFIX)) continue;
    const report = parseReport(value, key.slice(KEY_PREFIX.length));
    filenames.add(report.filename);
    for (const filename of report.annotationFiles) filenames.add(filename);
  }
  return [...filenames];
}

/** Keep startup's protected-file snapshot valid until its orphan sweep finishes. */
export async function withStandaloneReportFiles<T>(
  work: (filenames: string[]) => Promise<T>
): Promise<T> {
  return navigator.locks.request(STANDALONE_REPORT_LOCK, async () =>
    work(await readReportFilenames())
  );
}

/** Startup must protect these files even after session storage has been cleared. */
export async function listStandaloneReportFilenames(): Promise<string[]> {
  return withStandaloneReportFiles(async (filenames) => filenames);
}

export async function readStandaloneReportFile(filename: string): Promise<File> {
  const dir = await navigator.storage.getDirectory();
  return (await dir.getFileHandle(filename)).getFile();
}

export async function saveStandaloneScreenshot(
  id: string,
  blob: Blob,
  layers: AnnotationLayer[]
): Promise<void> {
  if (blob.type !== "image/png") throw new Error("Annotated screenshot must be a PNG");
  await navigator.locks.request(STANDALONE_REPORT_LOCK, async () => {
    const report = await loadStandaloneReport(id);
    if (report.kind !== "screenshot") throw new Error("This report is not a screenshot");
    const filename = `chrome-recorder-annotation-${id}-${crypto.randomUUID()}.png`;
    const dir = await navigator.storage.getDirectory();
    let writable: FileSystemWritableFileStream | null = null;
    try {
      const handle = await dir.getFileHandle(filename, { create: true });
      writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      await chrome.storage.local.set({
        [reportKey(id)]: {
          ...report,
          layers,
          annotatedFilename: filename,
          annotationFiles: [filename],
        } satisfies StandaloneReport,
      });
    } catch (error) {
      // Only this uncommitted revision is disposable; the source and prior save stay intact.
      await writable?.abort().catch(() => {});
      await dir.removeEntry(filename).catch(() => {});
      throw error;
    }
    for (const previous of report.annotationFiles) {
      try {
        await removeFile(dir, previous);
      } catch (error) {
        // The new render is committed; startup's orphan sweep can retry old-file cleanup.
        reportNonFatalError("Could not remove a superseded screenshot render", error);
      }
    }
  });
}

async function removeFile(dir: FileSystemDirectoryHandle, filename: string): Promise<void> {
  try {
    await dir.removeEntry(filename);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
  }
}

/** Called only after successful export or an explicit delete, never while loading/copying. */
export async function deleteStandaloneReport(id: string): Promise<void> {
  await navigator.locks.request(STANDALONE_REPORT_LOCK, async () => {
    const report = await loadStandaloneReport(id);
    const stored = await chrome.storage.local.get(null);
    const protectedFiles = new Set<string>();
    for (const [key, value] of Object.entries(stored)) {
      if (!key.startsWith(KEY_PREFIX) || key === reportKey(id)) continue;
      const other = parseReport(value, key.slice(KEY_PREFIX.length));
      protectedFiles.add(other.filename);
      for (const filename of other.annotationFiles) protectedFiles.add(filename);
    }
    const dir = await navigator.storage.getDirectory();
    for (const filename of [report.filename, ...report.annotationFiles]) {
      if (!protectedFiles.has(filename)) await removeFile(dir, filename);
    }
    const registryKey =
      report.kind === "screenshot" ? "screenshotFilenames" : "domSnapshotFilenames";
    const registry = await chrome.storage.session.get(registryKey);
    const filenames = (registry[registryKey] ?? []) as string[];
    if (!protectedFiles.has(report.filename)) {
      await chrome.storage.session.set({
        [registryKey]: filenames.filter((filename) => filename !== report.filename),
      });
    }
    await chrome.storage.local.remove(reportKey(id));
  });
}
