/**
 * session.ts — one BitWire connection, peer side. The JSON-RPC client proper.
 *
 * WHO DIALS WHOM. The game is the WebSocket CLIENT and this package is the SERVER. Browsers cannot
 * listen on a port, so the in-game script dials out to exactly one peer (design §1). That inverts
 * the usual shape: a `BitWireSession` does not connect to anything and has no reconnect loop of
 * its own. It is handed a transport that is already open, it drives the protocol over it, and when
 * the socket goes away it settles everything in flight and stops. Re-accepting the next connection
 * is the listener's job — see `listen.ts`.
 *
 * THE TRANSPORT SEAM is the reason this file is testable. `SessionTransport` is two methods. Every
 * test in `sdk/test/` drives a real session over a fake socket with no `ws`, no network, and no
 * game — which is what §11 means by the SDK being fully testable off-game.
 *
 * THE FIVE RULES THIS FILE EXISTS TO IMPLEMENT (design §9.3):
 *
 *   1. `id: null` IS A CONNECTION-LEVEL FAULT, NEVER A REQUEST RESULT. It is never matched against
 *      the pending table. `parseInbound` makes this structural — a null-id frame comes back as a
 *      `fault`, not a `response`, so there is no code path that could look it up. The reason is not
 *      pedantry: `ns.call` args are arbitrary JSON, so a truncated frame whose string payload
 *      contains `"id":"c1:3"` is trivially reachable, and correlating a -32700 against it would
 *      resolve a genuinely in-flight request from a parse error and then discard the real response.
 *   2. REFUSE `plain` unless the operator explicitly opted in. `plain` puts the token on the wire.
 *   3. TEAR DOWN IF NO `session.ping` ARRIVES in `2 × keepaliveMs + slack`. Browser JavaScript
 *      cannot send or observe WebSocket ping/pong control frames, so a peer that dies without a FIN
 *      leaves the socket in `readyState === 1` forever. The application-level keepalive is the only
 *      liveness signal either side gets, and this is its peer half.
 *   4. SET `detach:true` FOR BLOCKING PATHS, and REFUSE UNBOUNDED ONES LOCALLY. Both come from the
 *      generated manifest, which is derived from the same `paths.ts` the dispatcher guards on.
 *   5. RESPECT THE PUBLISHED `maxInboundPerSec`. Every limit in `hello.limits` is enforced server
 *      side, and a rejected request still costs a response frame — so exceeding the rate does not
 *      just fail, it amplifies 1:1 into the buffer that backpressure exists to protect.
 *
 * EXACTLY ONE SETTLEMENT PER REQUEST, on this side too. Every pending entry is settled by a
 * response, by a local refusal, or by `handleClose` — never by nothing. That is the peer-side
 * mirror of the dispatcher's one-response-per-id contract, and it is what stops a dropped socket
 * from leaving a caller awaiting a promise that can no longer settle.
 */

import { Emitter } from "./emitter";
import {
  BitWireClosedError,
  BitWireError,
  BitWireHandshakeError,
  BitWirePlainAuthRefusedError,
  BitWireRemoteError,
  BitWireUnreachableError,
  BitWireWouldBlockError,
} from "./errors";
import { Job } from "./job";
import { METHODS, type MethodSpec } from "./generated";
import {
  Code,
  CloseCode,
  SUPPORTED_PROTOCOLS,
  notification,
  parseInbound,
  request,
  type CancelResult,
  type HelloResult,
  type RpcId,
  type SessionEnd,
  type SessionReady,
  type TickParams,
  type WireError,
} from "./protocol";
import { revive } from "./revive";
import { Subscription, type SubscriptionHost } from "./subscription";

/** The two things a session needs from whatever is holding the socket. */
export interface SessionTransport {
  send(frame: string): void;
  close(code: number, reason: string): void;
}

