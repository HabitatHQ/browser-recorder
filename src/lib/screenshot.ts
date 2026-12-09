import type { ScreenshotEntry } from "./types";

/** Every sharing surface selects the committed render, never the editable source. */
export function screenshotPng(entry: ScreenshotEntry): Blob {
  if (entry.annotatedBlob) {
    if (entry.annotatedBlob.type !== "image/png") throw new Error("Screenshot render is not a PNG");
    return entry.annotatedBlob;
  }
  const [meta, base64] = entry.dataUrl.split(",");
  if (meta !== "data:image/png;base64" || !base64)
    throw new Error("Screenshot source is not a PNG");
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  return new Blob([bytes], { type: "image/png" });
}

/** Invoke directly in a click handler to preserve the browser's user activation. */
export async function copyScreenshot(entry: ScreenshotEntry): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    throw new Error("Image clipboard writing is unavailable in this browser");
  }
  const png = screenshotPng(entry);
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
