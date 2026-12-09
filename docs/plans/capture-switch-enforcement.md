# Console and interaction capture enforcement

## Contract

Console and Interactions switches control collection, not merely export inclusion. Explicit sessions use the popup's switches; continuous capture uses saved defaults. Omitted switches in legacy debugger callers retain enabled behavior. Other capture channels and existing artifacts are independent; this change does not retroactively remove captured data.

## Implementation

- Propagate console/interaction flags through the private injection configuration, including continuous capture, navigation, and worker recovery.
- Gate page producers before serializing console arguments or constructing interaction metadata. Support same-document reconfiguration without duplicate hooks; discard disabled-channel queued events during transitions.
- Filter incoming events at the session-store boundary before retention, and forward only accepted normalized events to counters, OPFS, and ring storage. Reject unowned-tab events and prevent lookback from reintroducing disabled channels.
- Update root and website privacy/guide copies to replace the obsolete limitation with the corrected scope and historical-recording warning.

## Verification

Targeted page-runtime, session-store, and background tests cover disabled and enabled channels, same-document transitions, navigation, recovery, and storage. Build/typecheck and exercise the production extension in isolated headless Chrome with synthetic page traffic. Inspect actual page bridge events, counters, Chrome local storage, and OPFS; verify positive enabled controls and continuous capture. No user browser/profile, foreground windows, or external uploads.

### Observed results

- TypeScript check, changed-file Biome checks, and production Chrome build passed.
- All 27 targeted page-runtime, session-store, and background tests passed. Recovery is covered by deterministic store tests.
- In isolated HeadlessChrome 148, off/on/off same-page sessions produced zero console/action events when disabled and captured both when enabled. Source bridge payloads, local storage, OPFS, and counters were inspected; HTTP/SSE traffic remained available as independent controls.
- A new-document navigation retained disabled channels. Saved Options defaults also suppressed both channels in continuous capture, including its OPFS ring file.
- Screenshots and synthetic evidence were retained outside the repository. No installed user profile or foreground browser was used. Firefox runtime was not tested.
