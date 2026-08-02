/**
 * wire.ts — the BitWire transport seam. Design §3.3, §5.6.
 *
 * This file has NO `ns` import and names no ns identifier. That is enforced by
 * `tools/assert-emit.mjs`'s single-ns-door grep, and it is the single highest-value structural
 * decision in the design: because `Wire` is an interface, the entire dispatcher — auth, queue,
 * subscriptions, cancel, backpressure — is exercised off-game against a fake socket. Without the
 * seam, the vitest setup buys nothing.
 *
 * WHY THE SCRIPT DIALS OUT. Browsers cannot listen on a port, so the in-game side is a WebSocket
 * *client* with exactly one peer. That means the script owns reconnect on the game side and the
 * peer owns it on theirs.
 *
 * `new WebSocket(url)` IS USED BARE. No eval dodge, and this was verified against the checkout
 * rather than assumed: the analyzer's entire special-identifier list is `document` and `window`
 * (`c:/git/bitburner/src/Script/RamCalculations.ts:184-191`, charging
 * `RamCostConstants.Dom = 25` each), and `WebSocket` appears nowhere in `RamCostGenerator.ts` and
 * is not a key in the `RamCosts` tree. It costs 0 GB — the same reasoning that lets
 * `otlpClient.ts:447` call bare `fetch` for free. Eval-dodging it would be cargo-culting and would
 * throw away the TypeScript types for nothing.
 *
 * RECONNECT DIVERGES FROM THE GAME'S OWN RFA, TWICE, DELIBERATELY:
 *   - RFA retries on a FIXED delay forever with no backoff (`Remote.ts:94-104`). Against a relay
 *     that is a reconnect storm. We use `min(baseMs * 2^n, capMs)` with +/-25% jitter.
 *   - RFA resets `autoConnectAttempt` on any successful connect (`:101`), so a flapping socket
 *     never escalates its delay. Here the attempt counter resets only once a connection has been
 *     up for `stableMs` AND the dispatcher has reported a completed handshake, because an
 *     unauthenticated socket that stays open for ten seconds is not a healthy connection.
 *
 * Worth stealing from RFA, and stolen: the `intentionallyClosed` flag (`Remote.ts:35`, `:80-82`)
 * so a deliberate teardown does not trigger a reconnect, and cancelling pending retry timers on
 * teardown (`:31-32`) — but per-instance, not RFA's module-level `Set`.
 *
 * Not runnable. Constructed by `src/remote-api.ts`, consumed by `remoteApi/lib/dispatch`.
 */

/**
 * The transport, as the dispatcher sees it. Four of these five members are the design's §3.3
 * interface verbatim.
 *
 * DIVERGENCE, REPORTED NOT SILENT: `noteHandshake()` is a fifth member the design does not list.
 * It has to exist somewhere. §5.6 requires the backoff attempt counter to reset only after a
 * connection "has stayed up for `stableMs` AND completed a handshake", and `wire.ts` owns the
 * backoff while `dispatch.ts` owns the handshake — so the fact has to cross the seam, and this is
 * the narrowest way to carry it. See the note in `dialPeer`.
 */
export interface Wire {
  /** Fire-and-forget. A frame handed over while the socket is down is dropped, never thrown. */
  send(frame: string): void;
  /** `socket.bufferedAmount` — the ONLY outbound backpressure signal a browser exposes. */
  pendingBytes(): number;
  /**
   * Close THIS connection at the protocol level and let the reconnect loop dial again.
   *
   * SPLIT FROM `shutdown` DELIBERATELY, and the split is load-bearing. §5.5/§5.6 specify 4408
   * (handshake deadline), 4409 (buffer ceiling) and 4410 (peer unresponsive) as ENTERING BACKOFF —
   * and 4410 is the one the keepalive exists to produce, because a browser cannot see ping/pong
   * control frames, so a half-open socket leaves `readyState === 1` and `onclose` never fires. With
   * only `shutdown` available, the sole remedy for a half-open socket permanently disabled the
   * reconnect it was meant to trigger: the mechanism defeated its own purpose. 4401 and 4413 go
   * through here too — a token fixed on the peer side, or a peer that stops sending megabyte
   * frames, then recovers without the player restarting the script, and the escalating backoff
   * bounds the cost of a peer that never corrects itself.
   */
  close(code: number, reason: string): void;
  /**
   * Deliberate teardown — `ns.atExit` and the superseded-singleton path, and NOTHING ELSE.
   * Suppresses reconnect permanently and cancels any pending retry timer.
   */
  shutdown(code: number, reason: string): void;
  /** True only while the socket is genuinely OPEN. */
  readonly isUp: boolean;
  /** Dispatcher -> wire: this connection authenticated. Feeds the attempt-counter reset rule. */
  noteHandshake(): void;
}

