/**
 * EventStreamService: keeps the server's global SSE event stream open and
 * turns it into narrow ChatEvents.
 *
 * The SDK already reconnects brief dropouts internally (Last-Event-ID,
 * backoff 3s to 30s); the outer loop here is the safety net on top: when the
 * generator ends or the connection itself fails, it reconnects from scratch
 * with a new fetch (backoff 3s to 30s). The backoff is only reset once the
 * open stream delivered at least one event – a server that disconnects
 * immediately must not be retried endlessly at the minimum interval.
 */
import type { V2Event } from "@opencode-ai/sdk/v2/types";
import type { Locale } from "../i18n";
import type { ChatEvent } from "./chatEvent";
import { toChatEvent } from "./chatEvent";

/** Structurally compatible form of `ServerSentEventsResult<V2EventSubscribeResponses>`. */
export interface SseStream<T> {
  stream: AsyncGenerator<T, void, unknown>;
}

export type EventStreamState = "connecting" | "open" | "reconnecting" | "stopped";

export interface EventStreamOptions {
  /**
   * Opens the SSE stream; must honor the AbortSignal.
   * Typically: `(signal) => client.v2.event.subscribe({ signal })`.
   */
  subscribe: (signal: AbortSignal) => Promise<SseStream<V2Event>>;
  onEvent: (event: ChatEvent) => void;
  /** Connection state changes (status bar, UI). */
  onState?: (state: EventStreamState, detail?: string) => void;
  /**
   * Server event type that toChatEvent ignores (diagnostic logging: shows
   * which event types the server sends that the UI does not know).
   */
  onUnmapped?: (type: string) => void;
  /** Wait between reconnect attempts; injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Backoff bounds, default 3s to 30s (as in the SDK). */
  minDelayMs?: number;
  maxDelayMs?: number;
  /** Locale for localized event messages (default German). */
  locale?: Locale;
}

const DEFAULT_MIN_DELAY = 3000;
const DEFAULT_MAX_DELAY = 30000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describeError(err: unknown): string | undefined {
  if (err instanceof Error && err.message.length > 0) return err.message;
  if (typeof err === "string" && err.length > 0) return err;
  return undefined;
}

export class EventStreamService {
  private readonly subscribe: (signal: AbortSignal) => Promise<SseStream<V2Event>>;
  private readonly onEvent: (event: ChatEvent) => void;
  private readonly onState?: (state: EventStreamState, detail?: string) => void;
  private readonly onUnmapped?: (type: string) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly locale: Locale;

  private running = false;
  private stopped = true;
  private controller: AbortController | null = null;
  private currentState: EventStreamState = "stopped";

  constructor(options: EventStreamOptions) {
    this.subscribe = options.subscribe;
    this.onEvent = options.onEvent;
    this.onState = options.onState;
    this.onUnmapped = options.onUnmapped;
    this.sleep = options.sleep ?? defaultSleep;
    this.minDelayMs = options.minDelayMs ?? DEFAULT_MIN_DELAY;
    this.maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY;
    this.locale = options.locale ?? "de";
  }

  /** Current state (for tests and the status bar). */
  get state(): EventStreamState {
    return this.currentState;
  }

  /** Starts the stream (no-op if already running). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    void this.loop();
  }

  /** Stops the stream for good; start() may be called again. */
  stop(): void {
    if (!this.running) return;
    this.stopped = true;
    this.running = false;
    this.controller?.abort();
    this.setState("stopped");
  }

  private async loop(): Promise<void> {
    let delay = this.minDelayMs;
    try {
      for (;;) {
        if (this.stopped) return;
        this.setState("connecting");
        const controller = new AbortController();
        this.controller = controller;
        let failDetail: string | undefined;
        try {
          const result = await this.subscribe(controller.signal);
          if (this.stopped) return;
          this.setState("open");
          let gotEvent = false;
          for await (const raw of result.stream) {
            gotEvent = true;
            this.handleRaw(raw);
            if (this.stopped) break;
          }
          if (gotEvent) delay = this.minDelayMs;
        } catch (err) {
          failDetail = describeError(err);
        }
        if (this.stopped) return;
        this.setState("reconnecting", failDetail);
        await this.sleep(delay);
        delay = Math.min(delay * 2, this.maxDelayMs);
      }
    } finally {
      this.controller = null;
      this.stopped = true;
      this.setState("stopped");
    }
  }

  private handleRaw(raw: V2Event): void {
    try {
      const ev = toChatEvent(raw, this.locale);
      if (ev) {
        this.onEvent(ev);
        return;
      }
      // Unknown / deliberately ignored event type: log once per type in the
      // diagnostics so missing UI support is visible.
      if (typeof raw.type === "string" && raw.type.length > 0) {
        this.onUnmapped?.(raw.type);
      }
    } catch {
      // A single malformed event must not end the stream.
    }
  }

  private setState(state: EventStreamState, detail?: string): void {
    if (this.currentState === state) return;
    this.currentState = state;
    try {
      this.onState?.(state, detail);
    } catch {
      // A callback error must not disrupt stream management.
    }
  }
}
