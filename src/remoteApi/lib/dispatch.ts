/**
 * dispatch.ts — the BitWire engine. Design §3.3, §4.4-4.9, and all of §5.
 *
 * THIS IS THE ONLY MODULE IN THE PROJECT THAT NAMES `ns` FOR DISPATCH. `ratchet.ts` is the only
 * other file under `src/remoteApi/lib/` permitted to name it at all, and
 * `tools/assert-emit.mjs` greps for violations of that rule. Everything else gets `ns` injected or
 * does not see it. Greppable beats clever.
 *
 * COMPUTED ACCESS ONLY. Not one member expression like `ns.exec(...)` appears here. The static
 * analyzer walks `MemberExpression.property` unconditionally and `addRef`s the bare name for
 * builtin matching (`RamCalculations.ts:436-440`), so `ns["exec"]` is invisible to it while
 * `ns.exec` costs 1.3 GB. The `ramOverride` token in `remote-api.ts` short-circuits the walk
 * entirely and makes this moot for the shipped graph, but the rule stands so this module stays
 * safe if a non-overridden script ever imports it.
 *
 * THE ONE INVARIANT EVERYTHING ELSE SERVES: exactly one response per request carrying an id, on
 * every path, including malformed JSON and a throwing handler. The game's own RFA has three
 * peer-hanging bugs here — unguarded `JSON.parse` (`Remote.ts:120`), unguarded handler call
 * (`:127`), and `void response.then(...)` with no `.catch` (`:129`). A relay amplifies each of
 * them across every multiplexed client, so none is mirrored.
 *
 * THE SECOND INVARIANT: exactly one path to `ns`, drained by one runner. `checkEnvFlags`
 * (`NetscriptHelpers.tsx:445-462`) does not throw a catchable error on a concurrent ns call — it
 * calls `killWorkerScript(ws)`. One concurrent call takes out the socket, every subscription, and
 * every in-flight request, uncatchably. So `onFrame` NEVER touches `ns` and NEVER awaits `ns`; it
 * is precisely length check -> rate bucket -> decode -> auth routing -> policy -> depth check ->
 * enqueue -> return. It is *not* fully synchronous — the `crypto.subtle` HMAC verify is async —
 * but it is synchronous WITH RESPECT TO `ns`, which is the invariant that matters.
 *
 * WHY THE QUEUE IS AN EXPLICIT ARRAY AND NOT A PROMISE CHAIN (§5.1). A `chain.then(go, go)` has no
 * removable entries, no handle, and nothing to inspect. Three things break: `cancel`'s
 * `state:"dropped"` becomes unreachable, a queued tick for a replaced subscription cannot be
 * discarded, and timer work shares one undifferentiated depth counter with RPC work. An array
 * fixes all three for the price of a `while` loop. `drain` also catches every job's rejection
 * INSIDE the loop, so one failing job can never poison the runner — that is the bug this repo
 * already ships at `otlpClient.ts:338-342`, and it has a named regression test.
 *
 * TWO QUEUE BUDGETS, NOT ONE. RPC jobs draw on `maxQueue` (64); timer jobs — ticks, the liveness
 * sweep, the reply-port drain — draw on `maxTimerQueue` (8). With one shared budget, a minutes-long
 * `allowBlocking` weaken means `onTimer` keeps enqueueing while the chain is occupied, the queue
 * saturates with stale timer jobs within seconds, and every inbound RPC after that gets -32004 —
 * INCLUDING the `cancel` the peer sends to get out of the situation.
 *
 * Not runnable. Constructed by `src/remote-api.ts`.
 */
import { NS } from "../../../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { Code, decode, fail, notify, ok, type Decoded, type RpcId } from "remoteApi/lib/protocol";
import { blockingPaths, unboundedPaths, unreachablePaths } from "remoteApi/lib/paths";
import { allowAll, type Policy } from "remoteApi/lib/policy";
import { isSerializeError, serialize, type Serialized } from "remoteApi/lib/serialize";
import { reserve } from "remoteApi/lib/ratchet";
import type { Wire } from "remoteApi/lib/wire";

type Rec = Record<string, unknown>;
type AnyFn = (...args: unknown[]) => unknown;

/**
 * Every protocol version this build can speak, highest-preferred first.
 *
 * A LIST, NOT A SCALAR, and this is the one field that cannot be fixed additively later — fixing
 * it *is* a breaking change to the frame that negotiates breaking changes. A scalar announcement
 * would leave a future script supporting both v1 and v2 with no way to say so. It costs one array
 * literal now (§4.2).
 */
export const PROTOCOLS: readonly number[] = Object.freeze([1]);

/** Advertised in `hello.result.features`. Additive; a new id lands with no version bump. */
const FEATURES: ReadonlyArray<{ id: string; version: number }> = Object.freeze([
  { id: "ns.call", version: 1 },
  { id: "ns.get", version: 1 },
  { id: "ns.every", version: 1 },
  { id: "cancel", version: 1 },
  { id: "detach", version: 1 },
  { id: "keepalive", version: 1 },
]);

/** `ns.readPort` on an empty port (`NetScriptDefinitions.d.ts:8847`). */
const EMPTY_PORT = "NULL PORT DATA";

/** Resolution of a losing `Promise.race`. A unique symbol, so no ns return can ever collide. */
const TIMED_OUT: unique symbol = Symbol("bitwire.timed-out");

export type AuthState = "unauthenticated" | "verifying" | "authenticated";

/**
 * The §3.3 option block. Every published limit below is ENFORCED — publishing an unenforced
 * ceiling is worse than publishing nothing, because a relay shapes traffic to a number the server
 * ignores.
 *
 * Three fields the design's listing implies but does not name are added and flagged as such:
 * `handshakeDeadlineMs` (the `deadlineMs` in `session.ready`, §4.4), `detachedTimeoutMs` (the
 * detached default in the §4.5 params table), and `impl` (the `session.ready` string).
 */
export interface DispatchOptions {
  /** Shared secret proven over the wire via HMAC. Never sent. */
  token: string;
  /** Injected allow/deny seam. Ships `allowAll`; see policy.ts. */
  policy: Policy;
  /** Hard ceiling handed to the ratchet. */
  ramCap: number;
  /** RPC queue depth. */
  maxQueue: number;
  /** Separate timer-job budget, so timer work can never starve `cancel`. */
  maxTimerQueue: number;
  maxSubs: number;
  /** Concurrent detached workers. */
  maxPending: number;
  /** Floor for `ns.every` intervalMs. Below it is CLAMPED, not rejected. */
  minIntervalMs: number;
  /** `pendingBytes` above which subscription ticks are dropped. */
  maxBuffered: number;
  /** `pendingBytes` above which the socket is CLOSED (4409). */
  hardBuffered: number;
  /** Outbound refusal ceiling. */
  maxFrameBytes: number;
  /** Inbound refusal ceiling, checked on `raw.length` BEFORE `JSON.parse`. */
  maxInboundFrameBytes: number;
  /** Token-bucket refill rate. */
  maxInboundPerSec: number;
  /** Default deadline for inline ns calls. */
  inlineTimeoutMs: number;
  /** Default deadline for detached ns calls. ADDED: §4.5's params table names 300000. */
  detachedTimeoutMs: number;
  /** `session.ping` period. */
  keepaliveMs: number;
  /** No inbound frame within this -> shutdown 4410. */
  keepaliveTimeoutMs: number;
  /** ADDED: the `deadlineMs` advertised in `session.ready` (§4.4 shows 5000). */
  handshakeDeadlineMs: number;
  /** ADDED: the `impl` string in `session.ready`. */
  impl: string;
  workerScript: string;
  /** `PortType.REMOTE_API_REPLY`. */
  replyPort: number;
  tickMs: number;
}

export const DEFAULT_DISPATCH_OPTIONS: Readonly<Omit<DispatchOptions, "token" | "replyPort">> = Object.freeze({
  policy: allowAll,
  ramCap: 1024,
  maxQueue: 64,
  maxTimerQueue: 8,
  maxSubs: 16,
  maxPending: 8,
  minIntervalMs: 100,
  maxBuffered: 4_000_000,
  hardBuffered: 32_000_000,
  maxFrameBytes: 8_388_608,
  maxInboundFrameBytes: 1_048_576,
  maxInboundPerSec: 200,
  inlineTimeoutMs: 30_000,
  detachedTimeoutMs: 300_000,
  keepaliveMs: 15_000,
  keepaliveTimeoutMs: 45_000,
  handshakeDeadlineMs: 5_000,
  impl: "bitwire/0.1.0",
  workerScript: "remoteApi/remote-worker.js",
  tickMs: 100,
});

/** Fill the defaults around the two fields that have no sensible default. */
export function withDefaults(opts: Partial<DispatchOptions> & { token: string; replyPort: number }): DispatchOptions {
  return { ...DEFAULT_DISPATCH_OPTIONS, ...opts };
}

/**
 * One unit of ns work. `kind` picks the budget; `cancelled` is what makes `dropped` reachable.
 *
 * `gen` IS THE SESSION STAMP, and it is what stops a job outliving the connection that asked for
 * it (§5.1 names the field; the first implementation dropped it). `onDown` clears `authState`,
 * `subs` and `pending` but CANNOT clear the queue — a `cancel` reply and the orphan-kill job still
 * have to run — so without a stamp a job enqueued on a dead socket runs after the reconnect and
 * writes its response onto the NEW session. That is two responses for one id when the fresh peer
 * reuses the id (clients legitimately restart their counters), and an ns result delivered to a peer
 * that has not completed `hello` when it does not.
 *
 * `null` means session-independent: internal maintenance that must run regardless of what the
 * connection does next (the orphan kill, a cancel's `ns.kill`) and timer work that already carries
 * its own identity guard (`runTick`'s `subs.get(subId) !== ticket.sub`) or whose `*Queued` latch
 * would wedge permanently if the job were silently skipped (`drain`, `sweep`).
 */
