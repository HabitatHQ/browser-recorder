import { normalizeRedactionOptions } from "@browser-recorder/core";
import {
  type CaptureConfig,
  DEFAULT_CAPTURE_CONFIG,
  DEFAULT_NETWORK_FILTER,
  DEFAULT_RING_CONFIG,
  DEFAULT_RING_SCOPE,
  DEFAULT_VIDEO_CONFIG,
  type NetworkFilterConfig,
  type RingConfig,
  type RingSnapshot,
  type Session,
  type SessionCounts,
  type VideoConfig,
} from "./types";

// Shared OPFS prefix — all extension-owned OPFS files use this to avoid
// colliding with other extensions that might share the same origin storage.
export const OPFS_PREFIX = "chrome-recorder-";
export const STANDALONE_REPORT_LOCK = "standalone-report-registry";

export function debuggerEventsOpfsFilename(sessionId: string): string {
  return `${OPFS_PREFIX}events-${sessionId}.ndjson`;
}

export function screenshotOpfsFilename(sessionId: string, index: number): string {
  return `${OPFS_PREFIX}screenshot-${sessionId}-${index}.png`;
}

export function domSnapshotOpfsFilename(sessionId: string, key: string): string {
  return `${OPFS_PREFIX}dom-${sessionId}-${key}.html`;
}

// Standalone screenshot OPFS filename — uses the same slug-based convention as
// the zip export so the user sees a consistent name if they inspect the file.
export function standaloneScreenshotOpfsFilename(slug: string): string {
  return `${OPFS_PREFIX}screenshot-${slug}.png`;
}

// Standalone (non-session) DOM snapshot OPFS filename.
export function standaloneDomSnapshotOpfsFilename(slug: string): string {
  return `${OPFS_PREFIX}dom-${slug}.html`;
}

// rrweb replay events JSON for a session (experimental).
export function replayOpfsFilename(sessionId: string): string {
  return `${OPFS_PREFIX}replay-${sessionId}.json`;
}

// Crash-resilient ring buffer — a single rolling NDJSON file (all retained tabs).
// Survives a service-worker suspend and a browser crash/restart; pruned to the
// window on read. Fixed name so init can find and the OPFS sweep can exempt it.
export function ringBufferOpfsFilename(): string {
  return `${OPFS_PREFIX}ring-buffer.ndjson`;
}

const KEYS = {
  session: "session",
  counts: "counts",
  captureConfig: "captureConfig",
  networkFilter: "networkFilter",
  videoConfig: "videoConfig",
  // OPFS filenames for standalone (non-session) screenshots
  screenshotFilenames: "screenshotFilenames",
  // OPFS filenames for standalone (non-session) DOM snapshots
  domSnapshotFilenames: "domSnapshotFilenames",
  ringConfig: "ringConfig",
  ringSnapshot: "ringSnapshot",
  // Session-scoped hostnames the user pinned for ring recording.
  ringPins: "ringPins",
  // Crash-safe copy of the active session in chrome.storage.local. Unlike
  // chrome.storage.session this survives a browser crash. Cleared on discard.
  crashSession: "crashSession",
  reloadSessionState: "reloadSessionState",
} as const;

// Session state lives in chrome.storage.session (cleared on browser restart)
export async function getSession(): Promise<Session | null> {
  const result = await chrome.storage.session.get(KEYS.session);
  return (result[KEYS.session] as Session | undefined) ?? null;
}

/** Extension reload clears session storage; checkpoint before requesting it. */
export async function checkpointSessionForReload(): Promise<void> {
  const values = await chrome.storage.session.get(null);
  await chrome.storage.local.set({ [KEYS.reloadSessionState]: { version: 1, values } });
}

export async function clearSessionReloadCheckpoint(): Promise<void> {
  await chrome.storage.local.remove(KEYS.reloadSessionState);
}

