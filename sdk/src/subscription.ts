/**
 * subscription.ts — one live `ns.every` subscription, and the gap accounting that goes with it.
 *
 * THE COUNTER CONTRACT (design §4.7), because getting it wrong here makes the numbers lie:
 *
 *   - `seq` increments on every EVALUATED tick, emitted or not. It is monotonic per subscription
 *     and it WILL show gaps in the received stream. That is not loss; it is the mechanism.
 *   - A suppressed tick increments EXACTLY ONE counter, never two, in a fixed order: `stalled`
 *     first, then `dropped` (backpressure), then `dedup`. A tick that is both unchanged and
 *     backpressured counts as `dropped`, full stop.
 *   - So, for any two consecutive received ticks of the SAME generation:
 *
 *         seq(n) − seq(n−1) − 1 == dedup(n) + dropped(n) + stalled(n)
 *
 *     That identity is machine-checkable, and this class checks it. A violation means the client
 *     and the dispatcher disagree about the protocol, which is worth surfacing loudly rather than
 *     quietly producing plausible-looking numbers.
 *
 * REPLACEMENT AND `gen`. Re-issuing `ns.every` with an existing `sub` REPLACES it. `seq` is never
 * reset across a replacement — a relay's resync-after-reconnect is a blind replay and relies on
 * the gap identity surviving it — but `gen` bumps. So the identity holds only WITHIN one `gen`,
 * and the first tick of a new generation has no gap to report. `gap` is `null` there, deliberately,
 * rather than a misleading zero.
 *
 * STALE TICKS. The dispatcher drops a queued tick whose `gen` no longer matches before emitting it,
 * so these should not normally arrive. Clients must tolerate one anyway (§4.7 rule 3): a frame can
 * already be sitting in the socket's send buffer when the cancel is processed. One that arrives is
 * counted and discarded, never delivered.
 */

import { Emitter } from "./emitter";
import type { TickEntry, TickParams } from "./protocol";
import { revive } from "./revive";

/** How many tick opportunities were suppressed since the previous received tick, and why. */
export interface Gap {
  /** Suppressed because nothing changed (only possible with `dedupe: true`). */
  dedup: number;
  /** Suppressed because the game's outbound socket buffer was over `maxBufferedBytes`. */
  dropped: number;
  /** Skipped because a tick for this sub was already queued or running, or the timer budget was full. */
  stalled: number;
  /** `dedup + dropped + stalled` — equal to the raw `seq` gap when the protocol is being honoured. */
  total: number;
}

/** One received tick, with `results[].v` already run through the sentinel reviver. */
export interface Tick {
  sub: string;
  gen: number;
  seq: number;
  /** The game's clock at evaluation time, in ms. */
  t: number;
  /** Positionally aligned with the subscription's `calls`. Per-call fault-isolated. */
  results: ReadonlyArray<ResolvedEntry>;
  /** Null on the first tick of a generation — there is nothing to measure a gap against. */
  gap: Gap | null;
}

/** One entry of a tick batch. One bad path does not kill the batch, so failures are per-entry. */
export type ResolvedEntry =
  | { ok: true; value: unknown; encoded?: string[]; elided?: string[] }
  | { ok: false; error: { code: number; message: string; data?: unknown } };

export interface SubscriptionEvents {
  tick: Tick;
  /** Fires alongside `tick` whenever anything was suppressed. Convenience over `tick.gap`. */
  gap: Gap;
  /** The counter identity did not hold. The client and the dispatcher disagree; investigate. */
  desync: { sub: string; gen: number; expected: number; reported: number; tick: Tick };
  /** The subscription was torn down, locally or by the connection going away. */
  closed: { reason: "closed" | "connection" };
}

/** What `Subscription` needs from the session. Kept narrow so the class is testable standalone. */
export interface SubscriptionHost {
  cancelSub(subId: string): Promise<void>;
  forgetSub(subId: string): void;
}

export class Subscription extends Emitter<SubscriptionEvents> {
  /** The client-chosen subscription id. Also the `cancel` target. */
  readonly sub: string;
  /** The EFFECTIVE interval, clamped up to the server's `minIntervalMs` — not what you asked for. */
  readonly intervalMs: number;
  /** How many calls are in the batch. `results` always has exactly this length. */
  readonly size: number;

  private currentGen: number;
  private lastSeq: number | null = null;
  private open = true;
  private staleTicks = 0;

  constructor(
    private readonly host: SubscriptionHost,
    sub: string,
    intervalMs: number,
    size: number,
    gen: number,
  ) {
    super();
    this.sub = sub;
    this.intervalMs = intervalMs;
    this.size = size;
    this.currentGen = gen;
  }

  /** The generation currently in force. Bumps every time this sub is replaced. */
  get gen(): number {
    return this.currentGen;
  }

  /** Ticks discarded because they belonged to a superseded generation. Should stay at or near 0. */
  get discardedStaleTicks(): number {
    return this.staleTicks;
  }

  get isOpen(): boolean {
    return this.open;
  }

  /** @internal The session re-issued `ns.every` for this sub and the server bumped `gen`. */
  noteReplaced(gen: number): void {
    this.currentGen = gen;
    // `seq` is NOT reset — the dispatcher does not reset it either — but the baseline is dropped,
    // because the identity is only asserted within a generation.
    this.lastSeq = null;
  }

  /** @internal Called by the session for every `ns.tick` frame carrying this sub id. */
  deliver(params: TickParams): void {
    if (!this.open) return;
    if (params.gen !== this.currentGen) {
      // Belt and braces. The dispatcher drops these before emitting; one can still be in flight.
      this.staleTicks++;
      return;
    }

    const results = params.results.map(resolveEntry);
    let gap: Gap | null = null;
    if (this.lastSeq !== null) {
      gap = {
        dedup: params.dedup,
        dropped: params.dropped,
        stalled: params.stalled,
        total: params.dedup + params.dropped + params.stalled,
      };
    }
    // What the raw `seq` jump says was missed, independently of what the counters claim.
    const seqGap = params.seq - (this.lastSeq ?? params.seq) - 1;
    this.lastSeq = params.seq;

    const tick: Tick = {
      sub: this.sub,
      gen: params.gen,
      seq: params.seq,
      t: params.t,
      results,
      gap,
    };

    if (gap !== null && gap.total !== seqGap) {
      this.emit("desync", { sub: this.sub, gen: params.gen, expected: seqGap, reported: gap.total, tick });
    }

    this.emit("tick", tick);
    if (gap !== null && gap.total > 0) this.emit("gap", gap);
  }

  /** @internal The connection went away. Subscriptions are connection-scoped (§5.6). */
  noteConnectionLost(): void {
    if (!this.open) return;
    this.open = false;
    this.emit("closed", { reason: "connection" });
  }

  /**
   * Tear the subscription down. Sends `cancel`, which answers `state:"unsubscribed"` and discards
   * any tick already queued for it server side.
   */
  async close(): Promise<void> {
    if (!this.open) return;
    this.open = false;
    this.host.forgetSub(this.sub);
    this.emit("closed", { reason: "closed" });
    await this.host.cancelSub(this.sub);
  }
}

function resolveEntry(entry: TickEntry): ResolvedEntry {
  if (entry.ok) {
    const out: ResolvedEntry = { ok: true, value: revive(entry.v) };
    if (entry.encoded) out.encoded = entry.encoded;
    if (entry.elided) out.elided = entry.elided;
    return out;
  }
  return { ok: false, error: { code: entry.e.code, message: entry.e.message, data: entry.e.data } };
}
