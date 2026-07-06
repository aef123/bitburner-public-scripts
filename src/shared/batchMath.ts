import { NS } from "../../NetScriptDefinitions";

/**
 * HWGW batch math shared by batch-manager.js (server sizing) and
 * batch-controller.js (batch scheduling).
 *
 * RAM NOTE: this module is imported by the per-host controller, so it must only
 * reference cheap ns functions. It uses ns.hackAnalyze (1.0 GB) and
 * ns.growthAnalyze (1.0 GB) — nothing else. Keep it that way; anything pricier
 * (getServer, getPlayer, formulas feature-detection) belongs in the manager.
 *
 * See docs/superpowers/specs/2026-07-05-hwgw-batcher-design.md for the model.
 */

/** Security added per hack thread (ServerFortifyAmount). */
export const HACK_SEC_PER_THREAD = 0.002;
/** Security added per grow thread (2x fortify). */
export const GROW_SEC_PER_THREAD = 0.004;
/** Security removed per weaken thread (ServerWeakenAmount). */
export const WEAKEN_SEC_PER_THREAD = 0.05;
/** Extra grow/weaken threads (fraction) to absorb rounding and small drift. */
export const GROW_BUFFER = 1.1;
/** Smallest hack fraction worth batching — below this a host/target pairing is pointless. */
export const MIN_HACK_FRACTION = 0.005;

/** Thread counts for one HWGW batch, in launch order. */
export interface BatchThreads {
  hack: number;
  weaken1: number;
  grow: number;
  weaken2: number;
  /** The money fraction the hack threads will actually steal (≤ requested). */
  fraction: number;
}

/** Per-thread RAM cost of each worker script, measured with ns.getScriptRam. */
export interface WorkerRams {
  hack: number;
  grow: number;
  weaken: number;
}

/**
 * Thread counts for one batch that skims `fraction` of the target's money.
 * Uses live analyze values, so call it when the target is PREPPED (money at
 * max, security at min) for accurate numbers; on an unprepped server the
 * results overestimate hack threads (per-thread steal is lower at high
 * security), which is fine for conservative sizing.
 * Returns null if the target can't be hacked at all right now.
 */
export function computeBatchThreads(ns: NS, target: string, fraction: number): BatchThreads | null {
  const perThread = ns.hackAnalyze(target);
  if (perThread <= 0) return null;
  const hack = Math.max(1, Math.floor(fraction / perThread));
  // What those threads really steal — grow must refill THIS, capped so the
  // regrow multiplier below stays finite.
  const actual = Math.min(hack * perThread, 0.99);
  const grow = Math.max(1, Math.ceil(ns.growthAnalyze(target, 1 / (1 - actual)) * GROW_BUFFER));
  const weaken1 = Math.max(1, Math.ceil((hack * HACK_SEC_PER_THREAD) / WEAKEN_SEC_PER_THREAD));
  const weaken2 = Math.max(1, Math.ceil((grow * GROW_SEC_PER_THREAD) / WEAKEN_SEC_PER_THREAD));
  return { hack, weaken1, grow, weaken2, fraction: actual };
}

/** Total RAM one batch consumes across its four workers. */
export function batchRam(threads: BatchThreads, rams: WorkerRams): number {
  return (
    threads.hack * rams.hack +
    threads.grow * rams.grow +
    (threads.weaken1 + threads.weaken2) * rams.weaken
  );
}

// NOTE: op scheduling is NOT computed here. Workers self-schedule: the
// controller passes each worker the absolute performance.now() time its op
// should land, and the worker computes its own additionalMsec at invoke
// (duration read and call are adjacent statements, so no landing can slip
// between them and skew the padding). See batch-controller.ts pipeline().