/** Restore artifact registries before startup's orphan-file sweep can run. */
export async function restoreSessionAfterReload(): Promise<void> {
  const result = await chrome.storage.local.get(KEYS.reloadSessionState);
  const saved: unknown = result[KEYS.reloadSessionState];
  if (saved === undefined) return;
  if (
    !saved ||
    typeof saved !== "object" ||
    !("version" in saved) ||
    saved.version !== 1 ||
    !("values" in saved) ||
    !saved.values ||
    typeof saved.values !== "object" ||
    Array.isArray(saved.values)
  ) {
    throw new Error(
      "The saved session checkpoint is invalid. Existing recording files were not removed."
    );
  }
  await chrome.storage.session.set(saved.values as Record<string, unknown>);
  await clearSessionReloadCheckpoint();
}

/** Failed starts must not discard unrelated standalone artifact registries. */
export async function clearActiveSession(): Promise<void> {
  await chrome.storage.session.remove([KEYS.session, KEYS.counts]);
  await chrome.storage.local.remove(KEYS.crashSession);
}

export async function setSession(session: Session | null): Promise<void> {
  if (session === null) {
    await chrome.storage.session.remove([
      KEYS.session,
      KEYS.counts,
      KEYS.screenshotFilenames,
      KEYS.domSnapshotFilenames,
    ]);
    await chrome.storage.local.remove(KEYS.crashSession);
  } else {
    await chrome.storage.session.set({ [KEYS.session]: session });
    await chrome.storage.local.set({ [KEYS.crashSession]: session });
  }
}

// Returns the crash-safe session backup from chrome.storage.local. Only
// consulted by initState() when chrome.storage.session is empty (i.e. the
// browser restarted or crashed since the last recording).
export async function getLocalBackupSession(): Promise<Session | null> {
  const result = await chrome.storage.local.get(KEYS.crashSession);
  return (result[KEYS.crashSession] as Session | undefined) ?? null;
}

export async function getCounts(): Promise<SessionCounts> {
  const result = await chrome.storage.session.get(KEYS.counts);
  return (
    (result[KEYS.counts] as SessionCounts | undefined) ?? {
      console: 0,
      network: 0,
      interactions: 0,
      websocket: 0,
      sse: 0,
      domSnapshots: 0,
      screenshots: 0,
      errors: 0,
    }
  );
}

export async function saveCounts(counts: SessionCounts): Promise<void> {
  await chrome.storage.session.set({ [KEYS.counts]: counts });
}

// Standalone (non-session) screenshots — stored as OPFS filenames, not data URLs,
// to stay within chrome.storage.session's 10 MB quota.
export async function appendStandaloneScreenshotFilename(filename: string): Promise<void> {
  await navigator.locks.request(STANDALONE_REPORT_LOCK, async () => {
    const existing = await getStandaloneScreenshotFilenames();
    await chrome.storage.session.set({ [KEYS.screenshotFilenames]: [...existing, filename] });
  });
}

export async function getStandaloneScreenshotFilenames(): Promise<string[]> {
  const result = await chrome.storage.session.get(KEYS.screenshotFilenames);
  return (result[KEYS.screenshotFilenames] as string[] | undefined) ?? [];
}

// Standalone (non-session) DOM snapshots — stored as OPFS filenames, mirroring
// the standalone screenshot handling.
export async function appendStandaloneDomSnapshotFilename(filename: string): Promise<void> {
  await navigator.locks.request(STANDALONE_REPORT_LOCK, async () => {
    const existing = await getStandaloneDomSnapshotFilenames();
    await chrome.storage.session.set({ [KEYS.domSnapshotFilenames]: [...existing, filename] });
  });
}

export async function getStandaloneDomSnapshotFilenames(): Promise<string[]> {
  const result = await chrome.storage.session.get(KEYS.domSnapshotFilenames);
  return (result[KEYS.domSnapshotFilenames] as string[] | undefined) ?? [];
}

