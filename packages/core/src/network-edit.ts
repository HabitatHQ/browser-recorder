import { type NetworkField, redactMatches, scanText } from "./redact.js";
import { type SecretFormatter, createSecretFormatter, redactUrl } from "./redaction-options.js";
import type { DebuggerNetworkEvent } from "./types.js";

export interface NetworkEdit {
  /** Remove this request and every retained field from the reviewed report. */
  drop?: boolean;
  /** Fields to redact: each is re-scanned and its detected secrets replaced with [REDACTED]. */
  redactFields?: NetworkField[];
}

export interface NetworkEditResult {
  network: DebuggerNetworkEvent[];
  droppedCount: number;
  /** Number of (event, field) pairs that were redacted. */
  redactedCount: number;
}

function redactField(
  ev: DebuggerNetworkEvent,
  field: NetworkField,
  format: SecretFormatter
): boolean {
  if (field.area === "url") {
    const url = redactUrl(ev.url, format);
    const next = redactMatches(url, scanText(url), undefined, format);
    if (next === ev.url) return false;
    ev.url = next;
    return true;
  }
  if (field.area === "requestBody" || field.area === "responseBody") {
    const current = ev[field.area];
    if (!current) return false;
    const next = redactMatches(current, scanText(current), undefined, format);
    if (next === current) return false;
    ev[field.area] = next;
    return true;
  }
  const bag = field.area === "requestHeader" ? ev.requestHeaders : ev.responseHeaders;
  if (!bag || !field.name) return false;
  const current = bag[field.name];
  if (current === undefined) return false;
  const next = redactMatches(current, scanText(current), undefined, format);
  if (next === current) return false;
  bag[field.name] = next;
  return true;
}

/**
 * Apply submitter review decisions to network events. Pure and non-mutating —
 * returns fresh objects. With no edits it is a no-op, so a flagged-but-kept
 * secret (intentional internal value, false positive) survives verbatim.
 */
export function applyNetworkEdits(
  events: DebuggerNetworkEvent[],
  edits: Record<number, NetworkEdit>,
  options?: unknown,
  formatter: SecretFormatter = createSecretFormatter(options)
): NetworkEditResult {
  let droppedCount = 0;
  let redactedCount = 0;

  const network: DebuggerNetworkEvent[] = [];
  events.forEach((ev, i) => {
    const edit = edits[i];
    if (!edit) {
      network.push(ev);
      return;
    }
    if (edit.drop) {
      droppedCount++;
      return;
    }
    if (edit.redactFields && edit.redactFields.length > 0) {
      const clone: DebuggerNetworkEvent = {
        ...ev,
        requestHeaders: ev.requestHeaders ? { ...ev.requestHeaders } : undefined,
        responseHeaders: ev.responseHeaders ? { ...ev.responseHeaders } : undefined,
      };
      for (const field of edit.redactFields) {
        if (redactField(clone, field, formatter)) redactedCount++;
      }
      network.push(clone);
      return;
    }
    network.push(ev);
  });

  return { network, droppedCount, redactedCount };
}