/** Wire -> dispatcher. All three fire on the SAME running script and the SAME Dispatcher. */
export interface WireEvents {
  /** A socket opened. The dispatcher re-arms the handshake here and speaks first. */
  onUp(): void;
  /** One inbound text frame. */
  onFrame(raw: string): void;
  /** The socket closed. `deliberate` is true only for a local `shutdown()`. */
  onDown(code: number, reason: string, deliberate: boolean): void;
}

/**
 * The minimum of the browser `WebSocket` surface this module uses.
 *
 * It exists so tests can supply a fake without a DOM, and it is intentionally structural rather
 * than `instanceof`-based: scripts load as blob modules via dynamic `import()`
 * (`NetscriptJSEvaluator.ts:186-197`), so cross-realm class identity is never guaranteed.
 */
export interface SocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

/** `WebSocket.OPEN`. Named rather than referenced so this module needs no DOM lib at runtime. */
export const SOCKET_OPEN = 1;

/** Tunables. Every default is the design's §5.6 number. */
export interface WireOptions {
  /** First retry delay, doubled per consecutive attempt. */
  baseMs: number;
  /** Ceiling for the doubled delay, before jitter. */
  capMs: number;
  /** Fraction of the delay applied as symmetric jitter. 0.25 == +/-25%. */
  jitter: number;
  /** Uptime after which a connection is *eligible* to reset the attempt counter. */
  stableMs: number;
  /** Injected for tests. Must return [0, 1). */
  random: () => number;
  /** Injected for tests. Defaults to bare `new WebSocket(url)`. */
  open: (url: string) => SocketLike;
}

export const DEFAULT_WIRE_OPTIONS: Readonly<Omit<WireOptions, "open">> = Object.freeze({
  baseMs: 1000,
  capMs: 60_000,
  jitter: 0.25,
  stableMs: 10_000,
  random: Math.random,
});

/**
 * `min(baseMs * 2^attempt, capMs)`, then symmetric jitter.
 *
 * `attempt` is the count of consecutive connections that have already failed, so the FIRST retry
 * is `attempt === 0` and lands at `baseMs` +/- jitter. Exported because the progression and the
 * jitter bounds are the two things worth asserting directly, and going through a socket to test
 * arithmetic would prove less.
 */
export function backoffDelay(attempt: number, opts: Pick<WireOptions, "baseMs" | "capMs" | "jitter" | "random">): number {
  const n = attempt < 0 ? 0 : attempt;
  // 2^n overflows to Infinity long before it matters; Math.min collapses it to capMs either way.
  const base = Math.min(opts.baseMs * Math.pow(2, n), opts.capMs);
  const spread = base * opts.jitter;
  const delay = base - spread + opts.random() * spread * 2;
  return Math.max(0, Math.round(delay));
}

/** Default socket factory. The bare `WebSocket` reference is the whole point — see the header. */
function openBrowserSocket(url: string): SocketLike {
  return new WebSocket(url) as unknown as SocketLike;
}

/**
 * A `Wire` over a real browser `WebSocket`, owning its own reconnect loop.
 *
 * Every timer it starts is held per-instance and cleared on teardown, so a killed script cannot
 * leave a retry pending — `stopAndCleanUpWorkerScript` (`killWorkerScript.ts:56-84`) clears
 * nothing on our behalf.
 */
class WebSocketWire implements Wire {
  private readonly url: string;
  private readonly events: WireEvents;
  private readonly opts: WireOptions;

  private socket: SocketLike | null = null;
  /** Consecutive connections that ended without proving themselves healthy. */
  private attempts = 0;
  /** Set once the current connection has been open for `stableMs`. */
  private stable = false;
  /** Set once the dispatcher reports an authenticated handshake on the current connection. */
  private shook = false;
  private intentionallyClosed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(url: string, events: WireEvents, opts: WireOptions) {
    this.url = url;
    this.events = events;
    this.opts = opts;
    this.connect();
  }

  get isUp(): boolean {
    return this.socket !== null && this.socket.readyState === SOCKET_OPEN;
  }

  send(frame: string): void {
    const s = this.socket;
    if (s === null || s.readyState !== SOCKET_OPEN) return;
    try {
      s.send(frame);
    } catch {
      // A send into a socket that died between the readyState check and here is not worth killing
      // the caller over. The close event is already on its way and will drive the reset.
    }
  }

  pendingBytes(): number {
    const s = this.socket;
    if (s === null) return 0;
    const n = s.bufferedAmount;
    return typeof n === "number" && Number.isFinite(n) ? n : 0;
  }

  noteHandshake(): void {
    this.shook = true;
    this.maybeResetAttempts();
  }

  close(code: number, reason: string): void {
    // `intentionallyClosed` is deliberately NOT set. The socket's own `onclose` reports `onDown`
    // with `deliberate: false`, increments `attempts`, and schedules the retry — which is exactly
    // what §5.5/§5.6 require of 4408/4409/4410. See the interface note.
    const s = this.socket;
    if (s === null) return;
    try {
      s.close(code, reason);
    } catch {
      // Already closing or closed. The close handler still runs and still drives the reconnect.
    }
  }