// Settings live in chrome.storage.local (persistent)
export async function getSettings(): Promise<{
  captureConfig: CaptureConfig;
  networkFilter: NetworkFilterConfig;
  videoConfig: VideoConfig;
}> {
  const result = await chrome.storage.local.get([
    KEYS.captureConfig,
    KEYS.networkFilter,
    KEYS.videoConfig,
  ]);
  const networkFilter = result[KEYS.networkFilter] as Partial<NetworkFilterConfig> | undefined;
  return {
    captureConfig: {
      ...DEFAULT_CAPTURE_CONFIG,
      ...(result[KEYS.captureConfig] as CaptureConfig | undefined),
    },
    networkFilter: {
      ...DEFAULT_NETWORK_FILTER,
      ...networkFilter,
      redaction: normalizeRedactionOptions(networkFilter?.redaction),
    },
    videoConfig: {
      ...DEFAULT_VIDEO_CONFIG,
      ...(result[KEYS.videoConfig] as VideoConfig | undefined),
    },
  };
}

export async function saveSettings(
  captureConfig: CaptureConfig,
  networkFilter: NetworkFilterConfig,
  videoConfig: VideoConfig
): Promise<void> {
  await chrome.storage.local.set({
    [KEYS.captureConfig]: captureConfig,
    [KEYS.networkFilter]: {
      ...networkFilter,
      redaction: normalizeRedactionOptions(networkFilter.redaction),
    },
    [KEYS.videoConfig]: videoConfig,
  });
}

/** Restore capture defaults without deleting recordings or diagnostic history. */
export async function resetPreferences(): Promise<void> {
  await chrome.storage.local.remove([
    KEYS.captureConfig,
    KEYS.networkFilter,
    KEYS.videoConfig,
    KEYS.ringConfig,
  ]);
  await chrome.storage.session.remove(KEYS.ringPins);
}

export async function getRingConfig(): Promise<RingConfig> {
  const result = await chrome.storage.local.get(KEYS.ringConfig);
  const stored = result[KEYS.ringConfig] as Partial<RingConfig> | undefined;
  // Merge defaults so configs stored before `scope` existed gain it, and a
  // partially-written scope still has every field.
  return {
    ...DEFAULT_RING_CONFIG,
    ...stored,
    scope: { ...DEFAULT_RING_SCOPE, ...stored?.scope },
  };
}

export async function saveRingConfig(ringConfig: RingConfig): Promise<void> {
  await chrome.storage.local.set({ [KEYS.ringConfig]: ringConfig });
}

// Ring pins — session-scoped hostnames the user opted into from the popup.
// chrome.storage.session is cleared on browser restart, matching the pin's
// intended lifetime, and survives a service-worker suspend.
export async function getRingPins(): Promise<string[]> {
  const result = await chrome.storage.session.get(KEYS.ringPins);
  return (result[KEYS.ringPins] as string[] | undefined) ?? [];
}

export async function setRingPins(pins: string[]): Promise<void> {
  await chrome.storage.session.set({ [KEYS.ringPins]: pins });
}

export async function addRingPin(host: string): Promise<string[]> {
  const pins = await getRingPins();
  if (pins.includes(host)) return pins;
  const next = [...pins, host];
  await setRingPins(next);
  return next;
}

export async function removeRingPin(host: string): Promise<string[]> {
  const next = (await getRingPins()).filter((h) => h !== host);
  await setRingPins(next);
  return next;
}

export async function setRingSnapshot(snapshot: RingSnapshot | null): Promise<void> {
  if (snapshot === null) {
    await chrome.storage.session.remove(KEYS.ringSnapshot);
  } else {
    await chrome.storage.session.set({ [KEYS.ringSnapshot]: snapshot });
  }
}

export async function getRingSnapshot(): Promise<RingSnapshot | null> {
  const result = await chrome.storage.session.get(KEYS.ringSnapshot);
  return (result[KEYS.ringSnapshot] as RingSnapshot | undefined) ?? null;
}
