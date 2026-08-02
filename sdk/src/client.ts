/**
 * client.ts — the ergonomic layer: a connected game, its typed `ns`, and keyed snapshots.
 *
 * `BitWireSession` is the protocol. This is the part you actually want to use. Everything here is
 * sugar over the six wire methods and none of it needs anything the dispatcher does not already
 * publish — which is the design's whole thesis about where ergonomics belong (§1, §9.3).
 *
 * THE SNAPSHOT SUGAR, and why it is typed rather than stringly:
 *
 *     const dash = await game.every(1000, {
 *       player: (ns) => ns.getPlayer(),
 *       home:   (ns) => ns.getServerMoneyAvailable("home"),
 *       procs:  (ns) => ns.ps("home"),
 *     }, { dedupe: true });
 *
 *     dash.on("tick", (t) => console.log(t.values.player.skills.hacking, t.values.home));
 *
 * Each lambda runs once against a recording proxy, which captures its dotted path and arguments
 * without sending anything (see `ns.ts`). The captured specs become the `ns.every` call array, and
 * because the lambda's own return type survives, `t.values.player` is a `Player` and not `unknown`.
 * The wire never learns that "player" was a name — `ns.every` has no idea what a snapshot is, the
 * peer sends calls, and this is where the two views are reconciled.
 *
 * FAULT ISOLATION SURVIVES THE MAPPING. `ns.every` results are per-call fault-isolated: one bad
 * path does not kill the batch (§4.7). So a keyed tick carries `values` for the entries that
 * worked and `errors` for the ones that did not, rather than throwing the whole tick away.
 */

import { Emitter } from "./emitter";
import type { RemoteNS } from "./generated";
import { LogTail, type LogDelta } from "./logTail";
import { buildNs, createRecorder, type CallSpec } from "./ns";
import type { HelloResult, RpcId } from "./protocol";
import { CloseCode } from "./protocol";
import type { BitWireSession } from "./session";
import type { Gap, Subscription, Tick } from "./subscription";

/** One entry of a keyed snapshot: a lambda that makes exactly one ns call. */
export type SnapshotSpec = Record<string, (ns: RemoteNS) => unknown>;

/** The values a snapshot yields, keyed the same way the spec was, with the promises unwrapped. */
export type SnapshotOf<S extends SnapshotSpec> = { [K in keyof S]: Awaited<ReturnType<S[K]>> };

/** One received tick of a keyed snapshot. */
export interface KeyedTick<S extends SnapshotSpec> {
  sub: string;
  gen: number;
  seq: number;
  /** The game's clock at evaluation time. */
  t: number;
  /**
   * The entries that succeeded. Entries that failed this tick are absent — check `errors`. Typed as
   * fully populated because that is the overwhelmingly common case; a per-entry failure is a
   * -32000 from the game and belongs in `errors`, not in a pile of `| undefined` at every call site.
   */
  values: SnapshotOf<S>;
  /** The entries that failed, keyed the same way. Empty object when everything worked. */
  errors: Partial<Record<keyof S, { code: number; message: string; data?: unknown }>>;
  /** Null on the first tick of a generation. Otherwise: what was suppressed since the last one. */
  gap: Gap | null;
}

export interface KeyedSubscriptionEvents<S extends SnapshotSpec> {
  tick: KeyedTick<S>;
  gap: Gap;
  closed: { reason: "closed" | "connection" };
}

/** A keyed snapshot subscription. Wraps the positional `Subscription` underneath. */
export class KeyedSubscription<S extends SnapshotSpec> extends Emitter<KeyedSubscriptionEvents<S>> {
  /** The subscription id, which is also its `cancel` target. */
  readonly sub: string;
  /** The EFFECTIVE interval, clamped up to the server's `minIntervalMs`. Not what you asked for. */
  readonly intervalMs: number;

  constructor(
    private readonly inner: Subscription,
    private readonly keys: ReadonlyArray<keyof S & string>,
  ) {
    super();
    this.sub = inner.sub;
    this.intervalMs = inner.intervalMs;

    inner.on("tick", (tick: Tick) => this.emit("tick", this.mapTick(tick)));
    inner.on("gap", (gap) => this.emit("gap", gap));
    inner.on("closed", (payload) => this.emit("closed", payload));
  }

  get gen(): number {
    return this.inner.gen;
  }

  get isOpen(): boolean {
    return this.inner.isOpen;
  }

  /** The positional subscription underneath, for anything this wrapper does not expose. */
  get raw(): Subscription {
    return this.inner;
  }

  close(): Promise<void> {
    return this.inner.close();
  }

