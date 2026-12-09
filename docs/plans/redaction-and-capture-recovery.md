# Redaction, standalone capture recovery, and clipboard sharing

## Accepted scope

Fix the four browser-audit defects from commit 773795f9a3: annotation reopen loses screenshot redaction; removed requests leak through performance URLs; standalone review refresh loses artifacts; network.json omits WebSocket/SSE. Add Copy image for single standalone screenshots, not drag support. Add text formats for both future capture and export review: full replacement (default), replacement with a configurable visible suffix, and a keyed digest. The user chose visible suffix rather than character count and explicitly chose capture-and-review scope. Existing fully redacted recordings cannot recover suffixes or original digests.

All UI testing must remain headless/background. No commits, pushes, publishing, permission bypasses, or real Slack uploads are authorized.

## Contracts

- Core exports RedactionOptions `{mode: "replace" | "suffix" | "digest", suffixLength: number}`, DEFAULT_REDACTION_OPTIONS (replace, 4), and normalizeRedactionOptions(unknown). Suffix length is bounded 1–16, counts Unicode code points, and never discloses a complete short value. Existing redaction markers must not be treated as recoverable plaintext. Patterns target secret values without eating their key/scheme. Digest uses HMAC-SHA-256, a cryptographically random private key per capture/review context, and a collision-resistant identifier. Keys and original secrets are not added to exported artifacts.
- NetworkFilterConfig gains `redaction: RedactionOptions`. Capture applies selected formatting before events leave the page, preserves header omission, bounds bodies, and applies the same policy to resource-timing URLs. Capture configuration/key must survive navigation and update on subsequent captures without requiring page reload. Bridge/session-store own key propagation; the application Session/export metadata must not acquire the key. Recovery never reconstructs already discarded plaintext.
- ExportInput gains optional `networkEdits` and `redaction`. exportReportAsZip receives original events and centrally applies review decisions before deriving timeline, HTML, summaries, or channel JSON. App no longer pre-edits its network array. Canonical URL matching must connect legacy raw performance URLs to capture-sanitized network URLs without dropping unrelated resources. A dropped request leaves no corresponding performance resource record. network.json includes HTTP, WebSocket and SSE as a kind-tagged chronological array; Include network gates every network-related artifact.
- NetworkPrivacyReview gains `redaction` and `onRedactionChange` props. Recorder App owns the report's selected options, initially copied from saved network settings. Options configures future capture; review controls subsequent export only. UI explains suffix disclosure, within-capture digest correlation, and irreversibility of prior masking.
- ScreenshotEntry gains `layers: AnnotationLayer[]`; domain AnnotationPoint/AnnotationLayer types live in src/lib/types.ts. AnnotationCanvas receives persisted layers and returns both flattened PNG and layers. Original pixels remain an editing base, not the output selected for sharing. Reopen restores layer state, Undo/Clear remain intentional operations, Cancel does not overwrite a saved edit, and previews/copy/download/ZIP use the final edited image.
- New standalone-report helper exposes createStandaloneReport(kind, filename): Promise<string>, with kind screenshot|snapshot. Background retains existing OPFS registries, registers the report, and opens recorder.html?mode=...&reportId=.... Per-report metadata is isolated (no consuming a global filename queue). App reload restores source artifact and annotation state; loading does not delete the source or registry. Successful export or explicit deletion cleans that report only. Metadata/storage errors are visible and do not silently remove the artifact. Restart checkpoint continues preserving registries/metadata.
- Copy image appears only for a single standalone screenshot. A direct user action copies image/png from the same final PNG used by download/ZIP, reports success/failure, and does not export, close, or delete the report. No clipboard reads are needed in product code.

## Ownership

Core/capture/export slice: packages/core, capture engine network/URL redaction/performance configuration, debugger bridge/injection/session-store, src/lib/export.ts and targeted export tests. Screenshot/review slice: AnnotationCanvas, recorder App, new standalone-report and screenshot/clipboard helpers plus tests. Integration owner: src/lib/types.ts, storage settings merge, background standalone producer URLs, Options, NetworkPrivacyReview controls, and root/site documentation. No overlapping edits.

## Verification

Agents skip checks mid-flight. After integration, run targeted regression tests, typecheck, changed-file lint, Chrome and Firefox builds once. Browser proof uses a separately supervised Chrome --headless=new with a unique profile and fixed CDP port; every agent-browser invocation uses that endpoint. Exercise repeated redaction/reopen/no-op Done; annotation Undo/Cancel; actual PNG clipboard bytes and denied-write feedback; standalone screenshot/DOM refresh and simultaneous reports; capture/default/suffix/digest modes, short/Unicode values, repeated-value correlation and new-capture key isolation; navigation and same-page policy updates; legacy raw performance URL removal; suffix/digest export redactions; WebSocket/SSE-only and mixed network ZIPs plus network exclusion; offline HTML/replay rendering. Inspect actual exported bytes and repeat the original privacy repros. No source-text tests or fabricated clipboard/drag success.

## Observed verification

- All 215 tests in 32 files passed. After lint-safe integration changes, the 20
  affected capture, standalone-persistence, and actual-ZIP regression tests passed.
- Typecheck, all 119 source files' Biome checks, changed core/script checks, and
  Chrome and Firefox production builds passed.
- Headless Chrome 148 verified replacement, suffix, and digest on successive
  captures without a page reload; short/Unicode values, oversized bodies,
  omitted headers, navigation, worker recovery, and fresh-context digest isolation.
- Six downloaded ZIPs were inspected: mixed and stream-only network records,
  request/resource removal, unrelated-resource retention, export review formats,
  and unchecked-network exclusion passed. Private key fields were absent from
  inspected Session and exported JSON; private keys were not read or dumped.
- Pointer-drawn screenshot redaction survived three no-op Done cycles, Cancel,
  refresh, and extension restart. Undo/Clear were explicit. Two screenshot and
  two DOM reports remained isolated across reload, restart, deletion, and download.
- Native clipboard writing fulfilled and showed success. Its actual image/png
  payload matched the downloaded final PNG byte-for-byte; copying did not consume
  the report. No clipboard reads or permission grants were used.
- Documentation screenshots were regenerated and mirrored, the site built, and
  the rendered redaction/privacy guidance and loaded images were checked headlessly.
- Browser evidence is outside the repository in `/tmp/recorder-fixes.1psYM3/`.
  Test browsers and preview/fixture services were stopped.

## Verification boundaries and separate finding

Firefox was build-checked, not runtime-tested. Native clipboard denial was not
naturally observed; denial and unavailable-API handling have deterministic unit
coverage. No drag support, Slack upload, commit, version bump, or publication was
performed.

QA also observed console/action collection with Console and Interactions disabled.
The unchanged pre-existing background event-counting/OPFS path also appears in
the baseline checkout. This is outside the four accepted fixes, remains unfixed,
and is explicitly disclosed in both guide and privacy-policy copies. Capture
switches must not be represented as privacy boundaries for those channels.
