import {
  DEFAULT_REDACTION_OPTIONS,
  type RedactionOptions,
  type ReplayRequestInput,
} from "@browser-recorder/core";
import { DEFAULT_RING_SCOPE, type RingScopeConfig, type RingScopeReason } from "./ring/scope";

export type { RingScopeConfig, RingScopeMode, RingScopeReason } from "./ring/scope";
export { DEFAULT_RING_SCOPE } from "./ring/scope";

export interface CaptureConfig {
  console: boolean;
  network: boolean;
  interactions: boolean;
  domSnapshots: boolean;
  video: boolean;
  fullSelectorPath: boolean;
  autoScreenshotOnInteraction: boolean;
  autoDomSnapshotOnInteraction: boolean;
  zipFolderNesting: boolean;
  zipTitleFilename: boolean;
  // Experimental: rrweb DOM session replay. Cross-origin styles/canvas may
  // render imperfectly. Adds replay.html + replay.json to the export.
  replay: boolean;
  // Beta: capture performance metrics (Web Vitals, long tasks, resource/navigation
  // timing, memory, fps) via PerformanceObserver. See
  // src/capture-core/debugger/engine/page/performance.ts.
  performance: boolean;
  // Experimental: surface the recorder UI in the browser side panel (Chrome
  // sidePanel / Firefox sidebar) instead of only the popup. This is a UI-surface
  // flag, not a capture concern — it rides in CaptureConfig purely to reuse the
  // existing settings plumbing. Gates the "Open in side panel" affordance in the
  // popup. See src/lib/surface.tsx and src/entrypoints/sidepanel/.
  sidePanel: boolean;
  // Experimental: strip `autofocus` from replay events before handing them to
  // rrweb's Replayer, silencing Chrome's "Blocked autofocusing… frame is
  // sandboxed" console warning on replay load. Replay-viewing concern only (rides
  // in CaptureConfig to reuse settings plumbing). See src/lib/replay-preprocess.ts.
  replayStripAutofocus: boolean;
}

export interface NetworkFilterConfig {
  exclusionPatterns: string[];
  captureRequestBodies: boolean;
  captureXhrFetchResponseBodies: boolean;
  customRedactedHeaders: string[];
  redaction: RedactionOptions;
}

export type VideoResolution = "720p" | "1080p" | "native";
export type VideoFormat = "auto" | "vp9" | "vp8" | "av1" | "h264";

export interface VideoConfig {
  resolution: VideoResolution;
  frameRate: number; // fps
  bitrate: number; // kbps
  format: VideoFormat;
}

export const DEFAULT_CAPTURE_CONFIG: CaptureConfig = {
  console: true,
  network: true,
  interactions: true,
  domSnapshots: true,
  video: false,
  fullSelectorPath: true,
  autoScreenshotOnInteraction: false,
  autoDomSnapshotOnInteraction: false,
  zipFolderNesting: true,
  zipTitleFilename: false,
  replay: false,
  performance: false,
  sidePanel: false,
  replayStripAutofocus: false,
};

export const DEFAULT_NETWORK_FILTER: NetworkFilterConfig = {
  exclusionPatterns: [],
  captureRequestBodies: true,
  captureXhrFetchResponseBodies: true,
  customRedactedHeaders: [],
  redaction: DEFAULT_REDACTION_OPTIONS,
};

export const DEFAULT_VIDEO_CONFIG: VideoConfig = {
  resolution: "720p",
  frameRate: 30,
  bitrate: 1500,
  format: "auto",
};

export interface AnnotationPoint {
  x: number;
  y: number;
}

export type AnnotationLayer =
  | { kind: "arrow" | "rect"; start: AnnotationPoint; end: AnnotationPoint; color: string }
  | { kind: "blur"; start: AnnotationPoint; end: AnnotationPoint };

export interface ScreenshotEntry {
  dataUrl: string;
  annotatedBlob: Blob | null;
  layers: AnnotationLayer[];
}