/** Per-call overrides. Mirrors the `ns.call` params table in §4.5. */
export interface CallOptions {
  /** Run in an `ns.exec`'d worker on home. Set automatically for blocking paths. */
  detach?: boolean;
  /** Accept that an inline blocking or unbounded call stalls the whole channel. */
  allowBlocking?: boolean;
  /** Deadline in ms. Server defaults: 30000 inline, 300000 detached. */
  timeoutMs?: number;
}

export interface SessionOptions {
  /** The shared secret from `home:remote-api.token.txt`. Never sent; only HMAC'd over the nonce. */
  token: string;
  /**
   * Opt in to `plain` auth, which sends the token in cleartext. Only ever offered when the game's
   * page context has no `crypto.subtle` — a self-hosted plain-http deployment. Default false, and
   * §4.4 makes refusing it the normative peer behaviour.
   */
  allowPlain?: boolean;
  /** Prefix for generated request ids. A relay namespaces by prefixing; this is where it starts. */
  idPrefix?: string;
  /** Reported to the game in `hello.params.client`, purely for its log. */
  clientName?: string;
  clientVersion?: string;
  /** Added to `2 × keepaliveMs` before declaring the connection dead. Default 5000. */
  keepaliveSlackMs?: number;
  /**
   * Tear the connection down on a connection-level fault (an `id: null` response). §3.3 leaves this
   * to the peer — "log it; optionally tear down and reconnect". Default false: a fault is reported
   * and the connection is left alone, because a single malformed frame is not proof the session is
   * unusable and tearing down loses every subscription.
   */
  closeOnFault?: boolean;
  /** Disable the outbound rate limiter. Only sensible in tests. Default false. */
  disableRateLimit?: boolean;
  /** Injectable for tests. Defaults to `crypto.subtle` HMAC-SHA256, hex — identical to the game's. */
  hmac?: (token: string, nonce: string) => Promise<string>;
}

export interface SessionEvents {
  /** The handshake completed. Carries everything the game published about itself. */
  hello: HelloResult;
  /** A response arrived carrying `id: null`. NOT correlated against anything. */
  fault: WireError;
  /** A frame we could not make sense of at all. Reported rather than silently dropped. */
  garbage: { raw: string; why: string };
  /** The script is going away, with a reason. Distinguishes "died" from "the network died". */
  end: SessionEnd;
  /** A detached call got a pid. Also delivered to that call's `Job`. */
  started: { id: RpcId; pid: number };
  /** The connection is finished. Every pending call has already been rejected. */
  close: { code: number; reason: string };
  /** No `session.ping` inside `2 × keepaliveMs + slack`. The socket is being torn down. */
  stale: { sinceMs: number };
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  path: string | null;
}

const DEFAULT_KEEPALIVE_SLACK_MS = 5_000;
/** Used until `hello.limits` tells us the real one. Matches the dispatcher's default. */
const ASSUMED_KEEPALIVE_MS = 15_000;
const DEFAULT_MAX_INBOUND_PER_SEC = 200;

/** Path → flags, built once from the generated manifest. */
const SPECS: ReadonlyMap<string, MethodSpec> = new Map(METHODS.map((m) => [m.path, m]));

export class BitWireSession extends Emitter<SessionEvents> implements SubscriptionHost {
  private readonly transport: SessionTransport;
  private readonly opts: Required<Omit<SessionOptions, "hmac">> & { hmac: NonNullable<SessionOptions["hmac"]> };

  private nextId = 0;
  private readonly pending = new Map<RpcId, Pending>();
  private readonly jobs = new Map<RpcId, Job<unknown>>();
  private readonly subs = new Map<string, Subscription>();

  private hello: HelloResult | null = null;
  private helloResolve!: (value: HelloResult) => void;
  private helloReject!: (error: unknown) => void;
  private helloSettled = false;
  /** Set the first time a `session.ready` is honoured. See `handleNotify` for why it is one-shot. */
  private readySeen = false;
  private readonly helloPromise: Promise<HelloResult>;

