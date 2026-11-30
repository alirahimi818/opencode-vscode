import { describe, expect, it, vi } from "vitest";
import type { V2Event } from "@opencode-ai/sdk/v2/types";
import { EventStreamService, type EventStreamState } from "../../src/chat/stream";
import type { ChatEvent } from "../../src/chat/chatEvent";

function ev(type: string, data: unknown): V2Event {
  return { id: "evt_1", type, data } as unknown as V2Event;
}

/** Wartezeit als Makro-Aufgabe, damit der Event-Loop nicht verhungert. */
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

/** Yields nichts und haengt, bis das Signal abgebrochen wird. */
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
  it("oeffnet den Stream, liefert gemappte Events und reconnectet nach Ende", async () => {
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

  it("skaliert das Backoff bis zur Obergrenze, wenn keine Events ankommen", async () => {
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

  it("setzt das Backoff nach erfolgreichem Oeffnen zurueck", async () => {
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
      // 1. Fehler -> 10ms; 2. Versuch oeffnet und liefert Events (Reset); 3. Versuch -> wieder 10ms
      expect(sleeps.slice(0, 2)).toEqual([10, 10]);
    } finally {
      svc.stop();
    }
  });

  it("uebergibt die Fehlermeldung an onState beim Reconnect", async () => {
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

  it("stop() waehrend der Wartezeit: kein weiterer Subscribe, Status stopped", async () => {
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

  it("stop() waehrend offener Stream bricht ueber das Signal ab", async () => {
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

  it("Fehler im onState-Callback stoeren den Stream nicht", async () => {
    const events: ChatEvent[] = [];
    const svc = new EventStreamService({
      subscribe: async () => ({ stream: queueStream([idleEvent]) }),
      onEvent: (e) => events.push(e),
      onState: () => {
        throw new Error("callback kaputt");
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

  it("Fehler im onEvent-Callback stoeren das naechste Event nicht", async () => {
    const events: ChatEvent[] = [];
    let seen = 0;
    const svc = new EventStreamService({
      subscribe: async () => ({ stream: queueStream([idleEvent, idleEvent]) }),
      onEvent: (e) => {
        seen += 1;
        if (seen === 1) throw new Error("erstes Event schief");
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

  it("doppelter start() oeffnet nur einen Stream", async () => {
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

  it("meldet ungemappte Event-Typen ueber onUnmapped (gemappte bleiben aus)", async () => {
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

  it("onUnmapped ohne Typ im Event wird nicht aufgerufen", async () => {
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

  it("nach stop() kann neu gestartet werden", async () => {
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