interface QueueEntry {
  id: RpcId | null;
  gen: number | null;
  kind: "rpc" | "tick" | "sweep" | "drain";
  cancelled: boolean;
  job: () => Promise<void>;
}

interface CallSpec {
  path: string;
  args: unknown[];
}

/** Connection-scoped subscription state. Cleared wholesale on `onDown`. */
interface SubState {
  calls: CallSpec[];
  intervalMs: number;
  dedupe: boolean;
  /** Per-`(sub, index)` last emitted encoding. `null` until the first emission. */
  lastSerialized: string[] | null;
  seq: number;
  gen: number;
  dedupSkips: number;
  dropSkips: number;
  stallSkips: number;
  nextDue: number;
  /** At most one tick job per sub may be queued or running. This is the flag that enforces it. */
  tickQueued: boolean;
}

/** Counters and identity captured at the moment a tick was SCHEDULED. See `scheduleTicks`. */
interface TickTicket {
  sub: SubState;
  subId: string;
  gen: number;
  seq: number;
  dedup: number;
  dropped: number;
  stalled: number;
}

type PendingEntry =
  | { kind: "inline"; deadline: number }
  | { kind: "detached"; pid: number; deadline: number };

/** Identity facts that cannot change for the life of the script, read once in the constructor. */
interface Identity {
  pid: number;
  host: string;
  script: string;
  bitnode: number;
  namespaces: string[];
}

export class Dispatcher {
  private readonly ns: NS;
  private readonly wire: Wire;
  private readonly log: ILogger;
  private readonly opts: DispatchOptions;
  private readonly identity: Identity;
  /** `["hmac-sha256"]` or `["plain"]`. Never both — see `detectAuthMethods`. */
  private readonly authMethods: readonly string[];

  private queue: QueueEntry[] = [];
  private running: QueueEntry | null = null;
  private draining = false;

  private subs = new Map<string, SubState>();
  private pending = new Map<RpcId, PendingEntry>();

  private authState: AuthState = "unauthenticated";
  private holdQueue: string[] = [];
  private nonce = "";
  /**
   * Bumped on every `onUp`/`onDown`. An async verify that resolves against a stale generation is
   * discarded — without it, a socket that dropped mid-handshake could authenticate the NEXT one.
   */
  private sessionGen = 0;

  private bucket = { tokens: 0, lastRefillMs: 0 };
  private lastPongMs = 0;
  private lastInboundMs = 0;
  private lastPingMs = 0;
  /** Absolute deadline for the whole handshake, or 0 when not armed. Checked in `onTimer`. */
  private handshakeDeadlineAt = 0;

  private drainQueued = false;
  private sweepQueued = false;
  private stopped = false;

  constructor(ns: NS, wire: Wire, log: ILogger, opts: DispatchOptions) {
    this.ns = ns;
    this.wire = wire;
    this.log = log;
    this.opts = opts;
    this.identity = readIdentity(ns);
    this.authMethods = detectAuthMethods();
    if (this.authMethods[0] === "plain") {
      this.log.log(
        "crypto.subtle is unavailable, so only `plain` auth can be offered — the token will cross " +
          "the wire in cleartext. Serve the game over https:// or file:// to get hmac-sha256.",
        LogLevel.WARNING,
      );
    }
  }

  // ===========================================================================================
  // lifecycle
  // ===========================================================================================

  /**
   * A socket opened. Re-arm the handshake and speak first — the script sends `session.ready`
   * unprompted, which is the hole RFA leaves open (`Remote.ts:63-72` only fires a toast).
   *
   * SYNCHRONOUS, and it touches no `ns`.
   */
  onUp(): void {
    this.sessionGen++;
    this.authState = "unauthenticated";
    this.holdQueue = [];
    this.nonce = randomHex(12);

    const t = now();
    this.bucket = { tokens: this.opts.maxInboundPerSec, lastRefillMs: t };
    this.lastInboundMs = t;
    this.lastPongMs = t;
    this.lastPingMs = t;
    this.handshakeDeadlineAt = t + this.opts.handshakeDeadlineMs;

    this.sendFrame(
      notify("session.ready", {
        protocols: PROTOCOLS,
        impl: this.opts.impl,
        auth: this.authMethods,
        nonce: this.nonce,
        deadlineMs: this.opts.handshakeDeadlineMs,
      }),
    );
  }

  /**
   * The socket closed. GETTING THIS WRONG IS A SECURITY BUG, so the order is fixed and stated.
   *
   * The Dispatcher instance is reused across reconnects on the same running script, so leaving
   * `authState` alone would hand the NEXT socket a pre-authenticated session and bypass the token
   * check for the rest of the script's life. §4.4's "any method before `hello` is -32001" is a
   * startup rule; this is what makes it a per-connection one.
   */
  onDown(code: number, reason: string, deliberate: boolean): void {
    this.sessionGen++;

    // 1. Security first, unconditionally.
    this.authState = "unauthenticated";
    this.holdQueue = [];
    this.handshakeDeadlineAt = 0;

    // 2. Subscriptions are connection-scoped. Queued tick jobs die on the runner's identity check.
    //    The peer replays its `ns.every` frames after the next handshake — §4.7's replacement rule
    //    is exactly what makes that a blind replay.
    this.subs.clear();

    // 3. Detached workers are REAL PROCESSES holding real home RAM and writing to a shared port.
    //    Dropping `pending` while leaving them running leaks both and leaves the port accumulating
    //    frames matching no id — at `MaxPortCapacity` 50 that eventually evicts LIVE results and
    //    surfaces as spurious -32007s. Kill them, then clear the port.
    const orphans: number[] = [];
    for (const e of this.pending.values()) if (e.kind === "detached") orphans.push(e.pid);
    this.pending.clear();

    // 4. THE LOG LINE GOES ON THE QUEUE TOO, and that is not tidiness. `ILogger.log` calls
    //    `ns.print`, and `checkEnvFlags` (`NetscriptHelpers.tsx:445-462`) runs on EVERY ns function
    //    regardless of RAM cost — `print` is 0 GB and still gated. `netscriptDelay` holds
    //    `ws.runningFn` for the WHOLE duration of a blocking call (`:466-478`), and `runInline`
    //    deliberately awaits blocking promises to completion. A socket dropping during a four-minute
    //    `allowBlocking` weaken would therefore run `ns.print` from the `onclose` callback, trip
    //    `checkEnvFlags`, and `killWorkerScript` the session — socket, reconnect loop and all —
    //    uncatchably. The queue runner is the one ns door, so the log waits its turn like everything
    //    else. `this.stopped` skips it entirely: after `shutdown()` the script is on its way out and
    //    `ws.stopFlag` makes any ns touch throw `ScriptDeath` out of the browser event handler.
    const msg = `socket down: ${code} ${reason}${deliberate ? " (deliberate)" : ""}`;
    if (!this.stopped) {
      this.enqueue(
        {
          id: null,
          // `gen: null` — session-independent maintenance. Killing a real process and clearing a
          // real port must happen whatever the connection does next, so this job is exempt from
          // `drainQueue`'s generation filter. `sessionGen` was already bumped above, so a stamped
          // job would be dropped by the very next `onUp`.
          gen: null,
          kind: "rpc",
          cancelled: false,
          job: async () => {
            for (const pid of orphans) this.reserveInternal("kill", () => this.api["kill"](pid));
            if (orphans.length > 0 || !deliberate) {
              this.tryNs(() => this.api["clearPort"](this.opts.replyPort));
            }
            this.tryNs(() => this.log.log(msg, LogLevel.INFO));
          },
        },
        true,
        true,
      );
    }
  }

  /**
   * Terminal teardown, for `ns.atExit`. NOT the same thing as `onDown`: this ends the script's
   * participation entirely rather than resetting for a reconnect.
   */
  shutdown(reason: string): void {
    this.stopped = true;
    this.handshakeDeadlineAt = 0;
    this.authState = "unauthenticated";
    this.subs.clear();
    this.queue = [];
    this.wire.shutdown(1000, reason);
  }

  /** Detached call ids whose fate is unknown, for `session.end.orphanedPending` (§4.10). */
  orphanedPending(): RpcId[] {
    const out: RpcId[] = [];
    for (const [id, e] of this.pending) if (e.kind === "detached") out.push(id);
    return out;
  }

  // ===========================================================================================
  // inbound
  // ===========================================================================================

  /**
   * One inbound frame. Never touches `ns`, never awaits `ns`, and never throws — a throw out of a
   * socket callback is a hung peer.
   */
  onFrame(raw: string): void {
    try {
      this.intake(raw);
    } catch (e) {
      this.log.log(`onFrame: ${String(e)}`, LogLevel.ERROR);
    }
  }

  private intake(raw: string): void {
    // Any inbound frame counts as liveness, not just `session.pong`.
    this.lastInboundMs = now();

    // 1. LENGTH, before JSON.parse. A string length test costs nothing and is the only defence a
    //    synchronous handler has against a megabyte of garbage.
    if (raw.length > this.opts.maxInboundFrameBytes) {
      const id = cheapId(raw);
      if (id !== null) {
        this.replyErr(id, Code.INVALID_REQUEST, "inbound frame too large", {
          bytes: raw.length,
          maxInboundFrameBytes: this.opts.maxInboundFrameBytes,
        });
      } else {
        this.wire.close(4413, "inbound frame too large");
      }
      return;
    }

    // 2. TOKEN BUCKET, still before JSON.parse. Because every rejected request must still produce
    //    a response (§4.1), a peer sending 10,000 frames would otherwise get 10,000 -32004s back —
    //    1:1 amplification straight into the buffer outbound backpressure exists to protect — plus
    //    10,000 `JSON.parse` calls in one socket-callback burst blocking the game's render loop.
    if (!this.takeToken()) {
      const id = cheapId(raw);
      const retryAfterMs = Math.ceil(1000 / Math.max(1, this.opts.maxInboundPerSec));
      this.sendFrame(
        fail(id, { code: Code.OVERLOADED, message: "inbound rate limit", data: { retryAfterMs } }),
      );
      return;
    }

    this.route(raw, decode(raw));
  }

