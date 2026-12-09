import { type SecretFormatter, createSecretFormatter } from "./redaction-options.js";
export { REDACTED } from "./redaction-options.js";
import type { DebuggerNetworkEvent } from "./types.js";

export type SecretKind = "jwt" | "email" | "bearer" | "secret-kv" | "long-token";

export interface SecretMatch {
  kind: SecretKind;
  /** Start index of the match within the scanned text. */
  index: number;
  /** Matched substring. */
  value: string;
}

// Order matters: more specific / higher-signal patterns first so their kind
// wins when ranges overlap (the range merge keeps the earliest match's label
// only for display; redaction itself is kind-agnostic).
const PATTERNS: Array<{ kind: SecretKind; re: RegExp }> = [
  // JSON-web-token: three base64url segments. Catches most session/access tokens.
  { kind: "jwt", re: /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g },
  // Authorization: Bearer <token>
  { kind: "bearer", re: /\bBearer\s+([A-Za-z0-9._~+/-]+=*)/gi },
  // key=value / "key":"value" where the key names a credential.
  {
    kind: "secret-kv",
    re: /\b(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|session(?:[_-]?id)?|authorization|cookie|auth)\b["']?\s*[:=]\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|([^"'&\s,}]+))/gi,
  },
  { kind: "email", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  // Long opaque hex/base64 blobs that look like keys (kept last; lower signal).
  { kind: "long-token", re: /\b[A-Fa-f0-9]{32,}\b|\b[A-Za-z0-9+/]{40,}={0,2}\b/g },
];

/** Find likely secrets in a string. Matches may overlap; merge before redacting. */
export function scanText(text: string): SecretMatch[] {
  if (!text) return [];
  const out: SecretMatch[] = [];
  const markers = Array.from(
    text.matchAll(/\[REDACTED[^\]]*\]|%5BREDACTED(?:(?!%5D).)*%5D/gi),
    (m) => ({
      start: m.index,
      end: m.index + m[0].length,
    })
  );
  for (const { kind, re } of PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null = re.exec(text);
    while (m !== null) {
      let value = m[1] ?? m[2] ?? m[3] ?? m[0];
      let index =
        m.index +
        (m[0].length -
          value.length -
          (m[1] !== undefined && kind === "secret-kv" ? 1 : m[2] !== undefined ? 1 : 0));
      if (kind === "secret-kv" && /^Bearer$/i.test(value)) {
        m = re.exec(text);
        continue;
      }
      const scheme = kind === "secret-kv" ? /^Bearer\s+/i.exec(value)?.[0] : undefined;
      if (scheme) {
        value = value.slice(scheme.length);
        index += scheme.length;
      }
      let decoded = value;
      try {
        decoded = decodeURIComponent(value);
      } catch {
        /* Not URL-encoded text. */
      }
      if (/^\[REDACTED[\s\S]*\]$/i.test(decoded)) {
        m = re.exec(text);
        continue;
      }
      if (
        value &&
        !markers.some((marker) => index >= marker.start && index + value.length <= marker.end)
      ) {
        // Bearer/key prefixes are context, not the secret being replaced.
        out.push({ kind, index, value });
      }
      if (m.index === re.lastIndex) re.lastIndex++;
      m = re.exec(text);
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Replace every matched range with [REDACTED], merging overlaps/adjacency. */
export function redactMatches(
  text: string,
  matches: SecretMatch[],
  options?: unknown,
  formatter: SecretFormatter = createSecretFormatter(options)
): string {
  if (matches.length === 0) return text;
  const ranges = matches
    .map((m) => ({ start: m.index, end: m.index + m.value.length }))
    .sort((a, b) => a.start - b.start);

  const merged: Array<{ start: number; end: number }> = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) {
      last.end = Math.max(last.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }

  let result = "";
  let cursor = 0;
  for (const { start, end } of merged) {
    const original = text.slice(start, end);
    let replacement: string;
    if (text[start - 1] === '"' && text[end] === '"') {
      try {
        replacement = JSON.stringify(formatter(JSON.parse(`"${original}"`))).slice(1, -1);
      } catch {
        replacement = formatter(original);
      }
    } else {
      replacement = formatter(original);
    }
    result += text.slice(cursor, start) + replacement;
    cursor = end;
  }
  result += text.slice(cursor);
  return result;
}

export type NetworkFieldArea =
  | "url"
  | "requestBody"
  | "responseBody"
  | "requestHeader"
  | "responseHeader";

export interface NetworkField {
  area: NetworkFieldArea;
  /** Header name when area is requestHeader / responseHeader. */
  name?: string;
}

export interface NetworkFinding {
  /** Index into the scanned network-event array. */
  eventIndex: number;
  field: NetworkField;
  matches: SecretMatch[];
}

function scanField(
  eventIndex: number,
  field: NetworkField,
  text: string | undefined,
  out: NetworkFinding[]
): void {
  if (!text) return;
  const matches = scanText(text);
  if (matches.length > 0) out.push({ eventIndex, field, matches });
}

/** Scan every network event's url, bodies and header values for secrets. */
export function scanNetworkEvents(events: DebuggerNetworkEvent[]): NetworkFinding[] {
  const out: NetworkFinding[] = [];
  events.forEach((ev, i) => {
    scanField(i, { area: "url" }, ev.url, out);
    scanField(i, { area: "requestBody" }, ev.requestBody, out);
    scanField(i, { area: "responseBody" }, ev.responseBody, out);
    for (const [name, value] of Object.entries(ev.requestHeaders ?? {})) {
      scanField(i, { area: "requestHeader", name }, value, out);
    }
    for (const [name, value] of Object.entries(ev.responseHeaders ?? {})) {
      scanField(i, { area: "responseHeader", name }, value, out);
    }
  });
  return out;
}
