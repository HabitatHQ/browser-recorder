import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { getRequestBodyPreview } from "./serializer";
import {
  configureCaptureRedaction,
  redactSensitiveQueryParams,
  sanitizeCapturedBody,
} from "./utils";

afterEach(() => configureCaptureRedaction());

const SECRET = "synthetic-password-should-never-escape";

describe("sanitizeCapturedBody", () => {
  it("redacts JSON credentials before trimming the capture", () => {
    const body = `${JSON.stringify({ padding: "x".repeat(4_000), password: SECRET })}`;

    const sanitized = sanitizeCapturedBody(body, "application/json");

    expect(sanitized).toBeDefined();
    expect(sanitized).not.toContain(SECRET);
  });

  it("fails closed for oversized malformed JSON", () => {
    const body = `{"padding":"${"x".repeat(4_000)}","password":"${SECRET}`;

    expect(sanitizeCapturedBody(body, "application/json")).toBeUndefined();
  });

  it("never retains a sensitive field value in valid JSON", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (secret) => {
        const sanitized = sanitizeCapturedBody(
          JSON.stringify({ password: secret, nested: { token: secret } }),
          "application/json"
        );
        expect(JSON.parse(sanitized ?? "{}")).toMatchObject({
          password: "[REDACTED]",
          nested: { token: "[REDACTED]" },
        });
      })
    );
  });

  it("formats nested/escaped JSON keys, forms and URLs before truncation", () => {
    configureCaptureRedaction({ mode: "suffix", suffixLength: 2 });
    const json = '{"pass\\u0077ord":"hidden😀🦊","nested":[{"token":"hidden😀🦊"}]}';
    expect(JSON.parse(sanitizeCapturedBody(json, "application/problem+json") ?? "{}")).toEqual({
      password: "[REDACTED:…😀🦊]",
      nested: [{ token: "[REDACTED:…😀🦊]" }],
    });
    const form = new URLSearchParams(
      sanitizeCapturedBody(
        "token=hidden%F0%9F%98%80%F0%9F%A6%8A&token=a&ok=yes",
        "application/x-www-form-urlencoded"
      )
    );
    expect(form.getAll("token")).toEqual(["[REDACTED:…😀🦊]", "[REDACTED]"]);
    expect(form.get("ok")).toBe("yes");
    expect(
      new URL(
        redactSensitiveQueryParams("https://example.test/?token=hidden😀🦊")
      ).searchParams.get("token")
    ).toBe("[REDACTED:…😀🦊]");
  });

  it("changes capture mode and private key without a page reload", () => {
    const body = '{"token":"repeated-value"}';
    const key = Array.from({ length: 32 }, (_, index) => index);
    configureCaptureRedaction({ mode: "digest" }, key);
    const first = JSON.parse(sanitizeCapturedBody(body, "application/json") ?? "{}").token;
    const url = new URL(redactSensitiveQueryParams("https://example.test/?token=repeated-value"));
    expect(url.searchParams.get("token")).toBe(first);
    configureCaptureRedaction({ mode: "digest" }, key);
    expect(JSON.parse(sanitizeCapturedBody(body, "application/json") ?? "{}").token).toBe(first);
    configureCaptureRedaction(
      { mode: "digest" },
      key.map((value) => value ^ 255)
    );
    expect(JSON.parse(sanitizeCapturedBody(body, "application/json") ?? "{}").token).not.toBe(
      first
    );
    configureCaptureRedaction({ mode: "suffix", suffixLength: 4 });
    expect(JSON.parse(sanitizeCapturedBody(body, "application/json") ?? "{}").token).toBe(
      "[REDACTED:…alue]"
    );
  });

  it("does not truncate body previews before structured sanitization", () => {
    const body = JSON.stringify({ padding: "_. ".repeat(2_000), password: SECRET });
    expect(getRequestBodyPreview(body, String)).toBe(body);
    const result = sanitizeCapturedBody(getRequestBodyPreview(body, String), "application/json");
    expect(result).toBeDefined();
    expect(result).not.toContain(SECRET);
    expect(result?.length).toBeLessThanOrEqual(4_003);
  });

  it("fails closed for short malformed JSON and bounds parse work", () => {
    expect(
      sanitizeCapturedBody('{"pass\\\\u0077ord":"secret"', "application/json")
    ).toBeUndefined();
    expect(sanitizeCapturedBody("x".repeat(1_000_001), "text/plain")).toBeUndefined();
  });
});
