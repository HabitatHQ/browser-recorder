import { Logo } from "@/components/logo";
import { RecoveryControls } from "@/components/recovery-controls";
import { RedactionOptionsControl } from "@/components/redaction-options";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  type ReportData,
  buildEnvironmentBlock,
  buildFullDiagnostics,
  buildIssueUrl,
  summarizeSettings,
} from "@/lib/bug-report";
import type { DebugLog } from "@/lib/debug-log";
import type { Diagnostics } from "@/lib/diagnostics";
import type { ExtensionError } from "@/lib/error-log";
import { sendToBackground } from "@/lib/messaging";
import {
  type CaptureConfig,
  DEFAULT_CAPTURE_CONFIG,
  DEFAULT_NETWORK_FILTER,
  DEFAULT_RING_CONFIG,
  DEFAULT_VIDEO_CONFIG,
  type NetworkFilterConfig,
  type RingConfig,
  type RingScopeMode,
  type VideoConfig,
  type VideoFormat,
} from "@/lib/types";
import { Bug, Copy, HardDrive } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// Maps each explicit format to its probe MIME type
const FORMAT_MIME: Record<Exclude<VideoFormat, "auto">, string> = {
  vp9: "video/webm;codecs=vp9",
  vp8: "video/webm;codecs=vp8",
  av1: "video/webm;codecs=av1",
  h264: "video/mp4;codecs=avc1",
};

const FORMAT_LABELS: Record<VideoFormat, string> = {
  auto: "Auto (VP9)",
  vp9: "VP9 — WebM",
  vp8: "VP8 — WebM (faster encode)",
  av1: "AV1 — WebM (smaller, slow encode)",
  h264: "H.264 — MP4",
};

function InfoTooltip({ text }: { text: string }) {
  return (
    <span className="group relative inline-flex items-center">
      <span className="flex h-3.5 w-3.5 cursor-default select-none items-center justify-center rounded-full border border-muted-foreground/40 text-[9px] font-semibold text-muted-foreground">
        ?
      </span>
      <span className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-64 -translate-x-1/2 rounded-md bg-neutral-800 px-3 py-2 text-xs leading-relaxed text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100">
        {text}
        <span className="absolute left-1/2 top-full -translate-x-1/2 border-4 border-transparent border-t-neutral-800" />
      </span>
    </span>
  );
}

