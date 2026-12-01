import { describe, expect, it, vi } from "vitest";
import type { V2Event } from "@opencode-ai/sdk/v2/types";
import { EventStreamService, type EventStreamState } from "../../src/chat/stream";
import type { ChatEvent } from "../../src/chat/chatEvent";

function ev(type: string, data: unknown): V2Event {
  return { id: "evt_1", type, data } as unknown as V2Event;
}

/** Waits as a macrotask so the event loop does not starve. */
function macrotask(): Promise<void> {
  return new Promise((r) => setTimeout(r, 1));
}

async function waitFor(fn: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: Timeout");
    await macrotask();
  }
}

async function* queueStream(queue: V2Event[]): AsyncGenerator<V2Event, void, unknown> {
  for (const e of queue) yield e;
}

/** Yields nothing and hangs until the signal is aborted. */
function hangStream(signal: AbortSignal): AsyncGenerator<V2Event, void, unknown> {
  const done: IteratorResult<V2Event, void> = { done: true, value: undefined };
  return {
    next: () =>
      new Promise<IteratorResult<V2Event, void>>((resolve) => {
        if (signal.aborted) resolve(done);
        else signal.addEventListener("abort", () => resolve(done), { once: true });
      }),
    return: async () => done,
    throw: async () => done,
    [Symbol.asyncIterator]() {
      return this;
    }
  } as AsyncGenerator<V2Event, void, unknown>;
}

const idleEvent = ev("session.idle", { sessionID: "s" });

