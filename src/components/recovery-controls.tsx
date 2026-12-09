import { Button } from "@/components/ui/button";
import { type RecoveryAction, clearExtensionCaches, restartExtensionWorkers } from "@/lib/recovery";
import { resetPreferences } from "@/lib/storage";
import { useEffect, useRef, useState } from "react";

type RecoveryState =
  | { status: "idle" }
  | { status: "confirm"; action: RecoveryAction }
  | { status: "running"; action: RecoveryAction }
  | { status: "success"; action: RecoveryAction; message: string }
  | { status: "error"; action: RecoveryAction; message: string };

const ACTIONS: {
  action: RecoveryAction;
  label: string;
  description: string;
}[] = [
  {
    action: "restart",
    label: "Restart extension workers (reload extension)",
    description:
      "Reloads the whole extension, not just its workers. Active capture is interrupted and unsaved option edits are lost. Saved settings and files are preserved; session metadata is saved locally before reloading so saved artifacts remain discoverable. A storage failure prevents reload. Options and other extension pages may close; reopen Options from the browser's extension menu afterward.",
  },
  {
    action: "clear-cache",
    label: "Clear extension caches",
    description:
      "Deletes only Cache Storage caches for this extension's origin. It does not remove OPFS recordings, saved artifacts, settings, or packaged extension JavaScript/CSS. Website caches and the browser's global HTTP cache are not cleared.",
  },
  {
    action: "reset-preferences",
    label: "Reset preferences and restart",
    description:
      "Restores capture, network, video, and continuous-capture ring preferences to defaults and clears ring pins, then reloads the extension. Active capture is interrupted and unsaved option edits are lost. Saved recordings and artifacts, diagnostic history, and the debug-mode toggle are preserved. Session metadata is saved locally before reloading so saved artifacts remain discoverable. A storage failure prevents reload, but preferences may already have been reset. Extension pages may close; reopen Options afterward.",
  },
];

export function RecoveryControls({
  onReloadingChange,
}: {
  onReloadingChange: (reloading: boolean) => void;
}) {
  const [state, setState] = useState<RecoveryState>({ status: "idle" });
  const triggers = useRef<Partial<Record<RecoveryAction, HTMLButtonElement | null>>>({});
  const cancelButton = useRef<HTMLButtonElement>(null);
  const busy = state.status === "running";

  useEffect(() => {
    if (state.status === "confirm") cancelButton.current?.focus();
    if (state.status === "success" || state.status === "error") {
      triggers.current[state.action]?.focus();
    }
  }, [state]);

  const run = async (action: RecoveryAction) => {
    if (state.status !== "confirm" || state.action !== action) return;
    setState({ status: "running", action });
    let preferencesReset = false;
    try {
      if (action === "clear-cache") {
        const deleted = await clearExtensionCaches();
        setState({
          status: "success",
          action,
          message: `Deleted ${deleted} extension Cache Storage ${deleted === 1 ? "cache" : "caches"}. Recordings and settings were not changed.`,
        });
        return;
      }
      if (action === "reset-preferences") {
        await resetPreferences();
        preferencesReset = true;
      }
      // The explicit confirmation already covers losing unsaved option edits.
      onReloadingChange(true);
      await restartExtensionWorkers();
      // Stay busy until the extension unloads, rather than allowing another operation.
    } catch (e) {
      onReloadingChange(false);
      const detail = e instanceof Error ? e.message : String(e);
      setState({
        status: "error",
        action,
        message: preferencesReset
          ? `Preferences were reset, but the extension could not reload: ${detail}. Resolve the error before trying Restart extension workers again.`
          : action === "reset-preferences"
            ? `Could not reset all preferences: ${detail}. Some preferences or ring pins may already have been reset. The extension was not reloaded.`
            : action === "clear-cache"
              ? `Could not clear all extension caches: ${detail}. Some caches may already have been deleted.`
              : `Could not reload the extension: ${detail}`,
      });
    }
  };

  return (
    <section className="mb-8">
      <details className="rounded-md border border-destructive/40 bg-destructive/5 p-4">
        <summary className="cursor-pointer text-sm font-semibold text-destructive">
          Here be dragons
        </summary>
        <div className="mt-4 space-y-4">
          <p className="text-xs text-destructive">
            Recovery tools for a stuck extension. Read each scope carefully before confirming. Stop
            and save any active capture before reloading. These tools work independently of
            background diagnostics and do not delete saved recordings or clear diagnostic logs.
          </p>
          {ACTIONS.map(({ action, label, description }) => (
            <div key={action} className="space-y-2">
              <h3 id={`recovery-${action}-label`} className="text-sm font-medium">
                {label}
              </h3>
              <p id={`recovery-${action}-scope`} className="text-xs text-muted-foreground">
                {description}
              </p>
              <Button
                ref={(element) => {
                  triggers.current[action] = element;
                }}
                type="button"
                variant="outline"
                className="text-destructive hover:text-destructive"
                disabled={busy}
                aria-describedby={`recovery-${action}-scope`}
                onClick={() => setState({ status: "confirm", action })}
              >
                {label}
              </Button>
              {(state.status === "confirm" || state.status === "running") &&
                state.action === action && (
                  <fieldset
                    aria-describedby={`recovery-${action}-scope`}
                    aria-busy={busy}
                    className="rounded-md border border-destructive/40 p-3 space-y-2"
                  >
                    <legend
                      id={`recovery-${action}-confirmation`}
                      className="text-xs font-medium text-destructive"
                    >
                      {busy ? "Recovery in progress…" : `Confirm: ${label}?`}
                    </legend>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        ref={cancelButton}
                        disabled={busy}
                        onClick={() => {
                          setState({ status: "idle" });
                          triggers.current[action]?.focus();
                        }}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={busy}
                        onClick={() => void run(action)}
                      >
                        {busy ? "Working…" : "Confirm"}
                      </Button>
                    </div>
                    {busy && action !== "clear-cache" && (
                      <output className="text-xs text-muted-foreground">
                        {action === "reset-preferences"
                          ? "Resetting preferences and reloading the extension…"
                          : "Reloading the extension…"}{" "}
                        If this page closes, reopen Options from the browser's extension menu.
                      </output>
                    )}
                  </fieldset>
                )}
            </div>
          ))}
          {state.status === "success" && (
            <output className="text-xs text-green-600 dark:text-green-400">{state.message}</output>
          )}
          {state.status === "error" && (
            <p role="alert" className="text-xs text-destructive">
              {state.message}
            </p>
          )}
        </div>
      </details>
    </section>
  );
}