  shutdown(code: number, reason: string): void {
    this.intentionallyClosed = true;
    this.clearTimers();
    const s = this.socket;
    if (s === null) return;
    try {
      s.close(code, reason);
    } catch {
      // Already closing or closed. The close handler still runs and still reports onDown.
    }
  }

  // -------------------------------------------------------------------------------------------

  private connect(): void {
    this.stable = false;
    this.shook = false;

    let s: SocketLike;
    try {
      s = this.opts.open(this.url);
    } catch (e) {
      // A malformed URL or a blocked mixed-content upgrade throws synchronously from the
      // constructor. That is a failed attempt like any other, so it must feed the backoff rather
      // than escaping into whatever called us.
      //
      // `attempts++` IS THE POINT, and it mirrors the `onclose` path below. Without it every retry
      // re-enters this same throw with `attempts` still 0, `backoffDelay(-1)` clamps to `baseMs`,
      // and a mistyped scheme retries at a FIXED 1000ms forever — which is precisely the RFA
      // behaviour this file's header says it diverges from.
      this.socket = null;
      this.attempts++;
      this.reportDown(1006, `dial failed: ${String(e)}`, false);
      this.scheduleReconnect();
      return;
    }

    this.socket = s;
    s.onopen = () => {
      if (this.socket !== s) return;
      this.stableTimer = setTimeout(() => {
        this.stableTimer = null;
        if (this.socket !== s) return;
        this.stable = true;
        this.maybeResetAttempts();
      }, this.opts.stableMs);
      this.events.onUp();
    };
    s.onmessage = (ev) => {
      if (this.socket !== s) return;
      this.events.onFrame(typeof ev.data === "string" ? ev.data : String(ev.data));
    };
    s.onerror = () => {
      // Deliberately empty. A browser WebSocket always follows `error` with `close`, and the error
      // event carries no detail a page script can read, so handling it separately would only give
      // us two paths into the same reset.
    };
    s.onclose = (ev) => {
      if (this.socket !== s) return;
      this.socket = null;
      this.clearStableTimer();
      const deliberate = this.intentionallyClosed;
      if (!deliberate) this.attempts++;
      this.reportDown(ev.code, ev.reason, deliberate);
      if (!deliberate) this.scheduleReconnect();
    };
  }

  /**
   * `events.onDown` behind a try/catch, because this runs inside a browser socket event.
   *
   * The dispatcher's `onDown` does ns work, and `checkEnvFlags` (`NetscriptHelpers.tsx:445-462`)
   * does not throw catchably — it calls `killWorkerScript(ws)` and then throws `ScriptDeath` out of
   * whatever called it. A throw escaping here would abandon `scheduleReconnect()` below, so a
   * single bad teardown would take the reconnect loop with it. The script may already be dead by
   * then; the retry timer must still be armed.
   */
  private reportDown(code: number, reason: string, deliberate: boolean): void {
    try {
      this.events.onDown(code, reason, deliberate);
    } catch {
      // Nothing useful to do from inside a socket event, and no logger here by design — this file
      // names no `ns` and takes no logger, which is what keeps the transport seam testable.
    }
  }

  /**
   * The RFA divergence, in one method. Both conditions are required: uptime alone is what lets a
   * socket that opens and never authenticates flap forever at `baseMs`.
   */
  private maybeResetAttempts(): void {
    if (this.stable && this.shook) this.attempts = 0;
  }

  private scheduleReconnect(): void {
    if (this.intentionallyClosed || this.retryTimer !== null) return;
    // `attempts` was already incremented for the connection that just died, so the first retry
    // after one failure uses attempt 0 and lands at baseMs.
    const delay = backoffDelay(this.attempts - 1, this.opts);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.intentionallyClosed) return;
      this.connect();
    }, delay);
  }

  private clearStableTimer(): void {
    if (this.stableTimer !== null) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearStableTimer();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}

/**
 * Dial the one peer and start the reconnect loop. Returns immediately; `events.onUp` fires when
 * the socket actually opens.
 *
 * The default port is **12526**. `filesync.json` uses 12525 — sharing it would make BitWire and
 * the file sync fight over the same listener.
 *
 * `ws://` vs `wss://` is the caller's choice and mirrors `Settings.UseWssForRemoteFileApi`: the
 * Electron build loads over `file://` and is fine with `ws://localhost`, while the hosted
 * `https://` build hits Chromium's mixed-content rule and REQUIRES `wss://`.
 */
export function dialPeer(url: string, events: WireEvents, opts: Partial<WireOptions> = {}): Wire {
  return new WebSocketWire(url, events, {
    ...DEFAULT_WIRE_OPTIONS,
    open: openBrowserSocket,
    ...opts,
  });
}
