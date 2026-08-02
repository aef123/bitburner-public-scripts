/**
 * job.ts — the handle returned by every `.detached()` call.
 *
 * A `Job<T>` is a thenable that also carries the things a detached call has and an inline one does
 * not: the worker pid, and a cancel that genuinely works.
 *
 * WHY DETACHED CALLS ARE THE ONLY CANCELLABLE ONES. `ws.delayReject` has exactly one caller in the
 * whole engine and it is `killWorkerScript` (`killWorkerScript.ts:63-64`). There is no
 * script-facing abort. An inline `ns.weaken` cannot be stopped by anything short of its own
 * deadline expiring, and `cancel` on one answers `state:"unavailable"` and says so (§4.8).
 * `detach:true` runs the call in an `ns.exec`'d worker, and `ns.kill(pid)` on that worker is a real
 * cancellation. That is the entire reason the detached path exists.
 *
 * It implements `Promise<T>` structurally rather than extending it. Subclassing `Promise` drags in
 * `Symbol.species` semantics — every `.then()` would try to construct another `Job` through the
 * subclass constructor, which has nothing to do with a second RPC. Delegating three methods is
 * clearer and does not surprise anyone.
 */

import { Emitter } from "./emitter";
import type { RpcId } from "./protocol";

export interface JobEvents {
  /** Fires once, when `ns.started` arrives. Never fires if `ns.exec` refused (-32002). */
  started: number;
}

/**
 * A detached `ns.call` in flight.
 *
 * The generated surface declares `.detached()` as returning `Job<T> extends Promise<T>`; this class
 * satisfies that structurally.
 */
export class Job<T> extends Emitter<JobEvents> implements Promise<T> {
  readonly [Symbol.toStringTag] = "Promise";

  /** The id this call was sent under. Also the `cancel` target — ids and sub ids share a namespace. */
  readonly id: RpcId;

  /** The worker pid, once `ns.started` arrives. Rejects if the job settles without ever starting. */
  readonly pid: Promise<number>;

  private readonly settled: Promise<T>;
  private readonly canceller: (id: RpcId) => Promise<void>;
  private resolvePid!: (pid: number) => void;
  private rejectPid!: (e: unknown) => void;
  private pidSettled = false;

  constructor(id: RpcId, settled: Promise<T>, canceller: (id: RpcId) => Promise<void>) {
    super();
    this.id = id;
    this.settled = settled;
    this.canceller = canceller;
    this.pid = new Promise<number>((resolve, reject) => {
      this.resolvePid = resolve;
      this.rejectPid = reject;
    });
    // Nothing may await `pid` — an unhandled rejection on a promise the caller never asked for
    // would crash a Node process for no reason.
    this.pid.catch(() => undefined);

    // If the call settles without ever starting, `pid` must not hang forever.
    void this.settled.then(
      () => this.failPid(new Error(`job ${String(id)} finished without an ns.started notification`)),
      (e) => this.failPid(e),
    );
  }

  /** @internal Called by the session when `ns.started {id, pid}` arrives. */
  noteStarted(pid: number): void {
    if (this.pidSettled) return;
    this.pidSettled = true;
    this.resolvePid(pid);
    this.emit("started", pid);
  }

  private failPid(e: unknown): void {
    if (this.pidSettled) return;
    this.pidSettled = true;
    this.rejectPid(e);
  }

  /**
   * `ns.kill` the worker. The `cancel` request gets its own response and the job itself then
   * rejects with -32003 — two responses, both required, so neither pending table is left dangling
   * (§4.8).
   */
  cancel(): Promise<void> {
    return this.canceller(this.id);
  }

  then<A = T, B = never>(
    onfulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.settled.then(onfulfilled, onrejected);
  }

  catch<B = never>(onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<T | B> {
    return this.settled.catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<T> {
    return this.settled.finally(onfinally);
  }
}