  /** Auth-state routing. The three-state machine of §4.4, in one place. */
  private route(raw: string, d: Decoded): void {
    if (this.authState === "verifying") {
      // `crypto.subtle.importKey` and `.sign` both return Promises, so the auth flag CANNOT be set
      // synchronously inside onFrame. A client that legally pipelines `hello` and a request would
      // otherwise have its second frame rejected AND its socket closed while it was authenticating
      // correctly — intermittent, timing-dependent, and invisible to any client that happens to
      // await. So frames that arrive mid-verify are BUFFERED, not rejected.
      if (d.kind === "request" && d.method === "hello") {
        this.replyErr(d.id, Code.INVALID_REQUEST, "handshake already in progress");
        return; // socket stays up
      }
      if (this.holdQueue.length >= this.opts.maxQueue) {
        if (d.kind === "request") this.replyErr(d.id, Code.OVERLOADED, "handshake buffer full");
        return; // socket stays up
      }
      this.holdQueue.push(raw);
      return;
    }

    if (this.authState === "unauthenticated") {
      if (d.kind === "request" && d.method === "hello") {
        this.beginHello(d.id, d.params);
        return;
      }
      // Answer first, THEN close, so the peer's pending table drains rather than hanging.
      if (d.kind === "request") {
        this.replyErr(d.id, Code.UNAUTHORIZED, "authenticate with hello before any other method");
      } else if (d.kind === "bad" && d.id !== null) {
        this.sendFrame(fail(d.id, d.error));
      }
      this.wire.close(4401, "unauthorized");
      return;
    }

    // authenticated
    if (d.kind === "bad") {
      this.sendFrame(fail(d.id, d.error));
      return;
    }
    if (d.kind === "notify") {
      if (d.method === "session.pong") this.lastPongMs = now();
      return; // JSON-RPC 2.0 §4.1: a notification gets no reply, ever.
    }
    if (d.method === "hello") {
      this.replyErr(d.id, Code.INVALID_REQUEST, "already authenticated");
      return;
    }
    this.dispatch(d.id, d.method, d.params);
  }

  private dispatch(id: RpcId, method: string, params: Rec): void {
    switch (method) {
      case "ns.call":
        this.handleCall(id, params);
        return;
      case "ns.get":
        this.handleGet(id, params);
        return;
      case "ns.every":
        this.handleEvery(id, params);
        return;
      case "cancel":
        this.handleCancel(id, params);
        return;
      default:
        this.replyErr(id, Code.NO_METHOD, `unknown method: ${method}`, { method });
    }
  }

  // ===========================================================================================
  // auth
  // ===========================================================================================

  private beginHello(id: RpcId, params: Rec): void {
    this.authState = "verifying";
    const gen = this.sessionGen;
    // A bare promise inside the dispatcher. It does NOT go on the ns queue, and it touches no ns.
    void this.verify(id, params, gen);
  }

  private async verify(id: RpcId, params: Rec, gen: number): Promise<void> {
    let outcome: { ok: true } | { ok: false; code: number; message: string; data?: unknown };
    try {
      outcome = await this.checkProof(params);
    } catch (e) {
      outcome = { ok: false, code: Code.INTERNAL, message: `verify failed: ${String(e)}` };
    }

    // The socket went away (or was re-established) while we were verifying. Discard.
    if (gen !== this.sessionGen || this.authState !== "verifying") return;

    if (!outcome.ok) {
      this.authState = "unauthenticated";
      this.sendFrame(fail(id, { code: outcome.code, message: outcome.message, data: outcome.data }));
      // Every held frame carrying an id gets -32001 FIRST, so the peer's pending table drains
      // instead of waiting on responses that will never come.
      const held = this.holdQueue;
      this.holdQueue = [];
      for (const rawHeld of held) {
        const hd = decode(rawHeld);
        if (hd.kind === "request") this.replyErr(hd.id, Code.UNAUTHORIZED, "handshake failed");
      }
      this.wire.close(4401, "unauthorized");
      return;
    }

    this.authState = "authenticated";
    this.handshakeDeadlineAt = 0;
    this.lastPongMs = now();
    // Feeds wire.ts's attempt-counter reset rule: an unauthenticated socket that stays open for
    // ten seconds is not a healthy connection, so uptime alone must not reset the backoff.
    this.wire.noteHandshake();

    // The `hello` result reports live `ramUsage`, which is an ns read — so it goes on the queue
    // rather than being built here. The hold queue is drained INSIDE that job, which is what
    // guarantees the peer sees its `hello` result before any pipelined request's response.
    const queued = this.enqueue(
      {
        id,
        gen,
        kind: "rpc",
        cancelled: false,
        job: async () => {
          this.sendHelloResult(id);
          this.drainHoldQueue();
        },
      },
      true,
      true,
    );
    if (!queued) this.replyErr(id, Code.OVERLOADED, "queue full");
  }

  private async checkProof(
    params: Rec,
  ): Promise<{ ok: true } | { ok: false; code: number; message: string; data?: unknown }> {
    const protocol = params.protocol;
    if (typeof protocol !== "number" || !PROTOCOLS.includes(protocol)) {
      return {
        ok: false,
        code: Code.INVALID_REQUEST,
        message: "unsupported protocol selection",
        data: { protocols: PROTOCOLS },
      };
    }

    const auth = isRec(params.auth) ? params.auth : {};
    const method = auth.method;
    if (typeof method !== "string" || !this.authMethods.includes(method)) {
      return {
        ok: false,
        code: Code.UNAUTHORIZED,
        message: "unsupported auth method",
        data: { auth: this.authMethods },
      };
    }

    if (method === "plain") {
      // Only ever offered when crypto.subtle is absent, and never alongside hmac-sha256 — see
      // detectAuthMethods for why offering both would make "the token never crosses the wire in
      // cleartext" a client-side courtesy rather than a protocol property.
      return auth.token === this.opts.token
        ? { ok: true }
        : { ok: false, code: Code.UNAUTHORIZED, message: "bad token" };
    }

    const proof = auth.proof;
    if (typeof proof !== "string") {
      return { ok: false, code: Code.UNAUTHORIZED, message: "bad proof" };
    }
    const expected = await hmacHex(this.opts.token, this.nonce);
    return timingSafeEqual(proof.toLowerCase(), expected)
      ? { ok: true }
      : { ok: false, code: Code.UNAUTHORIZED, message: "bad proof" };
  }

  private sendHelloResult(id: RpcId): void {
    let allocatedGb = 0;
    this.tryNs(() => {
      allocatedGb = (this.api["self"]() as { ramUsage: number }).ramUsage;
    });

    this.replyOk(id, {
      protocol: PROTOCOLS[0],
      pid: this.identity.pid,
      host: this.identity.host,
      script: this.identity.script,
      ram: { mode: "ratchet", allocatedGb, capGb: this.opts.ramCap },
      bitnode: this.identity.bitnode,
      features: FEATURES,
      limits: {
        maxQueue: this.opts.maxQueue,
        maxTimerQueue: this.opts.maxTimerQueue,
        maxSubs: this.opts.maxSubs,
        maxPending: this.opts.maxPending,
        minIntervalMs: this.opts.minIntervalMs,
        tickMs: this.opts.tickMs,
        maxFrameBytes: this.opts.maxFrameBytes,
        maxInboundFrameBytes: this.opts.maxInboundFrameBytes,
        maxInboundPerSec: this.opts.maxInboundPerSec,
        maxBufferedBytes: this.opts.maxBuffered,
        inlineTimeoutMs: this.opts.inlineTimeoutMs,
        keepaliveMs: this.opts.keepaliveMs,
      },
      namespaces: this.identity.namespaces,
    });
  }

  private drainHoldQueue(): void {
    const held = this.holdQueue;
    this.holdQueue = [];
    // Arrival order, through the normal path. These frames already paid their rate-limit token and
    // passed the length check, so they re-enter at `route`, not at `intake`.
    for (const raw of held) this.route(raw, decode(raw));
  }

  // ===========================================================================================
  // ns.call / ns.get
  // ===========================================================================================

  private handleCall(id: RpcId, params: Rec): void {
    const path = params.path;
    if (typeof path !== "string" || path.length === 0) {
      this.replyErr(id, Code.BAD_PARAMS, "params.path must be a non-empty string");
      return;
    }
    const rawArgs = params.args === undefined ? [] : params.args;
    if (!Array.isArray(rawArgs)) {
      this.replyErr(id, Code.BAD_PARAMS, "params.args must be an array", { path });
      return;
    }
    const args = rawArgs as unknown[];

    // UNREACHABLE GUARD, before dispatch, for BOTH inline and detached. "Inline and detached
    // produce identical error codes for identical inputs" is normative (§4.5) and has a test.
    const use = unreachablePaths.get(path);
    if (use !== undefined) {
      this.replyErr(id, Code.UNREACHABLE, `${path} returns a value that cannot be expressed in JSON`, {
        path,
        use,
      });
      return;
    }

    const detach = params.detach === true;
    const allowBlocking = params.allowBlocking === true;
    const blocking = blockingPaths.has(path);
    const unbounded = unboundedPaths.has(path);

    // BLOCKING / UNBOUNDED GUARD — refused, not run. This lives in-game rather than SDK-only
    // precisely because a Python or Go client would otherwise send `ns.call weaken`, freeze the
    // shared channel for four minutes, and get no diagnostic at all. Behind a relay that is not
    // one client's problem, it is everyone's outage.
    if (!detach && !allowBlocking && (blocking || unbounded)) {
      this.replyErr(id, Code.WOULD_BLOCK, `${path} is a ${blocking ? "blocking" : "unbounded"} ns call and would stall the channel`, {
        path,
        reason: blocking ? "blocking" : "unbounded",
        hint: "pass detach:true, or allowBlocking:true to accept the stall",
      });
      return;
    }

    const fallback = detach ? this.opts.detachedTimeoutMs : this.opts.inlineTimeoutMs;
    const timeoutMs = typeof params.timeoutMs === "number" && params.timeoutMs > 0 ? params.timeoutMs : fallback;

    if (detach && this.pending.size >= this.opts.maxPending) {
      this.replyErr(id, Code.OVERLOADED, "too many detached calls in flight", {
        path,
        maxPending: this.opts.maxPending,
      });
      return;
    }

    const queued = this.enqueue({
      id,
      gen: this.sessionGen,
      kind: "rpc",
      cancelled: false,
      job: detach
        ? () => this.runDetached(id, path, args, timeoutMs)
        : () => this.runInline(id, path, args, timeoutMs, blocking),
    });
    if (!queued) this.replyErr(id, Code.OVERLOADED, "queue full", { path, maxQueue: this.opts.maxQueue });
  }