export default function App() {
  const [captureConfig, setCaptureConfig] = useState<CaptureConfig>(DEFAULT_CAPTURE_CONFIG);
  const [networkFilter, setNetworkFilter] = useState<NetworkFilterConfig>(DEFAULT_NETWORK_FILTER);
  const [videoConfig, setVideoConfig] = useState<VideoConfig>(DEFAULT_VIDEO_CONFIG);
  const [ringConfig, setRingConfig] = useState<RingConfig>(DEFAULT_RING_CONFIG);
  const [exclusionText, setExclusionText] = useState("");
  const [customHeadersText, setCustomHeadersText] = useState("");
  const [ringAllowText, setRingAllowText] = useState("");
  const [ringBlockText, setRingBlockText] = useState("");
  const [isDirty, setIsDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorLog, setErrorLog] = useState<ExtensionError[]>([]);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [debugLog, setDebugLog] = useState<DebugLog | null>(null);
  const [debugError, setDebugError] = useState<string | null>(null);
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(true);
  const [copied, setCopied] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  // Persistent-storage status. `persist()` is one-way — there is no API to
  // revoke persistence — so this is a request button plus a status readout, not
  // a reversible toggle. "unknown" until the initial persisted() check resolves.
  const [persistStatus, setPersistStatus] = useState<"unknown" | "persisted" | "transient">(
    "unknown"
  );
  const [persistBusy, setPersistBusy] = useState(false);
  const [persistError, setPersistError] = useState<string | null>(null);
  const recoveryReloading = useRef(false);

  const fetchDiagnostics = useCallback(async () => {
    const [freshDiagnostics, freshErrors, freshDebugLog] = await Promise.all([
      sendToBackground<Diagnostics>({ type: "get-diagnostics" }),
      sendToBackground<ExtensionError[]>({ type: "get-error-log" }),
      sendToBackground<DebugLog>({ type: "get-debug-log" }),
    ]);
    setDiagnostics(freshDiagnostics);
    setErrorLog(freshErrors);
    setDebugLog(freshDebugLog);
    return { diagnostics: freshDiagnostics, errorLog: freshErrors, debugLog: freshDebugLog };
  }, []);

  const refreshDiagnostics = useCallback(async () => {
    setDiagnosticsBusy(true);
    setDebugError(null);
    try {
      await fetchDiagnostics();
    } catch (e) {
      setDebugError(`Couldn't refresh diagnostics: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDiagnosticsBusy(false);
    }
  }, [fetchDiagnostics]);

  useEffect(() => {
    void refreshDiagnostics();
  }, [refreshDiagnostics]);

  // Formats supported by MediaRecorder in this browser context
  const supportedFormats = useMemo<VideoFormat[]>(() => {
    if (typeof MediaRecorder === "undefined") return ["auto"];
    return (["auto", "vp9", "vp8", "av1", "h264"] as VideoFormat[]).filter((f) => {
      if (f === "auto") return true;
      return MediaRecorder.isTypeSupported(FORMAT_MIME[f]);
    });
  }, []);

  useEffect(() => {
    sendToBackground<{
      captureConfig: CaptureConfig;
      networkFilter: NetworkFilterConfig;
      videoConfig: VideoConfig;
    }>({ type: "get-settings" })
      .then(({ captureConfig: cc, networkFilter: nf, videoConfig: vc }) => {
        setCaptureConfig(cc);
        setNetworkFilter(nf);
        setVideoConfig(vc);
        setExclusionText(nf.exclusionPatterns.join("\n"));
        setCustomHeadersText(nf.customRedactedHeaders.join("\n"));
      })
      .catch(() => {});
    sendToBackground<RingConfig>({ type: "get-ring-config" })
      .then((rc) => {
        setRingConfig(rc);
        setRingAllowText(rc.scope.allow.join("\n"));
        setRingBlockText(rc.scope.block.join("\n"));
      })
      .catch(() => {});
  }, []);

  // Reflect the current persistence grant on load. Chrome may auto-grant it to
  // installed extensions, so the button often shows "already granted".
  useEffect(() => {
    navigator.storage
      ?.persisted?.()
      .then((granted) => setPersistStatus(granted ? "persisted" : "transient"))
      .catch(() => {});
  }, []);

  const requestPersistentStorage = async () => {
    setPersistError(null);
    if (!navigator.storage?.persist) {
      setPersistError("Persistent storage is not available in this browser.");
      return;
    }
    setPersistBusy(true);
    try {
      const granted = await navigator.storage.persist();
      setPersistStatus(granted ? "persisted" : "transient");
    } catch (e) {
      setPersistError(e instanceof Error ? e.message : String(e));
    } finally {
      setPersistBusy(false);
    }
  };

  const buildReportData = (): ReportData => ({
    env: {
      version: chrome.runtime.getManifest().version,
      browser: import.meta.env.BROWSER,
      userAgent: navigator.userAgent,
      platform: navigator.platform,
    },
    settings: summarizeSettings(captureConfig, networkFilter),
    diagnostics,
    errorLog,
    debugLog: debugLog ?? undefined,
  });

  const openBugReport = () => {
    setReportError(null);
    const homepage = chrome.runtime.getManifest().homepage_url;
    if (!homepage) {
      setReportError("Repository URL is unavailable — file an issue manually.");
      return;
    }
    const url = buildIssueUrl(homepage, buildEnvironmentBlock(buildReportData()));
    chrome.tabs.create({ url });
  };

  const copyDiagnostics = async () => {
    setReportError(null);
    setCopied(false);
    setDiagnosticsBusy(true);
    try {
      const snapshot = await fetchDiagnostics();
      await navigator.clipboard.writeText(
        buildFullDiagnostics({ ...buildReportData(), ...snapshot })
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      setReportError(e instanceof Error ? e.message : String(e));
    } finally {
      setDiagnosticsBusy(false);
    }
  };

  const clearErrors = async () => {
    try {
      await sendToBackground({ type: "clear-error-log" });
      setErrorLog([]);
    } catch (e) {
      setReportError(e instanceof Error ? e.message : String(e));
    }
  };

  const toggleDebugMode = async (enabled: boolean) => {
    setDebugError(null);
    setDiagnosticsBusy(true);
    try {
      setDebugLog(await sendToBackground<DebugLog>({ type: "set-debug-mode", enabled }));
    } catch (e) {
      setDebugError(`Couldn't update debug mode: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDiagnosticsBusy(false);
    }
  };

  const clearDebugEntries = async () => {
    setDebugError(null);
    setDiagnosticsBusy(true);
    try {
      setDebugLog(await sendToBackground<DebugLog>({ type: "clear-debug-log" }));
    } catch (e) {
      setDebugError(`Couldn't clear debug log: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDiagnosticsBusy(false);
    }
  };

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      if (!recoveryReloading.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  const toggleCapture = (key: keyof CaptureConfig) => {
    setCaptureConfig((c) => ({ ...c, [key]: !c[key] }));
    setIsDirty(true);
  };

  const toggleNetwork = (key: "captureRequestBodies" | "captureXhrFetchResponseBodies") => {
    setNetworkFilter((n) => ({ ...n, [key]: !n[key] }));
    setIsDirty(true);
  };

  const save = async () => {
    try {
      setError(null);
      const patterns = exclusionText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const customHeaders = customHeadersText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const finalFilter: NetworkFilterConfig = {
        ...networkFilter,
        exclusionPatterns: patterns,
        customRedactedHeaders: customHeaders,
      };
      await sendToBackground({
        type: "save-settings",
        captureConfig,
        networkFilter: finalFilter,
        videoConfig,
      });
      const parseLines = (text: string) =>
        text
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean);
      const finalRing: RingConfig = {
        ...ringConfig,
        scope: {
          ...ringConfig.scope,
          allow: parseLines(ringAllowText),
          block: parseLines(ringBlockText),
        },
      };
      await sendToBackground({ type: "save-ring-config", ringConfig: finalRing });
      setSaved(true);
      setIsDirty(false);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      // The raw Chrome string ("Could not establish connection. Receiving end
      // does not exist.") is meaningless to users; map it to actionable text.
      const friendly = /could not establish connection|receiving end does not exist/i.test(raw)
        ? "Couldn't reach the extension in the background. Please try saving again."
        : raw;
      setError(friendly);
    }
  };

  return (
    <div className="bg-background text-foreground min-h-screen pb-20">
      <div className="mx-auto max-w-2xl px-6 py-8">
        <h1 className="flex items-center gap-2.5 text-xl font-semibold mb-6">
          <Logo className="h-7 w-7" />
          Browser Recorder — Settings
        </h1>

        <section className="mb-6">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Capture defaults
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-console" className="font-medium">
                    Console logs
                  </Label>
                  <InfoTooltip text="Intercepts console.log, .warn, .error, .info, and .debug. Each entry is recorded with the log level, message text, and a timestamp relative to session start." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Capture console.log / warn / error / info
                </p>
              </div>
              <Switch
                id="opt-console"
                checked={captureConfig.console}
                onChange={() => toggleCapture("console")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-network" className="font-medium">
                    Network requests
                  </Label>
                  <InfoTooltip text="Captures XHR and fetch calls including URL, method, HTTP status, and permitted headers and bodies. Bodies are truncated to 4 kB after automatic redaction. Configure exclusions and body capture in the Network filter section below." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  XHR and fetch calls (configurable below)
                </p>
              </div>
              <Switch
                id="opt-network"
                checked={captureConfig.network}
                onChange={() => toggleCapture("network")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-interactions" className="font-medium">
                    User interactions
                  </Label>
                  <InfoTooltip text="Records clicks, text input, form changes, and navigations. Input values are stored as character counts only — raw text is never captured. Password fields are skipped entirely." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Clicks, inputs, navigations</p>
              </div>
              <Switch
                id="opt-interactions"
                checked={captureConfig.interactions}
                onChange={() => toggleCapture("interactions")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-dom" className="font-medium">
                    DOM snapshots
                  </Label>
                  <InfoTooltip text="Saves a full copy of the page HTML at session start and on demand. Relative URLs are resolved and same-origin stylesheets are inlined. Large SPAs can produce 5–10 MB per snapshot." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  HTML snapshot at session start + on demand
                </p>
              </div>
              <Switch
                id="opt-dom"
                checked={captureConfig.domSnapshots}
                onChange={() => toggleCapture("domSnapshots")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-selector-path" className="font-medium">
                    Full selector path
                  </Label>
                  <InfoTooltip text="When on, interaction targets are described as CSS paths like form > label > input. When off, only the clicked element itself is logged. The full path is more debuggable but more verbose." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Walk up the DOM to build a path like <code>form &gt; div &gt; button</code>.
                  Disable for just the element itself.
                </p>
              </div>
              <Switch
                id="opt-selector-path"
                checked={captureConfig.fullSelectorPath}
                onChange={() => toggleCapture("fullSelectorPath")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-auto-screenshot" className="font-medium">
                    Auto-screenshot on interaction
                  </Label>
                  <InfoTooltip text="Takes a screenshot 1.5 s after each click, input change, or navigation, debounced so rapid actions produce one screenshot. Can generate many screenshots on busy workflows — check the count in the recorder before exporting." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Take a screenshot 1.5 s after each click, change, or navigation. Debounced.
                </p>
              </div>
              <Switch
                id="opt-auto-screenshot"
                checked={captureConfig.autoScreenshotOnInteraction}
                onChange={() => toggleCapture("autoScreenshotOnInteraction")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-auto-dom" className="font-medium">
                    Auto-DOM snapshot on interaction
                  </Label>
                  <InfoTooltip text="Captures a DOM snapshot 1.5 s after each click, input change, or navigation. Each snapshot can be 5–10 MB on complex pages. Disable if your exports are unexpectedly large." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Capture a DOM snapshot 1.5 s after each click, change, or navigation. Debounced.
                </p>
              </div>
              <Switch
                id="opt-auto-dom"
                checked={captureConfig.autoDomSnapshotOnInteraction}
                onChange={() => toggleCapture("autoDomSnapshotOnInteraction")}
              />
            </div>
          </div>
        </section>

        <section className="mb-6">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Network filter
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-4">
            <div>
              <div className="flex items-center gap-1.5 mb-1">
                <Label htmlFor="exclusion-patterns" className="font-medium">
                  URL exclusion patterns
                </Label>
                <InfoTooltip text="Glob patterns matched against the full request URL. Matching requests are silently dropped from the capture. Useful for filtering out analytics pings, health checks, or other noise. Supports * as a wildcard." />
              </div>
              <Textarea
                id="exclusion-patterns"
                placeholder={"/analytics/*\n*/health\napi.example.com/track"}
                value={exclusionText}
                onChange={(e) => {
                  setExclusionText(e.target.value);
                  setIsDirty(true);
                }}
                rows={3}
                className="font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground mt-1">
                One glob pattern per line. Matching requests are excluded.
              </p>
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-req-bodies" className="font-medium">
                    Request bodies
                  </Label>
                  <InfoTooltip text="Captures the payload for POST, PUT, and PATCH requests. Truncated to 4 kB after automatic redaction. May contain sensitive data — disable if the app sends credentials or PII in request bodies." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Truncated at 4 kB</p>
              </div>
              <Switch
                id="opt-req-bodies"
                checked={networkFilter.captureRequestBodies}
                onChange={() => toggleNetwork("captureRequestBodies")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-res-xhr" className="font-medium">
                    XHR + fetch response bodies
                  </Label>
                  <InfoTooltip text="Captures the response payload for XHR and fetch calls. Truncated to 4 kB after automatic redaction. Disable it when response data may contain sensitive information." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Truncated at 4 kB</p>
              </div>
              <Switch
                id="opt-res-xhr"
                checked={networkFilter.captureXhrFetchResponseBodies}
                onChange={() => toggleNetwork("captureXhrFetchResponseBodies")}
              />
            </div>

            <RedactionOptionsControl
              idPrefix="capture-redaction"
              value={networkFilter.redaction}
              onChange={(redaction) => {
                setNetworkFilter((current) => ({ ...current, redaction }));
                setIsDirty(true);
              }}
            />
            <p className="text-xs text-muted-foreground">
              Applies to future captures, including resource-timing URLs. Credential-like and
              protected headers remain omitted in every format. Full replacement discloses the least
              information; a suffix deliberately reveals part of the value.
            </p>
          </div>
        </section>

        <section className="mb-6">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Header protection
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-4">
            <div>
              <div className="flex items-center gap-1.5 mb-1">
                <Label htmlFor="custom-headers" className="font-medium">
                  Custom headers to redact
                </Label>
                <InfoTooltip text="Additional headers to omit from captured network data. Authorization, Cookie, and other credential-like headers are always omitted. Header names are case-insensitive." />
              </div>
              <Textarea
                id="custom-headers"
                placeholder={"X-Api-Key\nX-Auth-Token"}
                value={customHeadersText}
                onChange={(e) => {
                  setCustomHeadersText(e.target.value);
                  setIsDirty(true);
                }}
                rows={3}
                className="font-mono text-xs"
              />
              <p className="text-xs text-muted-foreground mt-1">One header name per line.</p>
            </div>
          </div>
        </section>
        <section className="mb-6">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Export
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-zip-nesting" className="font-medium">
                    Nest files in folder
                  </Label>
                  <InfoTooltip text="Places all files inside a named folder within the zip (e.g. browser-recording-example-com-20240101-1200/report.md). Prevents files from scattering into the current directory on extraction. On by default." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Wrap zip contents in a folder to avoid clobbering on extraction
                </p>
              </div>
              <Switch
                id="opt-zip-nesting"
                checked={captureConfig.zipFolderNesting}
                onChange={() => toggleCapture("zipFolderNesting")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-title-filename" className="font-medium">
                    Use title as filename
                  </Label>
                  <InfoTooltip text="Names the exported zip after the report title slug (e.g. login-flow-broken.zip) instead of the default browser-recording-<host>-<timestamp>.zip. Off by default." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Off: browser-recording-&lt;host&gt;-&lt;timestamp&gt;.zip
                </p>
              </div>
              <Switch
                id="opt-title-filename"
                checked={captureConfig.zipTitleFilename}
                onChange={() => toggleCapture("zipTitleFilename")}
              />
            </div>
          </div>
        </section>

        <section className="mb-6">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Video recording
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                <div className="flex items-center gap-1.5">
                  <Label className="font-medium">Resolution</Label>
                  <InfoTooltip text="Caps the capture resolution sent to the encoder. 720p significantly reduces CPU usage and file size with little perceptible quality loss for screen recordings. 'Native' passes through whatever resolution the tab is rendered at." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Max capture resolution</p>
              </div>
              <select
                className="flex h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={videoConfig.resolution}
                onChange={(e) => {
                  setVideoConfig((v) => ({
                    ...v,
                    resolution: e.target.value as VideoConfig["resolution"],
                  }));
                  setIsDirty(true);
                }}
              >
                <option value="720p">720p — 1280×720</option>
                <option value="1080p">1080p — 1920×1080</option>
                <option value="native">Native (no cap)</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                <div className="flex items-center gap-1.5">
                  <Label className="font-medium">Frame rate</Label>
                  <InfoTooltip text="Maximum frames per second captured. 30 fps is more than sufficient for most UI recordings. 15 fps cuts CPU and bitrate roughly in half again." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Max frames per second</p>
              </div>
              <select
                className="flex h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={videoConfig.frameRate}
                onChange={(e) => {
                  setVideoConfig((v) => ({ ...v, frameRate: Number(e.target.value) }));
                  setIsDirty(true);
                }}
              >
                <option value={15}>15 fps</option>
                <option value={24}>24 fps</option>
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                <div className="flex items-center gap-1.5">
                  <Label className="font-medium">Bitrate</Label>
                  <InfoTooltip text="Target encoding bitrate. 1.5 Mbps is the default and produces clear recordings at 720p/30fps. Higher values improve quality for fast-moving content; lower values reduce file size." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">Target encoding bitrate</p>
              </div>
              <select
                className="flex h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={videoConfig.bitrate}
                onChange={(e) => {
                  setVideoConfig((v) => ({ ...v, bitrate: Number(e.target.value) }));
                  setIsDirty(true);
                }}
              >
                <option value={500}>500 kbps</option>
                <option value={750}>750 kbps</option>
                <option value={1000}>1 Mbps</option>
                <option value={1500}>1.5 Mbps</option>
                <option value={2000}>2 Mbps</option>
                <option value={3000}>3 Mbps</option>
                <option value={4000}>4 Mbps</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                <div className="flex items-center gap-1.5">
                  <Label className="font-medium">Format</Label>
                  <InfoTooltip text="Codec and container. Auto picks VP9/WebM which works everywhere. VP8 encodes faster with slightly larger files. AV1 is more efficient but CPU-intensive. H.264/MP4 is supported on Chrome 130+ and plays natively in most video players." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Only formats supported by this browser are shown
                </p>
              </div>
              <select
                className="flex h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={videoConfig.format}
                onChange={(e) => {
                  setVideoConfig((v) => ({
                    ...v,
                    format: e.target.value as VideoConfig["format"],
                  }));
                  setIsDirty(true);
                }}
              >
                {supportedFormats.map((f) => (
                  <option key={f} value={f}>
                    {FORMAT_LABELS[f]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Ring recording
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-ring-enabled" className="font-medium">
                    Enable ring recording
                  </Label>
                  <InfoTooltip text="Always-on background buffer that silently captures the last N minutes of activity on the active tab. Use 'Export ring' in the popup to snapshot and review the buffer." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Toggle from the popup; this sets the default
                </p>
              </div>
              <Switch
                id="opt-ring-enabled"
                checked={ringConfig.enabled}
                onChange={() => {
                  setRingConfig((r) => ({ ...r, enabled: !r.enabled }));
                  setIsDirty(true);
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                <Label htmlFor="opt-ring-data" className="font-medium">
                  Data buffer (minutes)
                </Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Console, network, interactions retention
                </p>
              </div>
              <Input
                id="opt-ring-data"
                type="number"
                min={1}
                max={60}
                className="w-20 text-sm"
                value={Math.round(ringConfig.dataDurationSec / 60)}
                onChange={(e) => {
                  const mins = Math.max(1, Number(e.target.value));
                  setRingConfig((r) => ({ ...r, dataDurationSec: mins * 60 }));
                  setIsDirty(true);
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-ring-video" className="font-medium">
                    Video buffer (minutes)
                  </Label>
                  <InfoTooltip text="Chrome only. Keeps only the last N minutes of ring video in memory. Set to 0 to disable ring video entirely." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  In-memory only; written to disk on export · Chrome only
                </p>
              </div>
              <Input
                id="opt-ring-video"
                type="number"
                min={0}
                max={30}
                className="w-20 text-sm"
                value={Math.round(ringConfig.videoDurationSec / 60)}
                onChange={(e) => {
                  const mins = Math.max(0, Number(e.target.value));
                  setRingConfig((r) => ({ ...r, videoDurationSec: mins * 60 }));
                  setIsDirty(true);
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex-1">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-ring-scope-mode" className="font-medium">
                    Which sites to record
                  </Label>
                  <InfoTooltip text="Allowlist records only the domains you list (safest — nothing is recorded unless opted in). Blocklist records everything except the domains you list. All records every site. A blocked domain is never recorded in any mode. Browser pages are never recorded." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  A blocked domain is never recorded, in any mode
                </p>
              </div>
              <select
                id="opt-ring-scope-mode"
                className="flex h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={ringConfig.scope.mode}
                onChange={(e) => {
                  const mode = e.target.value as RingScopeMode;
                  setRingConfig((r) => ({ ...r, scope: { ...r.scope, mode } }));
                  setIsDirty(true);
                }}
              >
                <option value="allowlist">Allowlist (only these)</option>
                <option value="blocklist">Blocklist (all but these)</option>
                <option value="all">All sites</option>
              </select>
            </div>

            {ringConfig.scope.mode === "allowlist" && (
              <div>
                <Label htmlFor="opt-ring-allow" className="font-medium">
                  Allowed domains
                </Label>
                <Textarea
                  id="opt-ring-allow"
                  placeholder={"app.example.com\n*.staging.example.com"}
                  value={ringAllowText}
                  onChange={(e) => {
                    setRingAllowText(e.target.value);
                    setIsDirty(true);
                  }}
                  rows={3}
                  className="font-mono text-xs mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  One hostname pattern per line. <code>*</code> is a wildcard.
                </p>
              </div>
            )}

            <div>
              <Label htmlFor="opt-ring-block" className="font-medium">
                Blocked domains
              </Label>
              <Textarea
                id="opt-ring-block"
                placeholder={"mail.example.com\n*.bank.com"}
                value={ringBlockText}
                onChange={(e) => {
                  setRingBlockText(e.target.value);
                  setIsDirty(true);
                }}
                rows={3}
                className="font-mono text-xs mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                Never recorded, even if pinned. One pattern per line.
              </p>
            </div>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Experimental
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-performance" className="font-medium">
                    Performance metrics (beta)
                  </Label>
                  <InfoTooltip text="Captures Core Web Vitals (LCP, CLS, INP, FCP, TTFB), long tasks, navigation & resource timing, JS heap usage and frame rate via PerformanceObserver — no extra permissions. Adds a performance scorecard to report.html, a new timeline channel, and performance.json to the export. Beta: still validating metric fidelity." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Record Web Vitals & jank for performance reports · beta
                </p>
              </div>
              <Switch
                id="opt-performance"
                checked={captureConfig.performance}
                onChange={() => toggleCapture("performance")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-side-panel" className="font-medium">
                    Side panel UI (experimental)
                  </Label>
                  <InfoTooltip text="Adds an 'Open in side panel' button to the popup. The side panel docks the recorder into the browser chrome so it stays open while you interact with the page — take screenshots, snapshot the DOM, and stop the session without the popup closing each time. Chrome 114+ (side panel) and Firefox (sidebar); falls back to the popup elsewhere." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Dock the recorder into the browser side panel · prototype
                </p>
              </div>
              <Switch
                id="opt-side-panel"
                checked={captureConfig.sidePanel}
                onChange={() => toggleCapture("sidePanel")}
              />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="opt-replay-strip-autofocus" className="font-medium">
                    Quiet replay autofocus (experimental)
                  </Label>
                  <InfoTooltip text="Strips the autofocus attribute from session-replay events before playback. rrweb replays into a sandboxed iframe without script permission, so Chrome logs a 'Blocked autofocusing… frame is sandboxed' warning whenever a recorded page had an autofocused field. This silences that console noise; it doesn't change what the replay shows. Only relevant when Session replay is on." />
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Suppress the sandboxed-iframe autofocus warning during replay · prototype
                </p>
              </div>
              <Switch
                id="opt-replay-strip-autofocus"
                checked={captureConfig.replayStripAutofocus}
                onChange={() => toggleCapture("replayStripAutofocus")}
              />
            </div>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Storage
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">
              Recordings are held in the browser's Origin Private File System, which the browser may
              evict under storage pressure. Requesting persistent storage asks the browser not to
              evict this extension's data. This is a one-way request — there is no way to
              un-persist, and the browser may grant or deny it at its discretion.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={requestPersistentStorage} disabled={persistBusy}>
                <HardDrive className="h-4 w-4" />
                {persistBusy ? "Requesting…" : "Request persistent storage"}
              </Button>
              {persistStatus === "persisted" && (
                <span className="text-sm text-green-600 dark:text-green-400">
                  Granted — data is persistent
                </span>
              )}
              {persistStatus === "transient" && (
                <span className="text-sm text-muted-foreground">
                  Not persistent — storage is best-effort
                </span>
              )}
            </div>
            {persistError && <p className="text-xs text-destructive">{persistError}</p>}
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Debug mode
          </h2>
          <Separator className="mb-4" />
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="opt-debug-mode" className="font-medium">
                  Enable debug mode
                </Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Saved immediately, separately from capture settings. Off by default.
                </p>
              </div>
              <Switch
                id="opt-debug-mode"
                checked={debugLog?.enabled ?? false}
                disabled={diagnosticsBusy || debugLog === null}
                onChange={(e) => void toggleDebugMode(e.target.checked)}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Keeps the latest 200 static extension lifecycle markers and times locally across
              background restarts, not page content, URLs, or request payloads. Disabling stops new
              entries but keeps history until cleared. Internal errors and capture-health
              diagnostics are separate and remain available with debug mode off.
            </p>
            <p className="text-xs text-muted-foreground">
              If Start session does nothing, enable debug mode, switch to a normal website, try
              again, then refresh here. Start session is disabled on unsupported URLs, including
              Chrome Web Store and browser pages such as chrome://extensions.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={refreshDiagnostics} disabled={diagnosticsBusy}>
                {diagnosticsBusy ? "Loading…" : "Refresh diagnostics and log"}
              </Button>
              <Button
                variant="ghost"
                onClick={clearDebugEntries}
                disabled={diagnosticsBusy || !debugLog?.entries.length}
              >
                Clear debug log
              </Button>
            </div>
            {debugError && (
              <p role="alert" className="text-xs text-destructive">
                {debugError}
              </p>
            )}
            {debugLog && (
              <div>
                <p className="text-xs text-muted-foreground mb-2">
                  Debug mode {debugLog.enabled ? "on" : "off"} · {debugLog.entries.length} marker(s)
                </p>
                {debugLog.entries.length ? (
                  <ol
                    aria-label="Debug lifecycle log"
                    className="max-h-64 overflow-auto rounded-md border border-border p-3 text-xs font-mono space-y-1"
                  >
                    {debugLog.entries.map((entry, index) => (
                      <li key={`${entry.at}-${index}`} className="break-words">
                        <time dateTime={new Date(entry.at).toISOString()}>
                          {new Date(entry.at).toLocaleString()}
                        </time>{" "}
                        {entry.event}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-xs text-muted-foreground">No debug markers recorded.</p>
                )}
              </div>
            )}
            <details className="text-xs">
              <summary className="cursor-pointer">
                Capture-health diagnostics and internal errors
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border p-3">
                {JSON.stringify({ diagnostics, errors: errorLog }, null, 2)}
              </pre>
            </details>
            <p className="text-xs text-muted-foreground">
              Copy full diagnostics fetches fresh diagnostics, internal errors, and the debug log.
              Debug markers contain no page data, but diagnostic/error text may contain browser
              details such as URLs. Review the copied report before manually sharing it. Debug
              entries are not included in the prefilled GitHub issue URL.
            </p>
          </div>
        </section>

        <RecoveryControls
          onReloadingChange={(reloading) => {
            recoveryReloading.current = reloading;
          }}
        />

        <section className="mb-8">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
            Report a bug
          </h2>
          <Separator className="mb-4" />

          <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">
              Opens a prefilled GitHub issue with your extension version, browser, OS, a
              capture-settings summary, and recent internal errors. Raw exclusion patterns and
              custom header names are reduced to counts. Diagnostic/error text can contain browser
              details such as URLs; review it before sharing.
            </p>
            <p className="text-xs text-muted-foreground">
              {errorLog.length > 0
                ? `${errorLog.length} internal error(s) recorded recently.`
                : "No internal errors recorded recently."}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={openBugReport}>
                <Bug className="h-4 w-4" />
                Report a bug
              </Button>
              <Button variant="outline" onClick={copyDiagnostics} disabled={diagnosticsBusy}>
                <Copy className="h-4 w-4" />
                {copied ? "Copied ✓" : "Copy full diagnostics"}
              </Button>
              {errorLog.length > 0 && (
                <Button
                  variant="ghost"
                  className="text-destructive hover:text-destructive"
                  onClick={clearErrors}
                >
                  Clear error log
                </Button>
              )}
            </div>
            {reportError && <p className="text-xs text-destructive">{reportError}</p>}
          </div>
        </section>
      </div>

      {/* Sticky save footer */}
      <div className="fixed bottom-0 left-0 right-0 z-10 border-t border-border bg-background">
        <div className="mx-auto max-w-2xl px-6 py-3 flex items-center justify-end gap-3">
          {isDirty && !saved && (
            <span className="text-sm text-muted-foreground">Unsaved changes</span>
          )}
          {saved && <span className="text-sm text-green-600 dark:text-green-400">Saved</span>}
          {error && <span className="text-sm text-destructive">{error}</span>}
          <Button onClick={save}>Save settings</Button>
        </div>
      </div>
    </div>
  );
}
