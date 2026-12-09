# Session startup and debug mode

## Contract

- Starting a session either reaches recording or leaves no active session and shows a visible error in the popup/side panel.
- The start control remains pending through background startup; storage notifications cannot hide a startup failure.
- Browser-internal pages and extension stores are rejected before capture changes state.
- Debug mode is opt-in, local, bounded, and persistent across worker restarts. It records static extension lifecycle markers, not page content, URLs, headers, or request payloads.
- Settings exposes the debug toggle, log refresh/clear, and fresh diagnostics copying. Existing error logging remains available independently.

## Implementation

1. Keep startup progress and error ownership in the shared popup/side-panel root.
2. Guard unsupported targets, stage startup, and roll back failed starts, including ring suspension and debugger session ownership.
3. Bound page injection to 10 seconds, propagate configuration-injection errors, and clear interrupted startup reservations after a worker restart.
4. Add debug messages and lifecycle markers to background initialization and session commands.
5. Document troubleshooting and the debug log privacy boundary in both guide copies.

## Verification

Use focused persistence tests and a built-extension browser smoke: normal session start/stop, restricted target rejection, injected startup permission failure with retry, and debug enable/disable/clear/copy. Typecheck and production Chrome build exercise the integration. Do not publish or bump versions without release authorization.