  private async runInline(id: RpcId, path: string, args: unknown[], timeoutMs: number, blocking: boolean): Promise<void> {
    // THE ONE JOB THAT CAN OUTLIVE ITS SESSION MID-FLIGHT. `drainQueue`'s generation filter covers
    // everything still queued, and every other job body is synchronous — but a blocking `ns.call`
    // is awaited to completion by design below, for minutes. If the socket drops in that window and
    // reconnects, the reply must be discarded, not written onto the new peer's socket.
    const gen = this.sessionGen;
    // Tracked so `cancel` can tell "inline in flight" (-> `unavailable`) from "never heard of it"
    // (-> `unknown`). The first draft tracked detached calls only and could not distinguish them.
    this.pending.set(id, { kind: "inline", deadline: now() + timeoutMs });
    try {
      const resolved = this.resolvePath(path);
      if (resolved === undefined) {
        this.replyErr(id, Code.NO_METHOD, `no such ns path: ${path}`, { path });
        return;
      }
      if (typeof resolved.fn !== "function") {
        // Symmetric with `ns.get` on a callable. Neither is a dead end.
        this.replyErr(id, Code.NO_METHOD, `${path} is not callable`, { path, hint: "use ns.get" });
        return;
      }

      const verdict = this.opts.policy(path, args);
      if (!verdict.allow) {
        this.replyErr(id, Code.UNAUTHORIZED, `policy denied ${path}`, { path, why: verdict.why });
        return;
      }

      const res = reserve(this.ns, path, this.opts.ramCap);
      if (!res.ok) {
        this.replyErr(id, res.code, res.message, {
          path,
          thrown: res.thrown,
          needGb: res.needGb,
          haveGb: res.haveGb,
          capGb: res.capGb,
          hint: res.code === Code.RAM ? "free home RAM, or restart with --ram 1024" : undefined,
        });
        return;
      }

      let value: unknown;
      try {
        const r = (resolved.fn as AnyFn).apply(resolved.parent, args);
        // THENABLE CHECK, never `instanceof Promise`. Scripts load as blob modules via dynamic
        // import() (`NetscriptJSEvaluator.ts:186-197`), so cross-realm Promise identity is not
        // guaranteed, and several ns returns are `.then()` chains rather than native promises.
        if (r !== null && typeof r === "object" && typeof (r as { then?: unknown }).then === "function") {
          if (blocking) {
            // THE ONE ASYMMETRY IN THE DEADLINE RULE, and it is load-bearing. `netscriptDelay`
            // sets `ws.runningFn` at PROMISE CREATION and clears it only in the setTimeout callback
            // (`NetscriptHelpers.tsx:466-478`). Abandoning one of these would leave `runningFn`
            // set, and the very next ns call would trip `checkEnvFlags` -> `killWorkerScript`,
            // uncatchably. Blocking paths run to completion, or the peer uses detach.
            value = await (r as Promise<unknown>);
          } else {
            // Non-blocking paths never set `runningFn`, so abandoning them is safe — the same
            // engine fact, used in the other direction.
            const raced = await raceDeadline(r as Promise<unknown>, timeoutMs);
            if (raced === TIMED_OUT) {
              if (this.stale(gen)) return;
              this.replyErr(id, Code.CANCELLED, "inline deadline expired", { path, timeoutMs });
              return;
            }
            value = raced;
          }
        } else {
          value = r;
        }
      } catch (e) {
        if (this.stale(gen)) return;
        this.replyErr(id, Code.NS_THREW, String(e), {
          path,
          thrown: e instanceof Error ? "Error" : "string",
        });
        return;
      }

      if (this.stale(gen)) return;
      this.replySerialized(id, path, value);
    } finally {
      // Only if the session still owns this entry. `onDown` already cleared `pending`, so a stale
      // job deleting `id` here would clobber a LIVE request that the fresh peer happened to give
      // the same id.
      if (!this.stale(gen)) this.pending.delete(id);
    }
  }

  private async runDetached(id: RpcId, path: string, args: unknown[], timeoutMs: number): Promise<void> {
    const verdict = this.opts.policy(path, args);
    if (!verdict.allow) {
      this.replyErr(id, Code.UNAUTHORIZED, `policy denied ${path}`, { path, why: verdict.why });
      return;
    }

    let argsJson: string;
    try {
      argsJson = JSON.stringify(args);
    } catch (e) {
      this.replyErr(id, Code.BAD_PARAMS, `args are not JSON-encodable: ${String(e)}`, { path });
      return;
    }

    // `ns.exec` is 1.3 GB and the dispatcher pays it like any other call — see `reserveInternal`.
    // Refused here means the worker is never spawned, so the peer gets a clean -32002 instead of
    // the session being killed out from under it.
    const execRes = reserve(this.ns, "exec", this.opts.ramCap);
    if (!execRes.ok) {
      this.replyErr(id, execRes.code, `cannot reserve RAM to exec ${this.opts.workerScript}: ${execRes.message}`, {
        path,
        needGb: execRes.needGb,
        haveGb: execRes.haveGb,
        capGb: execRes.capGb,
        hint: "free home RAM, or restart with --ram 1024",
      });
      return;
    }

    let pid = 0;
    try {
      pid = this.api["exec"](
        this.opts.workerScript,
        "home",
        1,
        String(id),
        path,
        argsJson,
        String(this.opts.replyPort),
      ) as number;
    } catch (e) {
      this.replyErr(id, Code.NS_THREW, String(e), { path, thrown: e instanceof Error ? "Error" : "string" });
      return;
    }

    // `runScriptFromScript` returns 0 on failure and logs the reason (`NetscriptWorker.ts:323-326`);
    // the commonest cause is no free RAM on home. Checked SYNCHRONOUSLY, before anything else. Skip
    // it and the peer gets a bogus `ns.started {pid:0}` followed a tick later by a mysterious
    // -32007 — telling it the job started and then vanished, when the truth was known right here.
    if (pid === 0) {
      let needGb = 2;
      this.tryNs(() => {
        needGb = 2 + ((this.api["getFunctionRamCost"](path) as number) || 0);
      });
      this.replyErr(id, Code.RAM, `could not exec ${this.opts.workerScript} on home`, {
        path,
        host: "home",
        needGb,
        hint: "free home RAM, or run the call inline with allowBlocking:true",
      });
      return; // NOTHING written to pending. NO ns.started emitted.
    }

    this.pending.set(id, { kind: "detached", pid, deadline: now() + timeoutMs });
    // Carries the CLIENT's id, not a server handle. That is what makes it relay-safe: the relay
    // already routes `c1:*` and needs no new table.
    this.sendFrame(notify("ns.started", { id, pid }));
  }

  private handleGet(id: RpcId, params: Rec): void {
    const path = params.path;
    if (typeof path !== "string" || path.length === 0) {
      this.replyErr(id, Code.BAD_PARAMS, "params.path must be a non-empty string");
      return;
    }
    const queued = this.enqueue({
      id,
      gen: this.sessionGen,
      kind: "rpc",
      cancelled: false,
      job: async () => {
        // `ns.get` SKIPS `getFunctionRamCost` entirely. That is the whole reason it exists: `args`,
        // `pid`, and `enums` arrive via `additionalData` on the proxy (`APIWrapper.ts:12-13`) and
        // are NOT in the `RamCosts` tree, so gating them on the validator would make every
        // legitimate non-function ns property permanently unreachable behind a misleading -32601.
        const resolved = this.resolvePath(path);
        if (resolved === undefined) {
          this.replyErr(id, Code.NO_METHOD, `no such ns path: ${path}`, { path });
          return;
        }
        if (typeof resolved.fn === "function") {
          this.replyErr(id, Code.BAD_PARAMS, `${path} is callable`, { path, hint: "use ns.call" });
          return;
        }
        this.replySerialized(id, path, resolved.fn);
      },
    });
    if (!queued) this.replyErr(id, Code.OVERLOADED, "queue full", { path, maxQueue: this.opts.maxQueue });
  }

  // ===========================================================================================
  // ns.every
  // ===========================================================================================