  private mapTick(tick: Tick): KeyedTick<S> {
    const values: Record<string, unknown> = {};
    const errors: Record<string, { code: number; message: string; data?: unknown }> = {};
    // Positional alignment is the contract: results[i] is the answer to calls[i], always.
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i];
      const entry = tick.results[i];
      if (!entry) continue;
      if (entry.ok) values[key] = entry.value;
      else errors[key] = entry.error;
    }
    return {
      sub: tick.sub,
      gen: tick.gen,
      seq: tick.seq,
      t: tick.t,
      values: values as SnapshotOf<S>,
      errors: errors as Partial<Record<keyof S, { code: number; message: string; data?: unknown }>>,
      gap: tick.gap,
    };
  }
}

/** A live log tail: an `ns.every` over `getScriptLogs` plus the suffix-match differ. */
export interface LogTailSubscription {
  readonly sub: string;
  readonly intervalMs: number;
  on(event: "lines", listener: (delta: LogDelta) => void): void;
  close(): Promise<void>;
}

/** A connected, authenticated game. Handed to you by `waitForGame()`. */
export class Game {
  /** The full typed ns surface. Every method is one `ns.call` with its dotted path. */
  readonly ns: RemoteNS;
  /** Everything the game published about itself at handshake time. */
  readonly info: HelloResult;

  private subCounter = 0;

  constructor(
    readonly session: BitWireSession,
    info: HelloResult,
  ) {
    this.info = info;
    this.ns = buildNs(session);
  }

  /** The BitNode this session is in. Useful for gating a UI — §2.2 is honest that most of the ns
   *  surface is locked behind Source-Files and the game, not BitWire, is what enforces that. */
  get bitnode(): number {
    return this.info.bitnode;
  }

  /**
   * Subscribe to a keyed snapshot.
   *
   * `intervalMs` below the server's `minIntervalMs` is clamped, not rejected; read the effective
   * value back off the returned subscription. Blocking, unbounded and unreachable paths are refused
   * at subscribe time with no `allowBlocking` escape — a timer firing `ns.weaken` every second is a
   * channel-death machine and there is no legitimate use (§4.7).
   */
  async every<S extends SnapshotSpec>(
    intervalMs: number,
    spec: S,
    options: { dedupe?: boolean; sub?: string } = {},
  ): Promise<KeyedSubscription<S>> {
    const keys = Object.keys(spec) as Array<keyof S & string>;
    if (keys.length === 0) throw new Error("every(): the snapshot spec is empty");

    const calls: CallSpec[] = [];
    for (const key of keys) {
      const recorder = createRecorder();
      spec[key](recorder.ns);
      calls.push(recorder.take(key));
    }

    this.subCounter += 1;
    const subId = options.sub ?? `snapshot/${this.subCounter}`;
    const inner = await this.session.everyRaw(subId, intervalMs, calls, { dedupe: options.dedupe });
    return new KeyedSubscription<S>(inner, keys);
  }

  /**
   * Tail one script's logs.
   *
   * This is not a feature of the protocol. It is `ns.every` over `getScriptLogs` — which costs 0 GB
   * and is synchronous — plus the suffix-match differ in `logTail.ts`. The game ships whole arrays
   * every tick on purpose; see that file for why a line-counting differ in the game would be wrong.
   */
  async tail(
    pid: number,
    options: { intervalMs?: number; sub?: string } = {},
  ): Promise<LogTailSubscription> {
    const differ = new LogTail();
    const listeners: Array<(delta: LogDelta) => void> = [];
    const sub = await this.every(
      options.intervalMs ?? 500,
      { logs: (ns) => ns.getScriptLogs(pid) },
      // `dedupe` is exactly right here: an unchanged log buffer is an empty delta, so suppressing
      // it server side saves a frame and changes nothing observable.
      { dedupe: true, sub: options.sub ?? `tail/${pid}` },
    );

    sub.on("tick", (tick) => {
      const lines = tick.values.logs;
      if (!Array.isArray(lines)) return;
      const delta = differ.push(lines as string[]);
      if (delta.added.length === 0 && !delta.gap) return;
      for (const listener of listeners) listener(delta);
    });

    return {
      sub: sub.sub,
      intervalMs: sub.intervalMs,
      on(event: "lines", listener: (delta: LogDelta) => void): void {
        if (event === "lines") listeners.push(listener);
      },
      close: () => sub.close(),
    };
  }

  /** Raw escape hatch: any path, any args, any options, no generated binding required. */
  call(path: string, args: readonly unknown[] = [], options?: Parameters<BitWireSession["call"]>[2]): Promise<unknown> {
    return this.session.call(path, args, options);
  }

  /** Cancel a request id or a subscription id. They share one namespace per connection (§4.8). */
  cancel(target: RpcId, kind?: "request" | "sub"): ReturnType<BitWireSession["cancel"]> {
    return this.session.cancel(target, kind);
  }

  close(code: number = CloseCode.NORMAL, reason = "client closed"): void {
    this.session.close(code, reason);
  }
}
