import { type NetworkEdit, applyNetworkEdits } from "./network-edit.js";
import {
  type RedactionOptions,
  canonicalSensitiveUrl,
  createSecretFormatter,
} from "./redaction-options.js";
import type { DebuggerNetworkEvent, DebuggerPerformanceEvent } from "./types.js";

/** Project originals once, before any exported summary/view/channel derives aliases. */
export function projectReviewedEvents(
  network: DebuggerNetworkEvent[],
  performance: DebuggerPerformanceEvent[],
  edits: Record<number, NetworkEdit> = {},
  redaction?: RedactionOptions
) {
  const format = createSecretFormatter(redaction);
  const reviewed = applyNetworkEdits(network, edits, redaction, format);
  const dropped = new Set<string>();
  const aliases = new Map<string, string>();
  let keptIndex = 0;
  network.forEach((event, index) => {
    const key = canonicalSensitiveUrl(event.url);
    if (edits[index]?.drop) dropped.add(key);
    else aliases.set(key, reviewed.network[keptIndex++].url);
  });

  function projectAlias(value: unknown): unknown {
    if (typeof value === "string") return aliases.get(canonicalSensitiveUrl(value)) ?? value;
    if (Array.isArray(value)) return value.map(projectAlias);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, nested]) => [key, projectAlias(nested)])
      );
    }
    return value;
  }
  function hasDroppedAlias(value: unknown): boolean {
    if (typeof value === "string") return dropped.has(canonicalSensitiveUrl(value));
    if (Array.isArray(value)) return value.some(hasDroppedAlias);
    return Boolean(
      value && typeof value === "object" && Object.values(value).some(hasDroppedAlias)
    );
  }
  return {
    ...reviewed,
    performance: performance.flatMap((event) => {
      if (event.metric !== "resource") return [event];
      if (hasDroppedAlias(event.name) || hasDroppedAlias(event.metadata)) return [];
      return [
        {
          ...event,
          name: projectAlias(event.name) as string,
          metadata: projectAlias(event.metadata) as Record<string, unknown> | undefined,
        },
      ];
    }),
  };
}
