import { describe, expect, it } from "vitest";
import { captureTargetError } from "./capture-target";

describe("capture target restrictions", () => {
  it.each([
    "chrome://newtab/",
    "about:blank",
    "chrome-extension://test/popup.html",
    "file:///tmp/example.html",
    "https://chromewebstore.google.com/detail/extension",
    "https://chrome.google.com/webstore/detail/extension",
    "https://addons.mozilla.org/en-US/firefox/addon/test/",
    "not a URL",
    undefined,
  ])("explains why %s cannot be captured", (url) => {
    expect(captureTargetError(url)).toEqual(expect.any(String));
  });

  it.each([
    "https://example.com/",
    "http://localhost:3000/",
    "https://chromewebstore.google.com.example.com/",
    "https://example.com/chromewebstore.google.com",
    "https://chrome.google.com/other-page",
  ])("allows regular web pages: %s", (url) => {
    expect(captureTargetError(url)).toBeNull();
  });
});
