# Extension recovery controls

## Scope

Adapt Habitat's collapsed **Here be dragons** section: separate runtime/asset recovery from preference reset and from recording deletion. No factory reset or recording purge is added.

- **Restart extension workers:** use the supported `chrome.runtime.reload()` API. This reloads the whole extension, interrupts capture, and may close extension pages. Preserve stored settings and files. Do not try to unregister the browser-managed extension service worker as a website worker.
- **Clear extension caches:** delete Cache Storage entries for this extension origin only. Preserve OPFS, Chrome local/session storage, packaged assets, and all website/browser HTTP caches. Report the actual number removed and any failure.
- **Reset preferences and restart:** remove only capture, network-filter, video, and ring preferences plus session ring pins, then reload the extension. Preserve recording files, active-session recovery records, diagnostic history, and the debug toggle/log. Existing session capture configuration is not rewritten.

Every action needs an explicit confirmation stating its scope. Recovery works directly from the options page, independently of background messaging, so an unresponsive worker cannot disable the recovery path. Show busy/error feedback; do not claim a reload completed merely because it was requested.

Full extension reload also clears `chrome.storage.session`. Before requesting reload, checkpoint the extension's session state in local storage; restore it at background initialization before the orphan-file sweep, then consume the checkpoint. If checkpointing fails, do not reload. This preserves standalone artifact registries, capture diagnostics, counts, and ring state without asking a potentially stuck worker to cooperate.

## Verification

Focused tests cover cache deletion failure and preference-reset preservation. In an isolated agent-browser profile, exercise cancel, cache clearing, reset/default restoration, and actual extension reload; verify a changed worker target and preserved sentinel recording/diagnostic data. Test only synthetic fixtures, never the installed user profile. Run typecheck, changed-file lint, and a production build before browser verification. No commit, push, or release is authorized.

### Observed results

- Typecheck, changed-file Biome checks, production Chrome build, and 13 targeted recovery/startup tests passed.
- Agent-browser verified cancellation, actual Cache Storage deletion/counting, worker replacement, and preference default restoration.
- Synthetic OPFS artifact bytes, their session registry, capture diagnostics, and the debug toggle survived restart and preference reset; reset removed ring pins as intended. Unsaved edits were discarded only after explicit confirmation.
- Unpacked browser testing required enabling Developer mode in the isolated test profile; otherwise Chrome disabled the unpacked extension on reload. No installed user profile was modified.