  private closed = false;
  private closeInfo: { code: number; reason: string } | null = null;

  private stalenessTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPingAt = 0;

  // Outbound token bucket. Capacity comes from `hello.limits.maxInboundPerSec` once known.
  private bucketTokens = DEFAULT_MAX_INBOUND_PER_SEC;
  private bucketCapacity = DEFAULT_MAX_INBOUND_PER_SEC;
  private bucketLastRefill = Date.now();
  private readonly sendQueue: string[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(transport: SessionTransport, options: SessionOptions) {
    super();
    this.transport = transport;
    this.opts = {
      token: options.token,
      allowPlain: options.allowPlain ?? false,
      idPrefix: options.idPrefix ?? "c1",
      clientName: options.clientName ?? "bitburner-bitwire-client",
      clientVersion: options.clientVersion ?? "0.1.0",
      keepaliveSlackMs: options.keepaliveSlackMs ?? DEFAULT_KEEPALIVE_SLACK_MS,
      closeOnFault: options.closeOnFault ?? false,
      disableRateLimit: options.disableRateLimit ?? false,
      hmac: options.hmac ?? defaultHmacHex,
    };
    this.helloPromise = new Promise<HelloResult>((resolve, reject) => {
      this.helloResolve = resolve;
      this.helloReject = reject;
    });
    // Nobody is required to await `ready()`. Do not crash the process if nobody does.
    this.helloPromise.catch(() => undefined);
  }

  // =============================================================================================
  // public surface
  // =============================================================================================

  /** Resolves once the handshake completes; rejects if it cannot. */
  ready(): Promise<HelloResult> {
    return this.helloPromise;
  }

  /** Everything the game published about itself, or null before the handshake completes. */
  get info(): HelloResult | null {
    return this.hello;
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  /**
   * Invoke an ns path.
   *
   * The three local guards run BEFORE anything is sent, and all three raise an error carrying the
   * same wire code the dispatcher would have used, so a caller never has to know which side
   * refused:
   *   - unreachable path            -> `BitWireUnreachableError`  (-32005)
   *   - unbounded, no allowBlocking -> `BitWireWouldBlockError`   (-32006)
   *   - blocking, nothing specified -> `detach: true` is set for you, and the call is cancellable
   */
  call(path: string, args: readonly unknown[] = [], options: CallOptions = {}): Promise<unknown> {
    const spec = SPECS.get(path);
    const guard = this.guard(path, spec, options);
    if (guard) return Promise.reject(guard);
    const detach = options.detach ?? (spec?.blocking === true && options.allowBlocking !== true);
    if (detach) return this.detachedCall(path, args, options);
    return this.send("ns.call", this.callParams(path, args, options, false), path);
  }

  /**
   * Invoke an ns path in an `ns.exec`'d worker on home, returning a cancellable handle.
   *
   * Detached is the only cancellable mode, and there is no `host` parameter — workers run on home,
   * because `ns.exec` elsewhere needs the file there and `filesync` only ever pushes to home
   * (§2.3).
   */
  detached(path: string, args: readonly unknown[] = [], options: CallOptions = {}): Job<unknown> {
    const spec = SPECS.get(path);
    const guard = this.guard(path, spec, { ...options, detach: true });
    if (guard) {
      const failed = new Job<unknown>("<refused>", Promise.reject(guard), async () => undefined);
      // The rejection is the caller's to handle; do not let an unawaited handle crash the process.
      failed.catch(() => undefined);
      return failed;
    }
    return this.detachedCall(path, args, options);
  }

  /**
   * Read a non-function ns property — `args`, `pid`, `enums`.
   *
   * These three arrive via `additionalData` on the ns proxy (`APIWrapper.ts:12-13`) and are absent
   * from the RamCosts tree, so `getFunctionRamCost` cannot validate them. Routing them through
   * `ns.call` would earn a misleading -32601 forever; `ns.get` skips the validator (§4.3, §4.6).
   */
  get(path: string): Promise<unknown> {
    return this.send("ns.get", { path }, path);
  }

  /**
   * Replay a batch of `ns.call` specs on a timer.
   *
   * `intervalMs` below the server's `minIntervalMs` is CLAMPED, not rejected, and the effective
   * value is echoed back — so `subscription.intervalMs` is what you actually got, not what you
   * asked for. Re-issuing with an existing `sub` id replaces it: `seq` is preserved and `gen`
   * bumps.
   */
  async everyRaw(
    sub: string,
    intervalMs: number,
    calls: ReadonlyArray<{ path: string; args?: readonly unknown[] }>,
    options: { dedupe?: boolean } = {},
  ): Promise<Subscription> {
    const result = (await this.send("ns.every", {
      sub,
      intervalMs,
      dedupe: options.dedupe === true,
      calls: calls.map((c) => ({ path: c.path, args: c.args ?? [] })),
    })) as { sub: string; intervalMs: number; n: number; gen: number };

    const existing = this.subs.get(sub);
    if (existing) {
      existing.noteReplaced(result.gen);
      return existing;
    }
    const created = new Subscription(this, sub, result.intervalMs, result.n, result.gen);
    this.subs.set(sub, created);
    return created;
  }

  /**
   * Cancel an in-flight request id or a subscription id. They share ONE namespace per connection
   * (§4.8), which is what makes a relay's single prefixing rule safe; pass `kind` if you have
   * somehow used the same string for both and need out.
   *
   * `state:"unknown"` is a SUCCESS response, deliberately — a cancel for something already settled
   * should get a clean answer, not an error the caller has to classify.
   */
  async cancel(target: RpcId, kind?: "request" | "sub"): Promise<CancelResult> {
    const params: Record<string, unknown> = { target };
    if (kind) params.kind = kind;
    return (await this.send("cancel", params)) as CancelResult;
  }

  /** Close the connection deliberately. Pending calls reject; subscriptions emit `closed`. */
  close(code: number = CloseCode.NORMAL, reason = "client closed"): void {
    if (this.closed) return;
    this.transport.close(code, reason);
    this.handleClose(code, reason);
  }

  // =============================================================================================
  // inbound
  // =============================================================================================

  /** Feed one inbound frame. Never throws — a throw here would be a hung connection. */
  receive(raw: string): void {
    if (this.closed) return;
    const inbound = parseInbound(raw);

    switch (inbound.kind) {
      case "garbage":
        this.emit("garbage", { raw: inbound.raw, why: inbound.why });
        return;

      case "fault":
        // RULE 1. Reported, never correlated. `parseInbound` gives us no id to correlate with even
        // if we wanted to, which is the point.
        this.emit("fault", inbound.error);
        if (this.opts.closeOnFault) this.close(CloseCode.NORMAL, "protocol fault");
        return;

      case "notify":
        this.handleNotify(inbound.method, inbound.params);
        return;

      case "response": {
        const entry = this.pending.get(inbound.id);
        if (!entry) {
          // A response to something we already settled, or never sent. Not an error — a cancelled
          // request can race its own result — but worth surfacing.
          this.emit("garbage", { raw, why: `response for unknown id ${String(inbound.id)}` });
          return;
        }
        this.pending.delete(inbound.id);
        this.jobs.delete(inbound.id);
        if (inbound.frame.error) {
          entry.reject(new BitWireRemoteError(inbound.frame.error, entry.path));
          return;
        }
        // `result` is ALWAYS an object with a `value` key — never a bare value. That reserved
        // envelope is what lets `encoded`/`elided`/`tookMs` land later without a protocol bump,
        // and it distinguishes "returned null" from "returned nothing".
        entry.resolve(revive(inbound.frame.result?.value));
        return;
      }

      default:
        return;
    }
  }

  /** The socket went away. Settles everything in flight. Idempotent. */
  handleClose(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closeInfo = { code, reason };

    if (this.stalenessTimer !== null) clearTimeout(this.stalenessTimer);
    this.stalenessTimer = null;
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.sendQueue.length = 0;

    // Subscriptions are connection-scoped: the dispatcher clears `subs` on `onDown` (§5.6), so
    // they are gone whether we say so or not. The peer replays its `ns.every` frames after the
    // next handshake, which is a blind replay precisely because re-issuing replaces.
    for (const sub of this.subs.values()) sub.noteConnectionLost();
    this.subs.clear();

    // Nobody is left awaiting a promise that can no longer settle.
    const inFlight = [...this.pending.entries()];
    this.pending.clear();
    this.jobs.clear();
    for (const [id, entry] of inFlight) entry.reject(new BitWireClosedError(code, reason, id));

    if (!this.helloSettled) {
      this.helloSettled = true;
      this.helloReject(new BitWireClosedError(code, reason));
    }

    this.emit("close", { code, reason });
  }

  private handleNotify(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case "session.ready":
        // EXACTLY ONE per connection. `beginHandshake` answers with HMAC(token, PEER-CHOSEN nonce),
        // so honouring a second `session.ready` turns this side into a chosen-plaintext oracle over
        // the token for anything that got a socket open. The game sends this frame once; a peer
        // sending it twice is either broken or probing, and neither deserves a second proof.
        if (this.readySeen) return;
        this.readySeen = true;
        void this.beginHandshake(params as unknown as SessionReady);
        return;

      case "session.ping": {
        // RULE 3, first half: answer, and restart the liveness clock. The pong is a notification —
        // no id, no response, nothing to correlate.
        this.lastPingAt = Date.now();
        this.sendFrame(notification("session.pong", { t: params.t }), true);
        this.armStaleness();
        return;
      }

      case "ns.tick": {
        const tick = params as unknown as TickParams;
        const sub = this.subs.get(tick.sub);
        // A tick for a subscription we have already torn down. The dispatcher drops these before
        // emitting, but one can be in the send buffer already; discard it quietly (§4.7 rule 3).
        if (sub) sub.deliver(tick);
        return;
      }

      case "ns.started": {
        const id = params.id as RpcId;
        const pid = Number(params.pid);
        this.emit("started", { id, pid });
        this.jobs.get(id)?.noteStarted(pid);
        return;
      }

      case "session.end":
        // "killed" or "shutdown" — never "prestige", because the game side cannot produce one:
        // `prestigeWorkerScripts()` is the same entry point a manual kill uses, and atExit
        // callbacks run with zero arguments. Prestige is inferred by comparing `lastAugReset`
        // across sessions (§4.10).
        this.emit("end", params as unknown as SessionEnd);
        return;

      default:
        // Unknown notification methods MUST be ignored — that is the additive extension path, and
        // a future `bladeburner-events` feature lands with no version bump because of it (§4.2).
        return;
    }
  }

  // =============================================================================================
  // handshake
  // =============================================================================================

  private async beginHandshake(ready: SessionReady): Promise<void> {
    try {
      const protocols = Array.isArray(ready.protocols) ? ready.protocols : [];
      // Version negotiation is a LIST, not a scalar — the one field that cannot be fixed additively
      // later, since fixing it IS a breaking change to the frame that negotiates breaking changes.
      // Highest mutually supported wins.
      const chosen = [...protocols].sort((a, b) => b - a).find((p) => SUPPORTED_PROTOCOLS.includes(p));
      if (chosen === undefined) {
        throw new BitWireHandshakeError(
          `no mutually supported protocol: the game offers [${protocols.join(", ")}], ` +
            `this client speaks [${SUPPORTED_PROTOCOLS.join(", ")}]`,
          { offered: protocols, supported: SUPPORTED_PROTOCOLS },
        );
      }

      const offered = Array.isArray(ready.auth) ? ready.auth : [];
      let auth: Record<string, unknown>;
      if (offered.includes("hmac-sha256")) {
        auth = { method: "hmac-sha256", proof: await this.opts.hmac(this.opts.token, ready.nonce) };
      } else if (offered.includes("plain")) {
        // RULE 2. The game only ever offers `plain` alone, and only when `crypto.subtle` is absent
        // from its page context. Refusing by default is what keeps §1's "the token never crosses
        // the wire in cleartext" a property rather than a courtesy.
        if (!this.opts.allowPlain) throw new BitWirePlainAuthRefusedError(offered);
        auth = { method: "plain", token: this.opts.token };
      } else {
        throw new BitWireHandshakeError(`no supported auth method on offer: [${offered.join(", ")}]`, {
          offered,
        });
      }

      const result = (await this.send("hello", {
        protocol: chosen,
        auth,
        client: { name: this.opts.clientName, version: this.opts.clientVersion },
        want: ["ns.call", "ns.get", "ns.every", "cancel", "detach", "keepalive"],
      })) as HelloResult;

      this.hello = result;
      this.applyLimits(result);
      this.armStaleness();
      if (!this.helloSettled) {
        this.helloSettled = true;
        this.helloResolve(result);
      }
      this.emit("hello", result);
    } catch (e) {
      if (!this.helloSettled) {
        this.helloSettled = true;
        this.helloReject(e);
      }
      // The dispatcher already closes 4401 on a bad proof; closing here covers the cases it does
      // not know about, such as our own refusal of `plain`.
      this.close(CloseCode.UNAUTHORIZED, "handshake refused");
    }
  }

  /** RULE 5: shape outbound traffic to the ceiling the server published rather than discovering it. */
  private applyLimits(result: HelloResult): void {
    const rate = result.limits?.maxInboundPerSec;
    if (typeof rate === "number" && rate > 0) {
      this.bucketCapacity = rate;
      this.bucketTokens = Math.min(this.bucketTokens, rate);
    }
  }

  /**
   * RULE 3, second half. If no `session.ping` arrives inside `2 × keepaliveMs + slack`, the
   * connection is dead regardless of what the socket claims, and waiting on it is worse than a
   * visible disconnect.
   */
  private armStaleness(): void {
    if (this.stalenessTimer !== null) clearTimeout(this.stalenessTimer);
    const keepaliveMs = this.hello?.limits?.keepaliveMs ?? ASSUMED_KEEPALIVE_MS;
    const window = 2 * keepaliveMs + this.opts.keepaliveSlackMs;
    this.stalenessTimer = setTimeout(() => {
      this.emit("stale", { sinceMs: this.lastPingAt === 0 ? window : Date.now() - this.lastPingAt });
      this.close(CloseCode.PEER_UNRESPONSIVE, "no session.ping from the game");
    }, window);
    // Do not hold a Node process open just to watch a socket.
    (this.stalenessTimer as unknown as { unref?: () => void }).unref?.();
  }

  // =============================================================================================
  // outbound
  // =============================================================================================

  /** RULE 4: the three local guards, in the order the dispatcher applies its own. */
  private guard(path: string, spec: MethodSpec | undefined, options: CallOptions): BitWireError | null {
    if (spec?.unreachable) {
      return new BitWireUnreachableError(path, spec.unreachable.why, spec.unreachable.use);
    }
    if (spec?.unbounded && options.allowBlocking !== true && options.detach !== true) {
      return new BitWireWouldBlockError(
        path,
        "unbounded",
        `${path} has no bounded resolution; pass { allowBlocking: true } to accept that it may never return`,
      );
    }
    return null;
  }

  private callParams(
    path: string,
    args: readonly unknown[],
    options: CallOptions,
    detach: boolean,
  ): Record<string, unknown> {
    const params: Record<string, unknown> = { path, args: [...args] };
    if (detach) params.detach = true;
    if (options.allowBlocking === true) params.allowBlocking = true;
    if (typeof options.timeoutMs === "number") params.timeoutMs = options.timeoutMs;
    return params;
  }

  private detachedCall(path: string, args: readonly unknown[], options: CallOptions): Job<unknown> {
    const id = this.mintId();
    const settled = this.sendWithId(id, "ns.call", this.callParams(path, args, options, true), path);
    const job = new Job<unknown>(id, settled, async (target) => {
      await this.cancel(target, "request");
    });
    this.jobs.set(id, job);
    return job;
  }

  private mintId(): RpcId {
    this.nextId += 1;
    return `${this.opts.idPrefix}:${this.nextId}`;
  }

  private send(method: string, params: Record<string, unknown>, path: string | null = null): Promise<unknown> {
    return this.sendWithId(this.mintId(), method, params, path);
  }

  private sendWithId(
    id: RpcId,
    method: string,
    params: Record<string, unknown>,
    path: string | null,
  ): Promise<unknown> {
    if (this.closed) {
      const info = this.closeInfo ?? { code: CloseCode.NORMAL, reason: "closed" };
      return Promise.reject(new BitWireClosedError(info.code, info.reason, id));
    }
    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, path });
      try {
        this.sendFrame(request(id, method, params), method === "cancel" || method === "hello");
      } catch (e) {
        this.pending.delete(id);
        reject(e instanceof BitWireError ? e : new BitWireError(String(e), Code.INTERNAL, undefined, path));
      }
    });
  }

  /**
   * The outbound token bucket.
   *
   * `urgent` frames — `hello`, `cancel`, and `session.pong` — bypass the queue. Deferring a cancel
   * behind a backlog is exactly wrong: `cancel` is the thing a caller sends to get OUT of a
   * saturated channel, and the dispatcher gives it a separate budget server side for the same
   * reason (§5.1). A pong deferred past the keepalive window would fake a dead connection.
   */
  private sendFrame(frame: string, urgent = false): void {
    if (this.closed) return;
    if (this.opts.disableRateLimit || urgent) {
      this.transport.send(frame);
      return;
    }
    this.refill();
    if (this.bucketTokens >= 1 && this.sendQueue.length === 0) {
      this.bucketTokens -= 1;
      this.transport.send(frame);
      return;
    }
    this.sendQueue.push(frame);
    this.scheduleFlush();
  }

  private refill(): void {
    const t = Date.now();
    const elapsed = t - this.bucketLastRefill;
    if (elapsed <= 0) return;
    this.bucketLastRefill = t;
    this.bucketTokens = Math.min(this.bucketCapacity, this.bucketTokens + (elapsed / 1000) * this.bucketCapacity);
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null || this.closed) return;
    const waitMs = Math.max(1, Math.ceil(1000 / Math.max(1, this.bucketCapacity)));
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, waitMs);
    (this.flushTimer as unknown as { unref?: () => void }).unref?.();
  }

  private flush(): void {
    if (this.closed) return;
    this.refill();
    while (this.sendQueue.length > 0 && this.bucketTokens >= 1) {
      this.bucketTokens -= 1;
      this.transport.send(this.sendQueue.shift() as string);
    }
    if (this.sendQueue.length > 0) this.scheduleFlush();
  }

  // =============================================================================================
  // SubscriptionHost
  // =============================================================================================

  /** @internal */
  async cancelSub(subId: string): Promise<void> {
    if (this.closed) return;
    await this.cancel(subId, "sub");
  }

  /** @internal */
  forgetSub(subId: string): void {
    this.subs.delete(subId);
  }
}

/**
 * HMAC-SHA256(token, nonce), hex, lowercase — byte-identical to the game's `hmacHex` in
 * `dispatch.ts`, which the dispatcher compares against with a length-checked constant-time
 * equality. `crypto.subtle` is a global in Node 18+ and in every browser; there is no npm
 * dependency here and there is not going to be one.
 */
async function defaultHmacHex(token: string, nonce: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(token), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(nonce));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
