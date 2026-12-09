// Browser restrictions apply even when the extension has host access.
export function captureTargetError(url: string | undefined): string | null {
  if (!url)
    return "The current page URL is unavailable. Open a regular HTTP or HTTPS page and reopen Browser Recorder.";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "This page has an unsupported URL. Open a regular HTTP or HTTPS page to record.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Browser pages, extension pages, and local files cannot be recorded. Open a regular HTTP or HTTPS page.";
  }
  if (
    parsed.hostname === "chromewebstore.google.com" ||
    (parsed.hostname === "chrome.google.com" && parsed.pathname.startsWith("/webstore")) ||
    parsed.hostname === "addons.mozilla.org"
  ) {
    return "Extension stores block recording. Switch to the website you want to capture.";
  }
  return null;
}