  /**
   * Handled synchronously in `onFrame`: validating a call spec consults only the pure path tables
   * and the pure policy, and inserting a `SubState` touches no `ns`.
   */
  private handleEvery(id: RpcId, params: Rec): void {
    const subId = params.sub;
    if (typeof subId !== "string" || subId.length === 0) {
      this.replyErr(id, Code.BAD_PARAMS, "params.sub must be a non-empty string");
      return;
    }
    if (!Array.isArray(params.calls) || params.calls.length === 0) {
      this.replyErr(id, Code.BAD_PARAMS, "params.calls must be a non-empty array", { sub: subId });
      return;
    }

    const calls: CallSpec[] = [];
    for (let i = 0; i < params.calls.length; i++) {
      const spec = params.calls[i] as unknown;
      if (!isRec(spec) || typeof spec.path !== "string" || spec.path.length === 0) {
        this.replyErr(id, Code.BAD_PARAMS, `calls[${i}].path must be a non-empty string`, { sub: subId });
        return;
      }
      const path = spec.path;
      const rawArgs = spec.args === undefined ? [] : spec.args;
      if (!Array.isArray(rawArgs)) {
        this.replyErr(id, Code.BAD_PARAMS, `calls[${i}].args must be an array`, { sub: subId, path });
        return;
      }

      // Rejected AT SUBSCRIBE TIME, for the whole spec, with NO `allowBlocking` escape. A timer
      // firing `ns.weaken` every second is a channel-death machine and there is no legitimate use.
      const use = unreachablePaths.get(path);
      if (use !== undefined) {
        this.replyErr(id, Code.UNREACHABLE, `${path} returns a value that cannot be expressed in JSON`, {
          sub: subId,
          path,
          index: i,
          use,
        });
        return;
      }
      const blocking = blockingPaths.has(path);
      if (blocking || unboundedPaths.has(path)) {
        this.replyErr(id, Code.WOULD_BLOCK, `${path} cannot be used in a subscription`, {
          sub: subId,
          path,
          index: i,
          reason: blocking ? "blocking" : "unbounded",
        });
        return;
      }
      const verdict = this.opts.policy(path, rawArgs as unknown[]);
      if (!verdict.allow) {
        this.replyErr(id, Code.UNAUTHORIZED, `policy denied ${path}`, {
          sub: subId,
          path,
          index: i,
          why: verdict.why,
        });
        return;
      }
      calls.push({ path, args: rawArgs as unknown[] });
    }

    const existing = this.subs.get(subId);
    if (existing === undefined && this.subs.size >= this.opts.maxSubs) {
      this.replyErr(id, Code.OVERLOADED, "too many subscriptions", { sub: subId, maxSubs: this.opts.maxSubs });
      return;
    }

    // Clamped, not rejected, and the EFFECTIVE value is echoed back so a client never has to guess
    // what it actually got.
    const asked = typeof params.intervalMs === "number" ? params.intervalMs : this.opts.minIntervalMs;
    const intervalMs = Math.max(this.opts.minIntervalMs, Math.floor(asked));

    // Replacement PRESERVES `seq` (a relay's resync replay relies on the gap identity surviving it)
    // and BUMPS `gen`. A fresh object is created rather than the old one mutated, because object
    // identity is how a queued tick job recognises that its subscription was replaced.
    const state: SubState = {
      calls,
      intervalMs,
      dedupe: params.dedupe === true,
      lastSerialized: null,
      seq: existing ? existing.seq : 0,
      gen: existing ? existing.gen + 1 : 1,
      dedupSkips: 0,
      dropSkips: 0,
      stallSkips: 0,
      nextDue: now() + intervalMs,
      tickQueued: false,
    };
    this.subs.set(subId, state);
    this.replyOk(id, { sub: subId, intervalMs, n: calls.length, gen: state.gen });
  }

  /**
   * Decide, for each due subscription, whether this opportunity is emitted or suppressed.
   *
   * `seq` INCREMENTS ON EVERY DUE OPPORTUNITY, emitted or not. That is what makes the client-side
   * gap identity hold:
   *
   *     seq(n) - seq(n-1) - 1 == dedup(n) + dropped(n) + stalled(n)
   *
   * Suppression reasons are evaluated in a FIXED ORDER and a tick increments EXACTLY ONE counter,
   * never two: `stalled` first, then `dropped` (backpressure), then `dedup` (decided later, in the
   * job, since it needs the evaluated values). A tick that is both unchanged and backpressured
   * counts as `dropped`, full stop — without that rule two conforming implementations disagree and
   * the identity double-counts.
   *
   * Counters are captured AND CLEARED at scheduling time, not at emit time, and a dedup-suppressed
   * job folds its captured counters back into the sub. Doing it the other way round loses any
   * opportunity that is suppressed between an evaluation and its emission, and the identity breaks
   * by exactly that one.
   */
  private scheduleTicks(t: number, buffered: number): void {
    for (const [subId, s] of this.subs) {
      if (t < s.nextDue) continue;

      s.seq++;
      // OVERDUE TICKS COALESCE. `nextDue` advances to now + interval rather than replaying every
      // missed interval; without this a four-minute allowBlocking weaken at intervalMs:1000 queues
      // ~240 tick jobs and saturates the queue on its own.
      s.nextDue = t + s.intervalMs;

      if (s.tickQueued) {
        s.stallSkips++;
        continue;
      }
      if (buffered > this.opts.maxBuffered) {
        // Dropped, not queued: a stale snapshot is worthless anyway, the next one supersedes it.
        s.dropSkips++;
        continue;
      }

      const ticket: TickTicket = {
        sub: s,
        subId,
        gen: s.gen,
        seq: s.seq,
        dedup: s.dedupSkips,
        dropped: s.dropSkips,
        stalled: s.stallSkips,
      };
      s.dedupSkips = 0;
      s.dropSkips = 0;
      s.stallSkips = 0;
      s.tickQueued = true;

      const queued = this.enqueue({
        id: null,
        // Session-independent: `onDown` clears `subs`, so `runTick`'s identity check already drops
        // a tick whose subscription did not survive.
        gen: null,
        kind: "tick",
        cancelled: false,
        job: () => this.runTick(ticket),
      });
      if (!queued) {
        // `maxTimerQueue` was full. Roll the capture back and count this opportunity as stalled,
        // so nothing is lost from the identity.
        s.dedupSkips = ticket.dedup;
        s.dropSkips = ticket.dropped;
        s.stallSkips = ticket.stalled + 1;
        s.tickQueued = false;
      }
    }
  }

  private async runTick(ticket: TickTicket): Promise<void> {
    try {
      await this.runTickBody(ticket);
    } finally {
      // CLEARED AT THE END, NOT THE START. `tickQueued`'s contract (§5.2, and the field's own note)
      // is "at most one tick job per sub may be queued OR RUNNING". Clearing it first implements
      // only "queued": a sub whose batch outruns its interval — a multi-second `wget`, which is
      // both legal in a sub and named as the anticipated case in `invokeForTick` — would then see
      // `tickQueued === false` on every subsequent `onTimer` and queue a fresh ticket each time
      // until `maxTimerQueue` is full, starving the reply-port drain and the liveness sweep behind
      // a run of duplicate evaluations.
      //
      // `finally` rather than a trailing statement: `drainQueue` swallows a job's rejection, so a
      // throw past a plain end-of-body clear would wedge the sub permanently. The early returns in
      // the body stay correct because `ticket.sub` is the OLD object — a replaced sub's fresh state
      // is never touched.
      ticket.sub.tickQueued = false;
    }
  }

  private async runTickBody(ticket: TickTicket): Promise<void> {
    // A queued tick whose sub was replaced or cancelled is dropped by the RUNNER, before emitting.
    // The dispatcher does this itself rather than pushing it onto every client language — though
    // clients must still tolerate a stale `ns.tick`, since a frame can already be in the socket's
    // send buffer when the cancel is processed.
    if (this.subs.get(ticket.subId) !== ticket.sub) return;

    const results: unknown[] = [];
    const keys: string[] = [];
    for (const spec of ticket.sub.calls) {
      const entry = await this.invokeForTick(spec);
      results.push(entry);
      keys.push(safeJson(entry));
    }

    // Re-check after awaiting: a cancel or a replacement can have landed mid-batch.
    if (this.subs.get(ticket.subId) !== ticket.sub) return;
    const s = ticket.sub;

    if (s.dedupe && s.lastSerialized !== null && sameStrings(s.lastSerialized, keys)) {
      // Suppressed. Fold the captured counters forward — plus one for this evaluation — so the
      // next emission's identity still balances.
      s.dedupSkips += ticket.dedup + 1;
      s.dropSkips += ticket.dropped;
      s.stallSkips += ticket.stalled;
      return;
    }

    // `lastSerialized` IS ONLY ADVANCED IF THE FRAME ACTUALLY WENT OUT. `sendNotify` drops a
    // notification over `maxFrameBytes` — it has no id, so there is nobody to answer with -32005 —
    // and updating the dedupe baseline for a frame the client never received is how a `dedupe:true`
    // subscription strands itself forever: the value stops changing, every later tick dedupes
    // against a snapshot that was never delivered, and no `ns.tick` ever arrives again. The drop
    // also has to land in the counters, or the published gap identity
    // (`seq(n) - seq(n-1) - 1 == dedup + dropped + stalled`) acquires a fourth, invisible
    // suppression reason. The captured counters are folded forward exactly as the dedupe branch
    // above does it — incrementing `s.dropSkips` alone would lose this ticket's own capture.
    const sent = this.sendNotify("ns.tick", {
      sub: ticket.subId,
      gen: ticket.gen,
      seq: ticket.seq,
      t: now(),
      dedup: ticket.dedup,
      dropped: ticket.dropped,
      stalled: ticket.stalled,
      results,
    });
    if (sent) {
      s.lastSerialized = keys;
    } else {
      s.dedupSkips += ticket.dedup;
      s.dropSkips += ticket.dropped + 1;
      s.stallSkips += ticket.stalled;
    }
  }

