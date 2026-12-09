import { checkpointSessionForReload, clearSessionReloadCheckpoint } from "./storage";

export type RecoveryAction = "restart" | "clear-cache" | "reset-preferences";

/** Cache Storage is origin-scoped; never clear website/browser HTTP caches here. */
export async function clearExtensionCaches(): Promise<number> {
  if (typeof caches === "undefined") {
    throw new Error("Cache Storage is unavailable in this browser.");
  }
  const names = await caches.keys();
  let removed = 0;
  for (const name of names) {
    if (await caches.delete(name)) removed++;
  }
  return removed;
}

/** Preserve volatile artifact metadata without depending on the background worker. */
export async function restartExtensionWorkers(): Promise<void> {
  await checkpointSessionForReload();
  try {
    chrome.runtime.reload();
  } catch (error) {
    await clearSessionReloadCheckpoint();
    throw error;
  }
}
