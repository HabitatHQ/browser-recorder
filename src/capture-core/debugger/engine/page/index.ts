import { installActionAndNavigationCapture } from "./actions";
import { installConsoleCapture } from "./console";
import { INSTALL_FLAG } from "./constants";
import { createPageDiagnostics } from "./diagnostics";
import { createEventQueue } from "./event-queue";
import { type SSEPayload, type WebSocketPayload, installNetworkCapture } from "./network";
import { type NetworkCapturePolicyInput, compileNetworkCapturePolicy } from "./network/policy";
import { type PerformancePayload, installPerformanceCapture } from "./performance";
import { createStringifyValue } from "./serializer";
import type { ConsoleLevel } from "./types";
import { installUncaughtExceptionCapture } from "./uncaught";
import {
  configureCaptureRedaction,
  createNonFatalReporter,
  redactSensitiveQueryParams,
  sanitizeCapturedBody,
  truncate,
} from "./utils";

interface PageRuntimeConfig {
  fullSelectorPath?: boolean;
  console?: boolean;
  interactions?: boolean;
  /** Capture Web Vitals / long tasks / resource timing / memory / fps (beta). */
  performance?: boolean;
  network?: NetworkCapturePolicyInput;
}

export function installDebuggerPageRuntime(config: PageRuntimeConfig = {}): void {
  const scope = window as Window & {
    [INSTALL_FLAG]?: (next: PageRuntimeConfig) => void;
    __recorderCaptureConfig?: PageRuntimeConfig;
  };
  // The injected handoff must not leave the private key on a public global.
  scope.__recorderCaptureConfig = undefined;

  if (scope[INSTALL_FLAG]) {
    scope[INSTALL_FLAG](config);
    return;
  }

  let currentConfig = config;
  const policy = compileNetworkCapturePolicy(config.network);
  configureCaptureRedaction(config.network?.redaction, config.network?.redactionKey);

  const diagnostics = createPageDiagnostics(window);
  const reporter = diagnostics.createReporter(createNonFatalReporter());
  const { enqueueEvent, flushEventQueue, discardEvents } = createEventQueue({
    recordQueuedEvent: diagnostics.recordQueuedEvent,
    recordFlushedBatch: diagnostics.recordFlushedBatch,
  });
  const stringifyValue = createStringifyValue(reporter);

  const postAction = (
    actionType: string,
    target: string | undefined,
    metadata?: Record<string, unknown>
  ) => {
    if (currentConfig.interactions === false) return;
    diagnostics.recordActionEvent();
    enqueueEvent({
      kind: "action",
      timestamp: Date.now(),
      actionType,
      target,
      metadata,
    });
  };

  const postConsole = (level: ConsoleLevel, args: unknown[]) => {
    if (currentConfig.console === false) return;
    diagnostics.recordConsoleEvent();
    const serializedArgs: string[] = [];
    for (const arg of args) {
      serializedArgs.push(stringifyValue(arg));
    }

    enqueueEvent({
      kind: "console",
      timestamp: Date.now(),
      level,
      message: truncate(serializedArgs.join(" ")),
      metadata: {
        argumentCount: args.length,
      },
    });
  };

  const postNetwork = (payload: {
    method: string;
    url: string;
    status?: number;
    duration?: number;
    requestHeaders?: Record<string, string>;
    responseHeaders?: Record<string, string>;
    requestBody?: string;
    responseBody?: string;
  }) => {
    diagnostics.recordNetworkEvent(payload.url);
    enqueueEvent({ kind: "network", timestamp: Date.now(), ...payload });
  };

  const postWebSocket = (payload: WebSocketPayload) => {
    if (!policy.shouldCaptureUrl(payload.url)) return;
    enqueueEvent({
      kind: "websocket",
      timestamp: Date.now(),
      ...payload,
      url: redactSensitiveQueryParams(payload.url),
      data: sanitizeCapturedBody(payload.data, ""),
    });
  };

  const postSSE = (payload: SSEPayload) => {
    if (!policy.shouldCaptureUrl(payload.url)) return;
    enqueueEvent({
      kind: "sse",
      timestamp: Date.now(),
      ...payload,
      url: redactSensitiveQueryParams(payload.url),
      data: sanitizeCapturedBody(payload.data, ""),
    });
  };

  // Performance payloads carry their own (timeOrigin-derived) timestamp, so the
  // long task / vital lands on the timeline when it happened, not when it flushed.
  const postPerformance = (payload: PerformancePayload) => {
    if (!currentConfig.performance) return;
    if (payload.metric === "resource") {
      if (!policy.shouldCaptureUrl(payload.name)) return;
      enqueueEvent({
        kind: "performance",
        ...payload,
        name: redactSensitiveQueryParams(payload.name),
      });
      return;
    }
    enqueueEvent({ kind: "performance", ...payload });
  };

  try {
    installNetworkCapture(
      { diagnostics, reporter, policy, postNetwork },
      { postWebSocket, postSSE }
    );
  } catch (error) {
    reporter.reportNonFatalError("Failed to install network capture in debugger runtime", error);
  }

  let performanceInstalled = false;
  let consoleInstalled = false;
  let interactionsInstalled = false;
  const updateConfig = (next: PageRuntimeConfig) => {
    currentConfig = next;
    Object.assign(policy, compileNetworkCapturePolicy(next.network));
    configureCaptureRedaction(next.network?.redaction, next.network?.redactionKey);
    if (next.console === false || next.interactions === false) {
      // Do not let queued events survive a disable/re-enable before the next flush.
      discardEvents((event) => {
        if (typeof event !== "object" || event === null || !("kind" in event)) return false;
        return (
          (next.console === false && event.kind === "console") ||
          (next.interactions === false && event.kind === "action")
        );
      });
    }
    if (next.interactions !== false && !interactionsInstalled) {
      installActionAndNavigationCapture({
        postAction,
        fullSelectorPath: next.fullSelectorPath ?? true,
        isEnabled: () => currentConfig.interactions !== false,
      });
      interactionsInstalled = true;
    }
    if (next.console !== false && !consoleInstalled) {
      installConsoleCapture({ reporter, postConsole });
      installUncaughtExceptionCapture({
        reporter,
        postConsole,
        isEnabled: () => currentConfig.console !== false,
      });
      consoleInstalled = true;
    }
    if (next.performance && !performanceInstalled) {
      try {
        installPerformanceCapture({ reporter, postPerformance });
        performanceInstalled = true;
      } catch (error) {
        reporter.reportNonFatalError(
          "Failed to install performance capture in debugger runtime",
          error
        );
      }
    }
  };
  scope[INSTALL_FLAG] = updateConfig;
  updateConfig(config);

  const flushOnPageHide = () => {
    flushEventQueue();
  };

  window.addEventListener("pagehide", flushOnPageHide, {
    capture: true,
  });

  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        flushEventQueue();
      }
    },
    {
      capture: true,
      passive: true,
    }
  );
}