  /**
   * One sub-call of a tick batch, fault-isolated. `results` is positionally aligned with `calls`,
   * so one bad path must not kill the batch. Entries carry `encoded`/`elided` exactly like an
   * `ns.call` result — without them a tick containing a `Map` or an `Infinity` is unrevivable, and
   * `ns.every` over `hacknet.getLevelUpgradeCost` returns `Infinity` routinely.
   */
  private async invokeForTick(spec: CallSpec): Promise<Rec> {
    const resolved = this.resolvePath(spec.path);
    if (resolved === undefined) {
      return { ok: false, e: { code: Code.NO_METHOD, message: `no such ns path: ${spec.path}` } };
    }
    if (typeof resolved.fn !== "function") {
      return { ok: false, e: { code: Code.NO_METHOD, message: `${spec.path} is not callable` } };
    }
    // Consulted per sub-call, per tick — after resolution, before the reserve — and not only at
    // subscribe time (§7.4). A pure path-only policy gives the same answer either way, but a
    // stateful one (a per-path rate limit, a player-controlled gate) is only correct if it sees
    // every invocation. The subscribe-time check stays as a fast-fail so an always-denied path is
    // refused once rather than every tick.
    const verdict = this.opts.policy(spec.path, spec.args);
    if (!verdict.allow) {
      return { ok: false, e: { code: Code.UNAUTHORIZED, message: `policy denied ${spec.path}`, data: { why: verdict.why } } };
    }
    const res = reserve(this.ns, spec.path, this.opts.ramCap);
    if (!res.ok) {
      return { ok: false, e: { code: res.code, message: res.message } };
    }

    let value: unknown;
    try {
      const r = (resolved.fn as AnyFn).apply(resolved.parent, spec.args);
      if (r !== null && typeof r === "object" && typeof (r as { then?: unknown }).then === "function") {
        // Blocking and unbounded paths were refused at subscribe time, so a deadline here is pure
        // belt and braces against a slow-but-bounded path such as `wget`.
        const raced = await raceDeadline(r as Promise<unknown>, this.opts.inlineTimeoutMs);
        if (raced === TIMED_OUT) {
          return { ok: false, e: { code: Code.CANCELLED, message: `${spec.path}: inline deadline expired` } };
        }
        value = raced;
      } else {
        value = r;
      }
    } catch (e) {
      return { ok: false, e: { code: Code.NS_THREW, message: String(e) } };
    }

    let s: Serialized;
    try {
      s = serialize(value);
    } catch (e) {
      const code = isSerializeError(e) ? Code.UNREACHABLE : Code.INTERNAL;
      return { ok: false, e: { code, message: String(e) } };
    }
    const entry: Rec = { ok: true, v: s.value };
    if (s.encoded.length > 0) entry.encoded = s.encoded;
    if (s.elided.length > 0) entry.elided = s.elided;
    return entry;
  }

  // ===========================================================================================
  // cancel
  // ===========================================================================================

  /**
   * `dropped` and `unsubscribed` are handled SYNCHRONOUSLY here, not on the ns queue, and that is
   * the whole reason `dropped` is reachable at all. If the whole of `cancel` were enqueued, strict
   * FIFO would guarantee a cancel arriving after request X is scheduled BEHIND X — so X would
   * always have run by the time the cancel executed. Removing an entry from `queue` and removing a
   * `sub` are pure in-memory operations touching no `ns`, so they happen in the socket callback.
   * Only `ns.kill` is enqueued, and it goes in with priority so it cannot starve behind a long
   * chain.
   */
  private handleCancel(id: RpcId, params: Rec): void {
    const target = params.target;
    if (typeof target !== "string" && typeof target !== "number") {
      this.replyErr(id, Code.BAD_PARAMS, "params.target must be a string or a number");
      return;
    }
    const kind = params.kind;
    if (kind !== undefined && kind !== "request" && kind !== "sub") {
      this.replyErr(id, Code.BAD_PARAMS, 'params.kind must be "request" or "sub"');
      return;
    }

    const inSubs = this.subs.has(String(target));
    const queueIdx = this.queue.findIndex((q) => q.kind === "rpc" && q.id === target);
    const pendingEntry = this.pending.get(target);
    const isRequest = queueIdx >= 0 || pendingEntry !== undefined;

    // Request ids and subscription ids share ONE namespace per connection (§4.8) — that is what
    // makes a relay's single prefixing rule safe. A client must not reuse a string as both; if one
    // did, we refuse rather than guess.
    if (kind === undefined && inSubs && isRequest) {
      this.replyErr(id, Code.BAD_PARAMS, "ambiguous target: matches both a request and a subscription", {
        target,
        hint: 'pass kind:"request" or kind:"sub"',
      });
      return;
    }

    if (kind !== "request" && inSubs) {
      this.subs.delete(String(target));
      this.replyOk(id, { target, state: "unsubscribed" });
      return;
    }

    if (kind !== "sub") {
      if (queueIdx >= 0) {
        const [entry] = this.queue.splice(queueIdx, 1);
        entry.cancelled = true;
        this.replyOk(id, { target, state: "dropped" });
        // Two responses, both required: cancel gets its own, and the cancelled request still gets
        // exactly one, so the peer's pending table drains.
        this.sendFrame(fail(target, { code: Code.CANCELLED, message: "cancelled" }));
        return;
      }
      if (pendingEntry !== undefined) {
        if (pendingEntry.kind === "inline") {
          // `ws.delayReject` has exactly one caller and it is `killWorkerScript`
          // (`killWorkerScript.ts:63-64`). There is no script-facing abort, at all. The inline
          // deadline is the only escape, and it abandons the promise rather than aborting the work.
          this.replyOk(id, {
            target,
            state: "unavailable",
            hint: "inline call in flight; use detach:true for cancellable long work",
            deadlineMs: Math.max(0, pendingEntry.deadline - now()),
          });
          return;
        }
        const pid = pendingEntry.pid;
        this.pending.delete(target);
        this.replyOk(id, { target, state: "killed" });
        this.sendFrame(fail(target, { code: Code.CANCELLED, message: "cancelled" }));
        this.enqueue(
          {
            id: null,
            // Session-independent: the worker is a real process, and it must die whether or not
            // this connection survives long enough to hear about it.
            gen: null,
            kind: "rpc",
            cancelled: false,
            job: async () => {
              this.reserveInternal("kill", () => this.api["kill"](pid));
            },
          },
          true,
          true,
        );
        return;
      }
    }

    // `unknown` is a SUCCESS response, deliberately. A relay forwarding a cancel for a request its
    // downstream already saw settle should get a clean answer, not an error it has to classify.
    this.replyOk(id, { target, state: "unknown" });
  }

  // ===========================================================================================
  // the timer
  // ===========================================================================================

  /**
   * Called by `remote-api.ts`'s main loop every `tickMs`, off a PLAIN `setTimeout` — never
   * `ns.sleep`, which routes through `netscriptDelay` and holds `runningFn` for its whole duration
   * so the next inbound frame's ns call kills the script (§5.3).
   *
   * Enqueues only. It reads `wire.pendingBytes()` and the clock and touches no `ns` directly.
   */
  onTimer(): void {
    if (this.stopped) return;
    try {
      this.tick();
    } catch (e) {
      this.log.log(`onTimer: ${String(e)}`, LogLevel.ERROR);
    }
  }

  private tick(): void {
    const t = now();
    this.refillBucket(t);

    // The handshake deadline covers ARRIVAL of `hello` and the verify, together.
    if (this.handshakeDeadlineAt !== 0 && t >= this.handshakeDeadlineAt && this.authState !== "authenticated") {
      this.handshakeDeadlineAt = 0;
      this.wire.close(4408, "handshake deadline");
      return;
    }

    const buffered = this.wire.pendingBytes();
    if (buffered > this.opts.hardBuffered) {
      // The stated exception to "responses are never dropped": a peer that is not draining will
      // never see them, so continuing to buffer trades certain memory growth for a delivery that
      // cannot happen.
      this.wire.close(4409, "buffer ceiling");
      return;
    }

    if (this.authState === "authenticated") {
      // Browser JS can neither send nor observe WebSocket ping/pong CONTROL frames, so a peer that
      // dies without a TCP FIN leaves readyState === 1 indefinitely, `isUp` lies, `onDown` never
      // fires, and the entire reconnect design is dead code. Hence an application-level keepalive.
      //
      // `close`, NEVER `shutdown`. §5.5/§5.6 specify 4408/4409/4410 as entering backoff, and this
      // one is the whole reason the keepalive exists — closing terminally here would mean the only
      // remedy for a half-open socket permanently disabled the reconnect it was meant to trigger.
      if (t - this.lastInboundMs > this.opts.keepaliveTimeoutMs) {
        this.wire.close(4410, "peer unresponsive");
        return;
      }
      if (t - this.lastPingMs >= this.opts.keepaliveMs) {
        this.lastPingMs = t;
        this.sendFrame(notify("session.ping", { t }));
      }
    }

    // The reply-port drain and the liveness sweep only earn a queue slot when there is something
    // detached to hear from. `onDown` clears the port, so nothing accumulates while idle.
    if (this.pending.size > 0) {
      this.scheduleDrain();
      this.scheduleSweep();
    }
    this.scheduleTicks(t, buffered);
  }

  private scheduleDrain(): void {
    if (this.drainQueued) return;
    this.drainQueued = true;
    const queued = this.enqueue({
      id: null,
      // Session-independent: skipping it would leave `drainQueued` latched true forever and the
      // reply port would never be read again.
      gen: null,
      kind: "drain",
      cancelled: false,
      job: () => this.runDrain(),
    });
    if (!queued) this.drainQueued = false;
  }

  private scheduleSweep(): void {
    if (this.sweepQueued) return;
    this.sweepQueued = true;
    const queued = this.enqueue({
      id: null,
      // Session-independent, for the same reason as the drain: `sweepQueued` would latch.
      gen: null,
      kind: "sweep",
      cancelled: false,
      job: () => this.runSweep(),
    });
    if (!queued) this.sweepQueued = false;
  }

