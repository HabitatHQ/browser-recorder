import { describe, expect, it } from "vitest";
import {
  normalizeDebuggerEvent,
  normalizeStoredReplayBuffer,
  normalizeStoredSession,
} from "./normalize";

const events = [
  {
    kind: "websocket",
    timestamp: 1,
    url: "wss://example.test/socket",
    event: "message",
    data: "  payload  ",
  },
  {
    kind: "sse",
    timestamp: 2,
    url: "https://example.test/stream",
    event: "message",
    data: "",
    eventType: "update",
    lastEventId: "event-2",
  },
  {
    kind: "performance",
    timestamp: 3,
    metric: "web-vital",
    name: "CLS",
    value: 0.123,
    unit: "score",
    rating: "good",
  },
  {
    kind: "performance",
    timestamp: 4,
    metric: "resource",
    name: "https://example.test/resource?token=%5BREDACTED%5D",
    value: 23.5,
    unit: "ms",
    metadata: { initiatorType: "fetch" },
  },
];

describe("debugger event recovery", () => {
  it("normalizes stream and performance fields without trimming payloads or flooring metric values", () => {
    for (const event of events) expect(normalizeDebuggerEvent(event)).toMatchObject(event);
  });

  it("retains every supported channel in stored sessions and replay buffers", () => {
    const session = normalizeStoredSession({
      sessionId: "session",
      captureTabId: 7,
      captureType: "screenshot",
      startedAt: 1,
      recordingStartedAt: 1,
      events,
    });
    expect(session?.events).toMatchObject(events);
    const replay = normalizeStoredReplayBuffer({ tabId: 7, lastTouchedAt: 5, events });
    expect(replay?.events).toMatchObject(events);
  });

  it("rejects unknown kinds, stream event variants, and nonfinite or unknown performance metrics", () => {
    expect(normalizeDebuggerEvent({ ...events[0], kind: "unknown" })).toBeNull();
    expect(normalizeDebuggerEvent({ ...events[0], event: "invented" })).toBeNull();
    expect(normalizeDebuggerEvent({ ...events[1], event: "send" })).toBeNull();
    expect(normalizeDebuggerEvent({ ...events[2], metric: "invented" })).toBeNull();
    expect(normalizeDebuggerEvent({ ...events[2], unit: "seconds" })).toBeNull();
    expect(normalizeDebuggerEvent({ ...events[2], value: Number.NaN })).toBeNull();
    expect(normalizeDebuggerEvent({ ...events[2], value: Number.POSITIVE_INFINITY })).toBeNull();
  });
});
