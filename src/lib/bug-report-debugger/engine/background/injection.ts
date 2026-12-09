import type { NetworkCapturePolicyInput } from "@/capture-core/debugger/engine/page/network/policy";

export interface BridgeCaptureConfig {
  console?: boolean;
  interactions?: boolean;
  fullSelectorPath?: boolean;
  performance?: boolean;
  network?: NetworkCapturePolicyInput;
}
import { captureTargetError } from "@/lib/capture-target";
import { reportNonFatalError } from "@/shared/lib/errors";

// WXT bundles defineUnlistedScript entrypoints to these filenames
const CONTENT_BRIDGE_FILE = "debugger-content-bridge.js";
const PAGE_RUNTIME_FILE = "debugger-page.js";
const INJECTION_TIMEOUT_MS = 10_000;

// Browser permission prompts and navigations can leave executeScript pending.
// Bound each request here so a late result cannot resume a failed session start.
export async function executeDebuggerScript<Args extends unknown[], Result>(
  injection: chrome.scripting.ScriptInjection<Args, Result>
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Promise.withResolvers is unavailable on supported older Chromium versions.
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          "Page capture did not respond within 10 seconds. Check the extension's site access, wait for the page to finish loading, then try again."
        )
      );
    }, INJECTION_TIMEOUT_MS);
  });
  try {
    await Promise.race([chrome.scripting.executeScript(injection), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export function createSessionId(): string {
  return typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID()
    : `dbg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function injectDebuggerScriptIntoTab(
  tabId: number,
  config: BridgeCaptureConfig = {}
): Promise<void> {
  if (!chrome.scripting?.executeScript)
    throw new Error("Page capture is unavailable in this browser.");
  try {
    await executeDebuggerScript({ target: { tabId }, files: [CONTENT_BRIDGE_FILE] });
    await executeDebuggerScript({
      target: { tabId },
      world: "MAIN",
      func: (cfg: BridgeCaptureConfig) => {
        (
          window as Window & { __recorderCaptureConfig?: BridgeCaptureConfig }
        ).__recorderCaptureConfig = cfg;
      },
      args: [config],
    });
    await executeDebuggerScript({
      target: { tabId },
      world: "MAIN",
      files: [PAGE_RUNTIME_FILE],
    });
  } catch (error) {
    reportNonFatalError(`Failed to inject debugger into tab ${tabId}`, error);
    throw error;
  }
}

export function isInjectablePageUrl(url: string): boolean {
  return captureTargetError(url) === null;
}