  /** Drain the worker reply port. Enqueued BEFORE the sweep each tick, so a result always wins. */
  private async runDrain(): Promise<void> {
    this.drainQueued = false;
    for (let i = 0; i < 64; i++) {
      let raw: unknown;
      try {
        raw = this.api["readPort"](this.opts.replyPort);
      } catch (e) {
        this.log.log(`readPort: ${String(e)}`, LogLevel.ERROR);
        return;
      }
      if (raw === EMPTY_PORT || raw === null || raw === undefined) return;

      let msg: unknown;
      try {
        msg = JSON.parse(String(raw)) as unknown;
      } catch {
        this.log.log("reply port carried a non-JSON frame; discarded", LogLevel.DEBUG);
        continue;
      }
      if (!isRec(msg)) continue;

      const rawId = msg.id;
      if (typeof rawId !== "string" && typeof rawId !== "number") continue;
      // THE PORT ROUND-TRIP STRINGIFIES. `runDetached` passes `String(id)` as argv, and
      // `remote-worker.ts:81` reads it back as `String(argv[0] ?? "")` — so a client that uses
      // numeric ids (protocol.ts:105 accepts them, and RFA-literate tooling hardcodes them) gets
      // its result back under `"7"` while `pending` is keyed by `7`. Without this the Map lookup
      // missed, the successful result was discarded as unknown, and the next sweep answered -32007
      // "detached worker vanished" for a call that had succeeded — a silent false failure that made
      // `detach` unusable for every numeric-id client.
      const id = this.resolvePendingId(rawId);
      const entry = id === undefined ? undefined : this.pending.get(id);
      // A frame matching no pending entry is discarded with a DEBUG log, not treated as an error —
      // it is the normal aftermath of a cancel, or the worker's atExit frame following its result.
      if (id === undefined || entry === undefined || entry.kind !== "detached") {
        this.log.log(`reply for unknown id ${String(rawId)}; discarded`, LogLevel.DEBUG);
        continue;
      }

      this.pending.delete(id);
      if (msg.state === "died") {
        this.replyErr(id, Code.LOST, "detached worker died before producing a result", { pid: entry.pid });
        continue;
      }
      if (msg.ok === true) {
        // Already sentinel-encoded by the worker's own `serialize` call, so it is passed through
        // verbatim rather than re-serialized.
        const extra: Rec = {};
        if (Array.isArray(msg.encoded) && msg.encoded.length > 0) extra.encoded = msg.encoded;
        if (Array.isArray(msg.elided) && msg.elided.length > 0) extra.elided = msg.elided;
        this.replyOk(id, msg.v, extra);
        continue;
      }
      const e = isRec(msg.e) ? msg.e : {};
      this.replyErr(
        id,
        typeof e.code === "number" ? e.code : Code.NS_THREW,
        typeof e.message === "string" ? e.message : "detached call failed",
        e.data,
      );
    }
  }

  /**
   * The liveness sweep. One `isRunning` predicate covers prestige, manual kill, and RAM eviction
   * uniformly. Without it the design would rely on `timeoutMs` alone — so a prestige, which kills
   * every worker AND clears every NetscriptPort with no page reload (`NetscriptWorker.ts:40-46`),
   * would leave the peer waiting up to five minutes for news the game had instantly.
   */
  private async runSweep(): Promise<void> {
    this.sweepQueued = false;
    const t = now();
    for (const [id, e] of [...this.pending]) {
      if (e.kind !== "detached") continue;

      if (t >= e.deadline) {
        this.pending.delete(id);
        this.reserveInternal("kill", () => this.api["kill"](e.pid));
        this.replyErr(id, Code.LOST, "detached call timed out", { pid: e.pid });
        continue;
      }

      // A refused reservation must NOT be read as "the worker vanished". Skipping the probe leaves
      // the entry pending, and the deadline above still reaps it — a late reap beats a false -32007
      // for a call that is running fine.
      if (!reserve(this.ns, "isRunning", this.opts.ramCap).ok) continue;

      let alive = true;
      try {
        alive = this.api["isRunning"](e.pid) === true;
      } catch {
        alive = false;
      }
      if (!alive) {
        this.pending.delete(id);
        this.replyErr(id, Code.LOST, "detached worker vanished", { pid: e.pid });
      }
    }
  }

  // ===========================================================================================
  // the queue (§5.1 — normative)
  // ===========================================================================================

  private enqueue(e: QueueEntry, priority = false, force = false): boolean {
    if (!force) {
      const budget = e.kind === "rpc" ? this.opts.maxQueue : this.opts.maxTimerQueue;
      const used = this.queue.filter((q) => (q.kind === "rpc") === (e.kind === "rpc")).length;
      if (used >= budget) return false; // caller replies -32004, or counts the tick as `stalled`
    }
    if (priority) this.queue.unshift(e);
    else this.queue.push(e);
    void this.drainQueue();
    return true;
  }

  private async drainQueue(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const e = this.queue.shift() as QueueEntry;
        if (e.cancelled) continue;
        if (this.stale(e.gen)) {
          // The connection that asked for this is gone. Running it would emit a response onto a
          // socket that never sent the request — and `onDown` already answered nothing, because a
          // dead peer has no pending table left to drain. Dropped silently, with a DEBUG line.
          this.log.log(`dropped stale job ${String(e.id)} from a previous session`, LogLevel.DEBUG);
          continue;
        }
        this.running = e;
        try {
          await e.job();
        } catch (err) {
          // Caught INSIDE the loop. A rejecting job must never poison the runner — that is exactly
          // the `otlpClient.ts:338-342` bug, where a permanently rejected chain tail makes every
          // later flush silently no-op.
          this.log.log(`job ${String(e.id)}: ${String(err)}`, LogLevel.ERROR);
        } finally {
          this.running = null;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  // ===========================================================================================
  // helpers
  // ===========================================================================================

  /**
   * Computed-access view of `ns`, so every internal call site below reads `api["exec"](…)` rather
   * than `ns.exec(…)`.
   *
   * This is not stylistic. The static analyzer walks `MemberExpression.property` unconditionally
   * and `addRef`s the bare name for builtin matching (`RamCalculations.ts:436-440`), so `ns.exec`
   * is charged 1.3 GB while `ns["exec"]` is invisible to it. The `ramOverride` token in
   * `remote-api.ts` short-circuits the walk entirely and makes this moot for the shipped graph —
   * the rule exists so this module stays safe if a non-overridden script ever imports it, and
   * `tools/assert-emit.mjs` is what keeps it honest.
   */
  private get api(): Record<string, AnyFn> {
    return this.ns as unknown as Record<string, AnyFn>;
  }

  /** `path.split(".")` walked over `ns` by computed access. Returns the fn AND its receiver. */
  private resolvePath(path: string): { fn: unknown; parent: unknown } | undefined {
    const parts = path.split(".");
    let parent: unknown = this.ns;
    let cur: unknown = this.ns;
    for (const key of parts) {
      if (cur === null || cur === undefined) return undefined;
      parent = cur;
      try {
        cur = (cur as Rec)[key];
      } catch {
        return undefined;
      }
    }
    return cur === undefined ? undefined : { fn: cur, parent };
  }

  private replySerialized(id: RpcId, path: string, value: unknown): void {
    let s: Serialized;
    try {
      s = serialize(value);
    } catch (e) {
      if (isSerializeError(e)) {
        // The backstop for a future handle-returning method nobody added to `unreachablePaths`.
        // Loud beats silent: without it, a class instance ships as `{}`, indistinguishable from a
        // legitimately empty object.
        this.replyErr(id, Code.UNREACHABLE, `result is a class instance, not data`, {
          path,
          serializeTag: e.serializeTag,
          ctor: e.ctor,
          at: e.path,
        });
        return;
      }
      this.replyErr(id, Code.INTERNAL, `serialize failed: ${String(e)}`, { path });
      return;
    }
    const extra: Rec = {};
    if (s.encoded.length > 0) extra.encoded = s.encoded;
    if (s.elided.length > 0) extra.elided = s.elided;
    this.replyOk(id, s.value, extra);
  }

  private replyOk(id: RpcId, value: unknown, extra?: Rec): void {
    let frame: string;
    try {
      frame = ok(id, value, extra);
    } catch (e) {
      this.replyErr(id, Code.INTERNAL, `encode failed: ${String(e)}`);
      return;
    }
    if (frame.length > this.opts.maxFrameBytes) {
      this.replyErr(id, Code.UNREACHABLE, "response frame too large", {
        bytes: frame.length,
        maxFrameBytes: this.opts.maxFrameBytes,
      });
      return;
    }
    this.sendFrame(frame);
  }

  private replyErr(id: RpcId, code: number, message: string, data?: unknown): void {
    this.sendFrame(fail(id, data === undefined ? { code, message } : { code, message, data }));
  }

  /** Returns false when the frame was DROPPED for size, so the caller can keep its state honest. */
  private sendNotify(method: string, params: unknown): boolean {
    const frame = notify(method, params);
    if (frame.length > this.opts.maxFrameBytes) {
      // A notification has no id, so there is nobody to answer with -32005. Dropping it is the only
      // option, and it is logged so the operator can see it happening.
      this.log.log(`dropped oversize ${method} notification (${frame.length} bytes)`, LogLevel.WARNING);
      return false;
    }
    this.sendFrame(frame);
    return true;
  }

  private sendFrame(frame: string): void {
    this.wire.send(frame);
  }

  private refillBucket(t: number): void {
    const elapsed = t - this.bucket.lastRefillMs;
    if (elapsed <= 0) return;
    this.bucket.lastRefillMs = t;
    this.bucket.tokens = Math.min(
      this.opts.maxInboundPerSec,
      this.bucket.tokens + (elapsed / 1000) * this.opts.maxInboundPerSec,
    );
  }

  private takeToken(): boolean {
    this.refillBucket(now());
    if (this.bucket.tokens < 1) return false;
    this.bucket.tokens -= 1;
    return true;
  }

  /**
   * Map a reply-port id back onto the `pending` key that owns it, or undefined.
   *
   * The exact key wins outright; only then is a numeric-looking string tried against the numeric
   * key, which is the one shape the worker's argv round-trip can mangle. Deliberately NOT the other
   * direction — a client's string id is carried verbatim and must never be coerced into someone
   * else's numeric one.
   */
  private resolvePendingId(id: RpcId): RpcId | undefined {
    if (this.pending.has(id)) return id;
    if (typeof id === "string" && id.trim() !== "") {
      const n = Number(id);
      if (Number.isFinite(n) && this.pending.has(n)) return n;
    }
    return undefined;
  }

  /**
   * True when `gen` names a connection that has since gone away. `null` is never stale — see
   * `QueueEntry.gen`.
   */
  private stale(gen: number | null): boolean {
    return gen !== null && gen !== this.sessionGen;
  }

  /**
   * Reserve the dispatcher's OWN ns calls through the ratchet, then make them.
   *
   * `exec` is 1.3 GB, `kill` 0.5 and `isRunning` 0.1 (`RamCostGenerator.ts:26,34,37`), and
   * `updateDynamicRam` charges every one of them (`APIWrapper.ts:76-79`). `ratchet.ts`'s note that
   * internal calls are "already in the accumulator because we read the accumulator" only holds
   * AFTER each has been charged once — it says nothing about the first charge. `reserve()` returns
   * ok whenever `needGb <= haveGb`, so the slack left after a call is arbitrarily small: on the
   * default 8 GB allocation, base 1.6 + `getResetInfo` 1.0 + `stock.getPrice` 2.0 +
   * `stock.buyStock` 2.5 leaves 0.9 GB, and the very first detached call's `exec` then pushes
   * `dynamicRamUsage` to 8.4 > 8 and `killWorkerScript`s the whole session, uncatchably.
   *
   * Reserving first is what closes that: `reserve` grows the allocation exactly when the slack is
   * short. Pre-charging at startup does NOT work and was rejected — `reserve` only calls
   * `getFunctionRamCost`/`self`/`ramOverride`, so nothing ever enters `dynamicLoadedFns` and the
   * accumulator is unmoved.
   *
   * Returns false with the call NOT MADE when the reservation is refused, mirroring `reserve`'s
   * contract. Callers that owe the peer a response say so; the rest log and skip.
   */
  private reserveInternal(path: string, fn: () => void): boolean {
    const res = reserve(this.ns, path, this.opts.ramCap);
    if (!res.ok) {
      this.log.log(`cannot reserve RAM for the dispatcher's own ns.${path}: ${res.message}`, LogLevel.ERROR);
      return false;
    }
    this.tryNs(fn);
    return true;
  }

  /** Run an ns touch whose failure must never take out the surrounding job. */
  private tryNs(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.log.log(`ns call failed: ${String(e)}`, LogLevel.ERROR);
    }
  }
}

// =============================================================================================
// module-local helpers — no `ns`, no state
// =============================================================================================

function now(): number {
  return Date.now();
}

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? "";
  } catch {
    return "";
  }
}

