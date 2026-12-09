import { logExtensionError } from "@/lib/error-log";

export interface DebugLog {
  enabled: boolean;
  entries: { at: number; event: string }[];
}

const STORAGE_KEY = "debugLog";
const MAX_ENTRIES = 200;
const MAX_EVENT_LENGTH = 120;

// Background-owned state; other extension pages read snapshots over messaging.
let log: DebugLog = { enabled: false, entries: [] };
let pendingWrite: Promise<void> | null = null;
let needsWrite = false;

function persist(): Promise<void> {
  needsWrite = true;
  if (!pendingWrite) {
    // Coalesce bursts without queuing an unbounded number of storage snapshots.
    // A clear/toggle also waits for any older write before its new state is saved.
    pendingWrite = Promise.resolve().then(async () => {
      try {
        while (needsWrite) {
          needsWrite = false;
          await chrome.storage.local.set({ [STORAGE_KEY]: getDebugLog() });
        }
      } finally {
        pendingWrite = null;
      }
    });
  }
  return pendingWrite;
}

/** Load once during background initialization, before accepting debug messages. */
export async function loadDebugLog(): Promise<void> {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const saved: unknown = result[STORAGE_KEY];
  log = { enabled: false, entries: [] };
  if (!saved || typeof saved !== "object") return;
  const { enabled, entries } = saved as Partial<DebugLog>;
  log.enabled = enabled === true;
  if (!Array.isArray(entries)) return;
  log.entries = entries
    .slice(-MAX_ENTRIES)
    .filter(
      (entry) =>
        entry &&
        Number.isFinite(entry.at) &&
        Number.isFinite(new Date(entry.at).getTime()) &&
        typeof entry.event === "string" &&
        entry.event.length > 0 &&
        entry.event.length <= MAX_EVENT_LENGTH
    )
    .map(({ at, event }) => ({ at, event }));
}

export function getDebugLog(): DebugLog {
  return { enabled: log.enabled, entries: log.entries.map(({ at, event }) => ({ at, event })) };
}

/** Applies immediately, independently of capture settings; keeps existing history. */
export async function setDebugMode(enabled: boolean): Promise<void> {
  log.enabled = enabled;
  await persist();
}

export async function clearDebugLog(): Promise<void> {
  log.entries = [];
  await persist();
}

/** Only call with static lifecycle markers, never errors, URLs, IDs, or page data. */
export function recordDebugEvent(event: string): void {
  if (!log.enabled || event.length === 0 || event.length > MAX_EVENT_LENGTH) return;
  log.entries.push({ at: Date.now(), event });
  if (log.entries.length > MAX_ENTRIES) log.entries.shift();
  void persist().catch((error: unknown) => logExtensionError("debug-log.persist", error));
}
