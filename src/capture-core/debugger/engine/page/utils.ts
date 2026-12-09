import {
  type SecretFormatter,
  createSecretFormatter,
  isSensitiveName,
  redactMatches,
  redactUrl,
  scanText,
} from "@browser-recorder/core";
export { isSensitiveName } from "@browser-recorder/core";
import { MAX_BODY_LENGTH, MAX_TEXT_LENGTH } from "./constants";
import type { Reporter } from "./types";

let formatSecret: SecretFormatter = createSecretFormatter();

/** Only the page runtime owns this context; no event contains its private key. */
export function configureCaptureRedaction(options?: unknown, privateKey?: readonly number[]): void {
  formatSecret = createSecretFormatter(options, privateKey);
}

const redactText = (text: string): string =>
  redactMatches(text, scanText(text), undefined, formatSecret);

export const truncate = (value: string, maxLength = MAX_TEXT_LENGTH): string => {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, maxLength)}...`;
};

export const shouldHideHeader = (headerName: string): boolean => {
  return headerName.includes("debugger") || isSensitiveName(headerName);
};

const elementSelector = (el: Element): string => {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  const classes =
    typeof el.className === "string"
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".")
      : "";
  return classes ? `${tag}.${classes}` : tag;
};

export const getElementTarget = (
  target: EventTarget | null,
  fullPath = true
): string | undefined => {
  if (!(target instanceof Element)) return undefined;

  if (!fullPath) {
    return elementSelector(target);
  }

  const parts: string[] = [];
  let el: Element | null = target;

  while (el && el.tagName.toLowerCase() !== "html") {
    const seg = elementSelector(el);
    parts.unshift(seg);
    // Stop once we've anchored to an ID — no need to go further up
    if (el.id) break;
    if (parts.length >= 5) break;
    el = el.parentElement;
  }

  return parts.length > 0 ? parts.join(" > ") : undefined;
};

export const toAbsoluteUrl = (value: string, reporter: Reporter): string | null => {
  try {
    return new URL(value, location.href).toString();
  } catch (error) {
    reporter.reportNonFatalError("Failed to normalize network URL in debugger instrumentation", {
      error,
      value,
    });
    return null;
  }
};

export const redactSensitiveQueryParams = (absoluteUrl: string): string =>
  redactUrl(absoluteUrl, formatSecret);

const sanitizeStructuredValue = (value: unknown, depth = 0): unknown => {
  if (depth >= 6) {
    return "[MaxDepth]";
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeStructuredValue(item, depth + 1));
  }

  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      if (isSensitiveName(key)) {
        result[key] =
          typeof nestedValue === "string"
            ? formatSecret(nestedValue)
            : formatSecret(JSON.stringify(nestedValue));
        continue;
      }

      result[key] = sanitizeStructuredValue(nestedValue, depth + 1);
    }

    return result;
  }

  if (typeof value === "string") {
    return redactText(value);
  }

  return value;
};

const sanitizeUrlEncodedBody = (body: string): string => {
  const result = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(body)) {
    result.append(key, isSensitiveName(key) ? formatSecret(value) : redactText(value));
  }
  return result.toString();
};

export const sanitizeCapturedBody = (
  body: string | undefined,
  contentType: string
): string | undefined => {
  if (typeof body !== "string" || body.length === 0) {
    return body;
  }

  // Bound parsing work and fail closed rather than parse a truncated credential.
  if (body.length > 1_000_000) return undefined;
  const normalizedContentType = contentType.toLowerCase();
  if (normalizedContentType.includes("json") || /^\s*[\[{]/.test(body)) {
    try {
      const parsed = JSON.parse(body) as unknown;
      return truncate(JSON.stringify(sanitizeStructuredValue(parsed)), MAX_BODY_LENGTH);
    } catch {
      // Invalid/partial JSON (including escaped property names) cannot be safely
      // classified by regex. Omit it rather than exporting uncertain plaintext.
      return undefined;
    }
  }

  if (normalizedContentType.includes("x-www-form-urlencoded")) {
    return truncate(sanitizeUrlEncodedBody(body), MAX_BODY_LENGTH);
  }

  return truncate(redactText(body), MAX_BODY_LENGTH);
};

export function createNonFatalReporter(): Reporter {
  const originalConsoleWarn = console.warn.bind(console);
  const reportedContexts = new Set<string>();

  return {
    reportNonFatalError(context, error) {
      if (reportedContexts.has(context)) {
        return;
      }

      reportedContexts.add(context);
      originalConsoleWarn(`[Non-fatal] ${context}`, error);
    },
  };
}