/**
 * Race a promise against a plain `setTimeout`. The timer is always cleared, so an abandoned race
 * cannot hold a fake-timer clock open in tests or a real one open in the game.
 *
 * A rejection from the losing side after the race settles is still observed by `Promise.race`'s
 * own internal handler, so it never surfaces as an unhandled rejection.
 */
async function raceDeadline(p: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    return await Promise.race([p, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Feature-detect once, at construction.
 *
 * If `crypto.subtle` is present, `auth` is `["hmac-sha256"]` AND NOTHING ELSE. Offering `plain`
 * alongside it — the first draft's mistake — would make "the token never crosses the wire in
 * cleartext" a client-side courtesy rather than a protocol property. If it is absent (a plain-http
 * origin; Chromium treats `file://` as trustworthy, so the Electron build is fine), `plain` is the
 * sole offer plus a WARNING in the in-game log. The script never advertises a method it cannot
 * verify.
 */
function detectAuthMethods(): readonly string[] {
  const subtle = (globalThis as { crypto?: { subtle?: { importKey?: unknown } } }).crypto?.subtle;
  return typeof subtle?.importKey === "function" ? ["hmac-sha256"] : ["plain"];
}

/**
 * `crypto.getRandomValues`, NOT `Math.random`. It is a page-realm global available in insecure
 * contexts too (unlike `crypto.subtle`), so there is no reason to use anything weaker. The repo's
 * only prior art for random ids is `MutexLock.ts:21-26`, which is `Math.random`-based; nothing
 * here borrows from it.
 */
function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  (globalThis as { crypto: { getRandomValues: (a: Uint8Array) => void } }).crypto.getRandomValues(buf);
  return hex(buf);
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

async function hmacHex(key: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const subtle = (globalThis as unknown as { crypto: { subtle: SubtleCrypto } }).crypto.subtle;
  const cryptoKey = await subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await subtle.sign("HMAC", cryptoKey, enc.encode(message));
  return hex(new Uint8Array(sig));
}

/** Length-independent only in the equal-length case, which is all a fixed-width hex digest needs. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Identity facts that cannot change for the life of the script. Read once, in the constructor. */
function readIdentity(ns: NS): Identity {
  const id: Identity = { pid: 0, host: "home", script: "remoteApi/remote-api.js", bitnode: 0, namespaces: [] };
  try {
    const api = ns as unknown as Record<string, (...a: unknown[]) => unknown>;
    const self = api["self"]() as { pid: number; server: string; filename: string };
    id.pid = self.pid;
    id.host = self.server;
    id.script = self.filename;
  } catch {
    /* keep the defaults; `hello` is a nicety, not a correctness dependency */
  }
  try {
    const api = ns as unknown as Record<string, (...a: unknown[]) => unknown>;
    id.bitnode = (api["getResetInfo"]() as { currentNode: number }).currentNode;
  } catch {
    /* as above */
  }
  try {
    // The `ns` Proxy implements `ownKeys` and `getOwnPropertyDescriptor` (`APIWrapper.ts:43-52`),
    // so this SHOULD enumerate — but proxy invariants are fiddly and this was read from source, not
    // run (design §12 item 1). If it comes back empty the field ships as [] and clients fall back
    // to the SDK's generated manifest. A degraded nicety, not a design change.
    id.namespaces = Object.keys(ns as unknown as object);
  } catch {
    /* as above */
  }
  return id;
}

/**
 * Recover a top-level `"id"` from raw text WITHOUT parsing it, for the two rejections that happen
 * before `JSON.parse` (oversize frame, rate limit).
 *
 * IT ONLY MATCHES AT NESTING DEPTH 1, and that restriction is the whole point. `ns.call` args are
 * arbitrary JSON, so a naive scan would happily pull `"id":"c1:3"` out of a *payload* and answer a
 * genuinely in-flight request with someone else's error — two responses for one id, which is the
 * exact failure `protocol.ts` refuses to commit on the parse-error path. Depth-1 keys are top-level
 * members and cannot come from user data.
 *
 * IT SCANS THE WHOLE FRAME. An earlier draft capped the scan at the first 200 characters, which
 * made the primary caller — the >1 MB oversize-frame path — fail by construction for any client
 * that serializes `id` AFTER `params`. That is not an exotic ordering: it is the ordering in the
 * JSON-RPC 2.0 spec's own examples, and what Python's `json.dumps` emits from a dict written that
 * way. Instead of the specified `-32600` carrying the client's id, one oversize `ns.write` closed
 * the socket with 4413, hanging every in-flight request with no response. The safety property is
 * the DEPTH-1 restriction, not the length cap — depth-1 keys are top-level members and cannot come
 * from user data, at 200 characters or at a megabyte. Cost is a linear character walk, far cheaper
 * than the `JSON.parse` this exists to avoid, and string VALUES are skipped rather than copied.
 *
 * Returns `null` when nothing certain is found, which makes the caller close the socket (4413) or
 * emit a connection-level `id: null` rather than guess.
 */
export function cheapId(raw: string): RpcId | null {
  const s = raw;
  let depth = 0;
  let i = 0;

  const skipSpace = (): void => {
    while (i < s.length && (s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r")) i++;
  };
  /**
   * Reads a string token starting at the opening quote. Returns null if it is truncated.
   *
   * `maxCapture` bounds what is MATERIALIZED, not what is scanned — the index always walks the
   * whole token, so depth tracking stays correct. Key probes pass 3, which is enough to tell `id`
   * (2 chars) from anything longer without building a copy of a megabyte string value.
   */
  const readString = (maxCapture: number): string | null => {
    i++; // opening quote
    let out = "";
    while (i < s.length) {
      const ch = s[i];
      if (ch === "\\") {
        if (out.length < maxCapture) out += s[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        return out;
      }
      if (out.length < maxCapture) out += ch;
      i++;
    }
    return null;
  };

  while (i < s.length) {
    const c = s[i];
    if (c === '"') {
      const tok = readString(3);
      if (tok === null) return null;
      if (depth === 1 && tok === "id") {
        skipSpace();
        if (s[i] !== ":") return null; // it was a value, not the id key
        i++;
        skipSpace();
        if (s[i] === '"') {
          const v = readString(Number.MAX_SAFE_INTEGER);
          return v === null ? null : v;
        }
        // Bounded slice: no numeric literal is 32 characters long, and slicing the tail of a
        // megabyte frame to feed a regex would undo the point of not parsing it.
        const m = /^-?\d+(?:\.\d+)?/.exec(s.slice(i, i + 32));
        return m === null ? null : Number(m[0]);
      }
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    i++;
  }
  return null;
}
