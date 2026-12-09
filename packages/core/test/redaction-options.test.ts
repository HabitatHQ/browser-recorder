import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type DebuggerNetworkEvent,
  type DebuggerPerformanceEvent,
  applyNetworkEdits,
  canonicalSensitiveUrl,
  createSecretFormatter,
  normalizeRedactionOptions,
  projectReviewedEvents,
  redactMatches,
  redactUrl,
  scanText,
} from "../src/index.js";

const suffix = { mode: "suffix", suffixLength: 4 } as const;
const digest = { mode: "digest", suffixLength: 4 } as const;
const key = Array.from({ length: 32 }, (_, index) => index);

function request(url: string): DebuggerNetworkEvent {
  return { kind: "network", timestamp: 10, method: "GET", url };
}
function resource(name: string): DebuggerPerformanceEvent {
  return {
    kind: "performance",
    timestamp: 20,
    metric: "resource",
    name,
    value: 12,
    unit: "ms",
    metadata: { url: name, nested: { name } },
  };
}

describe("redaction formatting", () => {
  it("normalizes unknown options and bounds suffixes", () => {
    expect(normalizeRedactionOptions(null)).toEqual({ mode: "replace", suffixLength: 4 });
    expect(normalizeRedactionOptions({ mode: "unknown", suffixLength: -9 })).toEqual({
      mode: "replace",
      suffixLength: 1,
    });
    expect(normalizeRedactionOptions({ mode: "suffix", suffixLength: 90 })).toEqual({
      mode: "suffix",
      suffixLength: 16,
    });
    expect(normalizeRedactionOptions({ suffixLength: Number.NaN }).suffixLength).toBe(4);
  });

  it("counts Unicode code points and never discloses a complete short secret", () => {
    const format = createSecretFormatter(suffix);
    expect(format("hidden😀🦊文é")).toBe("[REDACTED:…😀🦊文é]");
    expect(format("😀🦊")).toBe("[REDACTED]");
    expect(format("😀")).toBe("[REDACTED]");
    expect(format("ab")).toBe("[REDACTED]");
  });

  it("preserves keys, quoted JSON, and the Bearer scheme", () => {
    const text =
      '{"password":"hidden😀🦊文é","nested":{"token":"short"},"authorization":"Bearer repeated-value"}';
    const redacted = redactMatches(text, scanText(text), suffix);
    expect(JSON.parse(redacted)).toEqual({
      password: "[REDACTED:…😀🦊文é]",
      nested: { token: "[REDACTED:…hort]" },
      authorization: "Bearer [REDACTED:…alue]",
    });
    const header = "Authorization: Bearer repeated-value";
    expect(redactMatches(header, scanText(header))).toBe("Authorization: Bearer [REDACTED]");
    const escaped = '{"password":"before\\"ending"}';
    expect(
      JSON.parse(redactMatches(escaped, scanText(escaped), { mode: "suffix", suffixLength: 8 }))
        .password
    ).toBe('[REDACTED:…e"ending]');
  });

  it("uses deterministic keyed SHA-256, correlates values, and separates keys", () => {
    const format = createSecretFormatter(digest, key);
    const token = format("repeated-value");
    expect(token).toMatch(/^\[REDACTED:hmac-sha256:[a-f0-9]{64}\]$/);
    expect(format("repeated-value")).toBe(token);
    expect(format("Bearer repeated-value")).toBe(`Bearer ${token}`);
    expect(token).toBe(
      `[REDACTED:hmac-sha256:${createHmac("sha256", Uint8Array.from(key)).update("repeated-value").digest("hex")}]`
    );
    expect(
      createSecretFormatter(
        digest,
        key.map((byte) => byte ^ 255)
      )("repeated-value")
    ).not.toBe(token);
    expect(createSecretFormatter(digest)("repeated-value")).not.toBe(
      createSecretFormatter(digest)("repeated-value")
    );
    expect(token).not.toContain("repeated-value");
  });

  it("does not reformat replacement, suffix or digest markers, even URL encoded", () => {
    for (const format of [
      createSecretFormatter(),
      createSecretFormatter(suffix),
      createSecretFormatter(digest, key),
    ]) {
      for (const marker of [
        "[REDACTED]",
        "[REDACTED:…tail]",
        createSecretFormatter(digest, key)("original"),
      ]) {
        expect(format(marker)).toBe(marker);
        const text = `token=${encodeURIComponent(marker)}`;
        expect(redactMatches(text, scanText(text), digest)).toBe(text);
      }
    }
  });

  it("redacts duplicate query values and URL credentials without leaking a short value", () => {
    const output = new URL(
      redactUrl(
        "https://user:pw@example.test/path?token=a&token=long-secret&keep=yes",
        createSecretFormatter(suffix)
      )
    );
    expect(output.searchParams.getAll("token")).toEqual(["[REDACTED]", "[REDACTED:…cret]"]);
    expect(output.searchParams.get("keep")).toBe("yes");
    expect(decodeURIComponent(output.username)).toBe("[REDACTED]");
    expect(decodeURIComponent(output.password)).toBe("[REDACTED]");
  });

  it("shares one review digest context across URL, JSON, and headers", () => {
    const event = {
      ...request("https://example.test/path?token=repeated-value"),
      requestBody: '{"token":"repeated-value"}',
      requestHeaders: { authorization: "Bearer repeated-value" },
    };
    const output = applyNetworkEdits(
      [event],
      {
        0: {
          redactFields: [
            { area: "url" },
            { area: "requestBody" },
            { area: "requestHeader", name: "authorization" },
          ],
        },
      },
      digest
    ).network[0];
    const token = new URL(output.url).searchParams.get("token");
    expect(JSON.parse(output.requestBody ?? "{}").token).toBe(token);
    expect(output.requestHeaders?.authorization).toBe(`Bearer ${token}`);
  });
});

describe("reviewed event projection", () => {
  const raw = "https://example.test/private?token=original-secret&view=detail";
  const masked = redactUrl(raw);
  it("drops legacy raw resource aliases when the capture-masked request is removed", () => {
    const unrelated = resource("https://example.test/private?token=another-secret&view=other");
    const input = [resource(raw), unrelated];
    const output = projectReviewedEvents([request(masked)], input, { 0: { drop: true } });
    expect(output.network).toEqual([]);
    expect(output.performance).toEqual([unrelated]);
    expect(input[0].name).toBe(raw);
    expect(canonicalSensitiveUrl(raw)).toBe(canonicalSensitiveUrl(masked));
  });
  it.each([suffix, digest])("projects selected $mode URLs into every legacy alias", (options) => {
    const output = projectReviewedEvents(
      [request(raw)],
      [resource(raw)],
      { 0: { redactFields: [{ area: "url" }] } },
      options
    );
    expect(output.performance[0].name).toBe(output.network[0].url);
    expect(output.performance[0].metadata).toEqual({
      url: output.network[0].url,
      nested: { name: output.network[0].url },
    });
    expect(JSON.stringify(output)).not.toContain("original-secret");
  });
  it("does not invent plaintext from an already-masked network URL", () => {
    const output = projectReviewedEvents(
      [request(masked)],
      [resource(raw)],
      { 0: { redactFields: [{ area: "url" }] } },
      digest
    );
    expect(output.performance[0].name).toBe(masked);
    expect(JSON.stringify(output)).not.toContain("original-secret");
  });
});