describe("EventStreamService", () => {
  it("opens the stream, delivers mapped events and reconnects after the end", async () => {
    const events: ChatEvent[] = [];
    const states: Array<[EventStreamState, string?]> = [];
    const sleeps: number[] = [];
    const subscribe = vi.fn(async () => ({
      stream: queueStream([idleEvent, ev("file.edited", { path: "/x" })])
    }));
    const svc = new EventStreamService({
      subscribe,
      onEvent: (e) => events.push(e),
      onState: (st, d) => states.push([st, d]),
      sleep: async (ms) => {
        sleeps.push(ms);
        await macrotask();
      },
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    try {
      await waitFor(() => events.length >= 1);
      expect(events[0]).toEqual({ kind: "idle", sessionID: "s" });
      await waitFor(() => subscribe.mock.calls.length >= 2);
      expect(states.map(([s]) => s).slice(0, 5)).toEqual([
        "connecting",
        "open",
        "reconnecting",
        "connecting",
        "open"
      ]);
      expect(sleeps[0]).toBe(10);
    } finally {
      svc.stop();
    }
  });

  it("scales the backoff up to the cap when no events arrive", async () => {
    const sleeps: number[] = [];
    const subscribe = vi.fn(async () => ({ stream: queueStream([]) }));
    const svc = new EventStreamService({
      subscribe,
      onEvent: () => {},
      sleep: async (ms) => {
        sleeps.push(ms);
        await macrotask();
      },
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    try {
      await waitFor(() => sleeps.length >= 5);
      expect(sleeps).toEqual([10, 20, 40, 80, 100]);
    } finally {
      svc.stop();
    }
  });

  it("resets the backoff after a successful open", async () => {
    const sleeps: number[] = [];
    let attempt = 0;
    const subscribe = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("offline");
      return { stream: queueStream([idleEvent]) };
    });
    const svc = new EventStreamService({
      subscribe,
      onEvent: () => {},
      sleep: async (ms) => {
        sleeps.push(ms);
        await macrotask();
      },
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    try {
      await waitFor(() => subscribe.mock.calls.length >= 3);
      // 1st error -> 10ms; 2nd attempt opens and delivers events (reset); 3rd attempt -> 10ms again
      expect(sleeps.slice(0, 2)).toEqual([10, 10]);
    } finally {
      svc.stop();
    }
  });

  it("passes the error message to onState on reconnect", async () => {
    const states: Array<[EventStreamState, string?]> = [];
    const svc = new EventStreamService({
      subscribe: async () => {
        throw new Error("boom");
      },
      onEvent: () => {},
      onState: (st, d) => states.push([st, d]),
      sleep: async () => {
        await macrotask();
      },
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    try {
      await waitFor(() => states.some(([s, d]) => s === "reconnecting" && d === "boom"));
    } finally {
      svc.stop();
    }
  });

  it("stop() during the wait: no further subscribe, state stopped", async () => {
    const subscribe = vi.fn(async () => {
      throw new Error("offline");
    });
    let releaseSleep: (() => void) | undefined;
    const svc = new EventStreamService({
      subscribe,
      onEvent: () => {},
      sleep: () =>
        new Promise<void>((resolve) => {
          releaseSleep = resolve;
        }),
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    await waitFor(() => svc.state === "reconnecting");
    svc.stop();
    expect(releaseSleep).toBeTypeOf("function");
    releaseSleep?.();
    await waitFor(() => svc.state === "stopped");
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it("stop() during an open stream aborts via the signal", async () => {
    const states: EventStreamState[] = [];
    const svc = new EventStreamService({
      subscribe: async (signal) => ({ stream: hangStream(signal) }),
      onEvent: () => {},
      onState: (st) => states.push(st),
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    await waitFor(() => svc.state === "open");
    svc.stop();
    await waitFor(() => svc.state === "stopped");
    expect(states).toEqual(["connecting", "open", "stopped"]);
  });

  it("errors in the onState callback do not disturb the stream", async () => {
    const events: ChatEvent[] = [];
    const svc = new EventStreamService({
      subscribe: async () => ({ stream: queueStream([idleEvent]) }),
      onEvent: (e) => events.push(e),
      onState: () => {
        throw new Error("callback broken");
      },
      sleep: async () => {
        await macrotask();
      },
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    try {
      await waitFor(() => events.length >= 1);
      expect(events[0]?.kind).toBe("idle");
      await waitFor(() => svc.state === "reconnecting");
    } finally {
      svc.stop();
    }
  });

  it("errors in the onEvent callback do not affect the next event", async () => {
    const events: ChatEvent[] = [];
    let seen = 0;
    const svc = new EventStreamService({
      subscribe: async () => ({ stream: queueStream([idleEvent, idleEvent]) }),
      onEvent: (e) => {
        seen += 1;
        if (seen === 1) throw new Error("first event failed");
        events.push(e);
      },
      sleep: async () => {
        await macrotask();
      },
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    try {
      await waitFor(() => events.length >= 1);
      expect(events[0]).toEqual({ kind: "idle", sessionID: "s" });
    } finally {
      svc.stop();
    }
  });

  it("double start() opens only one stream", async () => {
    const subscribe = vi.fn(async (signal: AbortSignal) => ({ stream: hangStream(signal) }));
    const svc = new EventStreamService({
      subscribe,
      onEvent: () => {},
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    svc.start();
    await waitFor(() => svc.state === "open");
    expect(subscribe).toHaveBeenCalledTimes(1);
    svc.stop();
    await waitFor(() => svc.state === "stopped");
  });

  it("reports unmapped event types via onUnmapped (mapped ones are not reported)", async () => {
    const events: ChatEvent[] = [];
    const unmapped: string[] = [];
    const svc = new EventStreamService({
      subscribe: async () => ({
        stream: queueStream([idleEvent, ev("file.edited", { path: "/x" })])
      }),
      onEvent: (e) => events.push(e),
      onUnmapped: (t) => unmapped.push(t),
      sleep: async () => {
        await macrotask();
      },
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    try {
      await waitFor(() => events.length >= 1);
      expect(unmapped).toEqual(["file.edited"]);
      expect(events[0]).toEqual({ kind: "idle", sessionID: "s" });
    } finally {
      svc.stop();
    }
  });

  it("onUnmapped is not called for an event without a type", async () => {
    const unmapped: string[] = [];
    const svc = new EventStreamService({
      subscribe: async () => ({ stream: queueStream([ev("", {})]) }),
      onEvent: () => {},
      onUnmapped: (t) => unmapped.push(t),
      sleep: async () => {
        await macrotask();
      },
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    try {
      await waitFor(() => svc.state === "reconnecting");
      expect(unmapped).toEqual([]);
    } finally {
      svc.stop();
    }
  });

  it("can be restarted after stop()", async () => {
    const subscribe = vi.fn(async (signal: AbortSignal) => ({ stream: hangStream(signal) }));
    const svc = new EventStreamService({
      subscribe,
      onEvent: () => {},
      minDelayMs: 10,
      maxDelayMs: 100
    });
    svc.start();
    await waitFor(() => svc.state === "open");
    svc.stop();
    await waitFor(() => svc.state === "stopped");
    svc.start();
    await waitFor(() => svc.state === "open");
    expect(subscribe).toHaveBeenCalledTimes(2);
    svc.stop();
    await waitFor(() => svc.state === "stopped");
  });
});