export interface Session {
  id: string;
  tabId: number;
  tabUrl: string | undefined;
  tabTitle: string | undefined;
  startedAt: number;
  /** Fixed at Stop so review/export time does not inflate the recorded duration. */
  stoppedAt?: number;
  status: "starting" | "recording" | "paused" | "stopping";
  captureConfig: CaptureConfig;
  debuggerSessionId: string | null;
  domSnapshotCount: number;
  domSnapshotKeys: string[];
  screenshotFilenames: string[];
  videoOpfsFilename: string | null;
  // OPFS filename for the rrweb replay events JSON (experimental). Null until
  // the session is stopped with replay capture enabled.
  replayOpfsFilename: string | null;
  // OPFS filename for the NDJSON log of all debugger events (console, network,
  // interactions, websocket, sse). Written incrementally during recording so
  // the events survive a browser crash. Null until the first event batch arrives.
  eventsOpfsFilename: string | null;
}

export interface SessionCounts {
  console: number;
  network: number;
  interactions: number;
  websocket: number;
  sse: number;
  domSnapshots: number;
  screenshots: number;
  errors: number;
}

export interface SubmitFormValues {
  title: string;
  description: string;
  notes: string;
}

export interface RingConfig {
  enabled: boolean;
  dataDurationSec: number;
  videoDurationSec: number;
  // Domain rules governing which sites the ring may record. See
  // src/lib/ring/scope.ts.
  scope: RingScopeConfig;
}

export const DEFAULT_RING_CONFIG: RingConfig = {
  enabled: false,
  dataDurationSec: 300,
  videoDurationSec: 300,
  scope: DEFAULT_RING_SCOPE,
};

export interface RingStatus {
  active: boolean;
  tabId: number | null;
  tabUrl: string | undefined;
  tabTitle: string | undefined;
  oldestEventMs: number | null;
  eventCounts: { console: number; network: number; interactions: number };
  hasVideo: boolean;
  // Why the focused tab is (not) being recorded — drives the popup's
  // plain-language explanation. Null when the ring is off.
  reason: RingScopeReason | null;
  // Number of switched-away tabs whose data is still retained in the window.
  retainedTabCount: number;
}

// One row of the popup's tab picker. `recordable`/`reason` come from
// evaluateRingScope; `isRecording` marks the single active tab.
export interface RingTabInfo {
  tabId: number;
  url: string | undefined;
  title: string | undefined;
  host: string | null;
  recordable: boolean;
  reason: RingScopeReason;
  pinned: boolean;
  isRecording: boolean;
  retained: boolean;
}

export interface RingSnapshot {
  id: string;
  tabUrl: string | undefined;
  tabTitle: string | undefined;
  startedAt: number;
  console: unknown[];
  network: unknown[];
  interactions: unknown[];
  performance: unknown[];
  videoOpfsFilename: string | null;
}

// Messages between popup/recorder and background
export type BgMessage =
  | { type: "get-session" }
  | { type: "get-diagnostics" }
  | { type: "start-session"; captureConfig: CaptureConfig }
  | { type: "stop-session" }
  | { type: "pause-session" }
  | { type: "resume-session" }
  | { type: "discard-session" }
  | { type: "take-screenshot" }
  | { type: "snapshot-dom" }
  | { type: "get-counts" }
  | { type: "get-settings" }
  | {
      type: "save-settings";
      captureConfig: CaptureConfig;
      networkFilter: NetworkFilterConfig;
      videoConfig: VideoConfig;
    }
  | { type: "get-ring-status" }
  | { type: "toggle-ring"; enabled: boolean }
  | { type: "export-ring" }
  | { type: "save-ring-config"; ringConfig: RingConfig }
  | { type: "get-ring-config" }
  | { type: "get-ring-tabs" }
  | { type: "pin-site"; host: string }
  | { type: "unpin-site"; host: string }
  | { type: "save-ring-scope"; scope: RingScopeConfig }
  | { type: "get-error-log" }
  | { type: "clear-error-log" }
  | { type: "get-debug-log" }
  | { type: "set-debug-mode"; enabled: boolean }
  | { type: "clear-debug-log" }
  | { type: "replay-request"; tabId: number; input: ReplayRequestInput };

export type BgResponse<T = undefined> = { ok: true; data: T } | { ok: false; error: string };
