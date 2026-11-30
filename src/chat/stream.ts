/**
 * EventStreamService: hält den globalen SSE-Eventstrom des Servers offen
 * und liefert daraus enge ChatEvents.
 *
 * Das SDK reconnectet bereits kurzzeitige Aussetzer intern (Last-Event-ID,
 * Backoff 3s bis 30s); die äußere Schleife hier ist die Sicherheitsstufe
 * darüber: wenn der Generator endet oder die Verbindung selbst fehlschlägt,
 * wird von vorne mit neuem Fetch reconnectet (Backoff 3s bis 30s).
 * Der Backoff wird nur zurückgesetzt, wenn der offene Stream mindestens
 * ein Event geliefert hat – ein Server, der sofort wieder trennt, darf
 * nicht endlos im Mindestabstand erneut anlaufen.
 */
import type { V2Event } from "@opencode-ai/sdk/v2/types";
import type { Locale } from "../i18n";
import type { ChatEvent } from "./chatEvent";
import { toChatEvent } from "./chatEvent";

/** Strukturell kompatible Form von `ServerSentEventsResult<V2EventSubscribeResponses>`. */
export interface SseStream<T> {
  stream: AsyncGenerator<T, void, unknown>;
}

export type EventStreamState = "connecting" | "open" | "reconnecting" | "stopped";

export interface EventStreamOptions {
  /**
   * Öffnet den SSE-Stream; muss den AbortSignal einhalten.
   * Typisch: `(signal) => client.v2.event.subscribe({ signal })`.
   */
  subscribe: (signal: AbortSignal) => Promise<SseStream<V2Event>>;
  /** Jedes relevante Event (bereits auf ChatEvents reduziert). */
  onEvent: (event: ChatEvent) => void;
  /** Verbindungszustandswechsel (Statusleiste, UI). */
  onState?: (state: EventStreamState, detail?: string) => void;
  /**
   * Server-Event-Typ, den toChatEvent bewusst ignoriert (Diagnose-Logging:
   * zeigt, welche Event-Typen der Server sendet, die die UI nicht kennt).
   */
  onUnmapped?: (type: string) => void;
  /** Wartezeit zwischen Reconnect-Versuchen; injizierbar für Tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Backoff-Grenzen, Standard 3s bis 30s (wie SDK-intern). */
  minDelayMs?: number;
  maxDelayMs?: number;
  /** Locale für die lokalisierten Event-Meldungen (Default Deutsch). */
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

  /** Aktuelle Zustandsanzeige (für Tests und Statusleiste). */
  get state(): EventStreamState {
    return this.currentState;
  }

  /** Startet den Stream (kein zweiter Start, wenn bereits aktiv). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    void this.loop();
  }

  /** Stoppt den Stream endgültig; ein erneuter start() ist möglich. */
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
      // Unbekannter / bewusst ignoriertener Event-Typ: einmal pro Typ in die
      // Diagnose-Logs, damit fehlende UI-Unterstützung erkennbar ist.
      if (typeof raw.type === "string" && raw.type.length > 0) {
        this.onUnmapped?.(raw.type);
      }
    } catch {
      // Ein fehlerhaftes Einzel-Event darf den Stream nicht beenden.
    }
  }

  private setState(state: EventStreamState, detail?: string): void {
    if (this.currentState === state) return;
    this.currentState = state;
    try {
      this.onState?.(state, detail);
    } catch {
      // Ein Fehler im Callback darf das Stream-Management nicht stören.
    }
  }
}
