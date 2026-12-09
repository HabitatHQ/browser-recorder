import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export interface RedactionOptions {
  mode: "replace" | "suffix" | "digest";
  suffixLength: number;
}

export const DEFAULT_REDACTION_OPTIONS: RedactionOptions = { mode: "replace", suffixLength: 4 };
export const REDACTED = "[REDACTED]";

export function normalizeRedactionOptions(value: unknown): RedactionOptions {
  const input = value && typeof value === "object" ? (value as Partial<RedactionOptions>) : {};
  return {
    mode: input.mode === "suffix" || input.mode === "digest" ? input.mode : "replace",
    suffixLength:
      typeof input.suffixLength === "number" && Number.isFinite(input.suffixLength)
        ? Math.max(1, Math.min(16, Math.floor(input.suffixLength)))
        : 4,
  };
}

export function createRedactionKey(): number[] {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)));
}

export type SecretFormatter = (value: string) => string;

/** The key stays in this closure; the formatter never returns key material. */
export function createSecretFormatter(
  options?: unknown,
  privateKey?: readonly number[]
): SecretFormatter {
  const policy = normalizeRedactionOptions(options);
  const key = policy.mode === "digest" ? Uint8Array.from(privateKey ?? createRedactionKey()) : null;
  if (key && key.length !== 32) throw new Error("Redaction key must contain 32 bytes");
  return function format(value: string): string {
    if (!value || /^\[REDACTED(?:[\s\S]*)\]$/i.test(value)) return value;
    const scheme = /^Bearer\s+/i.exec(value)?.[0];
    if (scheme) return scheme + format(value.slice(scheme.length));
    if (policy.mode === "suffix") {
      const points = Array.from(value);
      if (points.length <= policy.suffixLength) return REDACTED;
      return `[REDACTED:…${points.slice(-policy.suffixLength).join("")}]`;
    }
    if (key)
      return `[REDACTED:hmac-sha256:${bytesToHex(hmac(sha256, key, new TextEncoder().encode(value)))}]`;
    return REDACTED;
  };
}

export function isSensitiveName(value: string): boolean {
  return /authorization|cookie|token|secret|password|passwd|pwd|session|api[-_]?key/i.test(value);
}

export function redactUrl(value: string, format: SecretFormatter = () => REDACTED): string {
  try {
    const url = new URL(value);
    if (url.username) url.username = format(decodeURIComponent(url.username));
    if (url.password) url.password = format(decodeURIComponent(url.password));
    // Rebuild rather than set: duplicate query parameters must retain their values/order.
    const params = new URLSearchParams();
    for (const [name, secret] of url.searchParams) {
      params.append(name, isSensitiveName(name) ? format(secret) : secret);
    }
    url.search = params.toString();
    return url.toString();
  } catch {
    return value;
  }
}

/** Joins legacy raw resource URLs with capture-masked URLs, not unrelated paths/queries. */
export function canonicalSensitiveUrl(value: string): string {
  return redactUrl(value, () => REDACTED);
}
