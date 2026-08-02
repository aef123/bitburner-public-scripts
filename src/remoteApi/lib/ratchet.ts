/**
 * ratchet.ts — RAM growth, ground-truthed off `ns.self()`. Design §6.3.
 *
 * One of exactly two files under `src/remoteApi/lib/` permitted to name `ns`
 * (`tools/assert-emit.mjs` enforces the other side of that rule). Everything here uses COMPUTED
 * access — `ns["self"]()`, never `ns.self()` — because the static analyzer walks
 * `MemberExpression.property` unconditionally and `addRef`s the bare name
 * (`RamCalculations.ts:436-440`), so `ns["self"]` is invisible to it while `ns.self` is not. The
 * `ramOverride` token in `remote-api.ts` short-circuits the walk entirely and makes this moot for
 * the shipped module graph, but the rule stands so this module stays safe if a non-overridden
 * script ever imports it.
 *
 * WHY WE READ THE ACCUMULATOR INSTEAD OF MODELLING IT. Dynamic RAM cannot be dodged:
 * `updateDynamicRam` (`NetscriptHelpers.tsx:482-521`) accumulates the real cost of every call and
 * on overflow throws AND calls `killWorkerScript` — uncatchably. Its own error text enumerates the
 * `ns['scan']` trick, so our computed-access dispatcher pays full price and knows it.
 *
 * The obvious implementation models the accumulator with a `Map<leafName, cost>`, mirroring the
 * engine's `dynamicLoadedFns` keying. That is coupled to an engine detail the game never promised,
 * it omits the 1.6 GB base the engine starts at, and it omits the dispatcher's own internal
 * `exec`/`kill`/`isRunning`. Any underestimate lets `ramOverride` "succeed" below actual usage and
 * makes the very next call a silent kill. So we do not model it — we READ it. `ns.self()` costs
 * 0 GB (`RamCostGenerator.ts:599`) and returns a `RunningScript` whose `dynamicRamUsage` is
 * `roundToTwo(ctx.workerScript.dynamicRamUsage)` (`NetscriptHelpers.tsx:862`), i.e. the live
 * accumulator.
 *
 * FIVE HAZARDS DIE HERE, and every one of them is a dead script if it is got wrong:
 *
 *   1. The omitted 1.6 GB base — `dynamicRamUsage` starts there, so reading it includes it.
 *   2. The dispatcher's own uncounted `exec`/`kill`/`isRunning` — already in the accumulator once
 *      called, because we read the accumulator.
 *   3. The `dynamicLoadedFns` leaf-name dedup — irrelevant when you never model it. If a future
 *      game version switches to full-path keying, `ns.self()` still reports the truth.
 *   4. `ramOverride`'s SILENT no-op. It returns the OLD `ramUsage` when the server has no room
 *      (`NetscriptFunctions.ts:1244-1252`). It does not throw. The return is compared against
 *      `needGb`, and a shortfall becomes a clean -32002 with the call NOT MADE.
 *   5. The converged-at-cap permanent refusal — the `ENGINE_MAX_GB` short-circuit below. Not
 *      hypothetical: `SF4Cost` makes each singularity leaf 32 GB without SF4 and there are 64 of
 *      them, so a heavy session reaches the clamp in normal use.
 *
 * And one throw-shape hazard, which is subtler than it looks: `getRamCost` throws a BARE STRING
 * for an undefined path (`RamCostGenerator.ts:760-763`) but a real `Error` for a namespace-only
 * path like `"singularity"` (`:773`). `catch (e) { e.message }` yields `undefined` on the first —
 * a plausible silent-empty-message bug. Everything is normalized through `String(e)` (this repo's
 * `metric-scraper.ts` idiom) and `thrown` records which arrived, so the peer sees it in
 * `data.thrown`.
 *
 * Not runnable. Imported by `remoteApi/lib/dispatch` and `src/remote-worker.ts`.
 */
import { NS } from "../../../NetScriptDefinitions";
import { Code } from "remoteApi/lib/protocol";

/**
 * Slack added on top of `needGb` when we do have to grow, so a run of cheap calls does not
 * ratchet once per call.
 */
export const HEADROOM = 4;

/**
 * `RamCostConstants.Max`, read from `c:/git/bitburner/src/Netscript/RamCostGenerator.ts:14`.
 *
 * That is a FORK checkout, so this constant is a reading and not a promise. Two things depend on
 * it — `--ram 1024` mode's unfailability proof (§6.4) and the short-circuit in `reserve` — and
 * neither is fatal if the game changes it: the failure mode is a -32002 refusal, not a dead
 * script. Re-read it on every game update. Design §12 item 7.
 */
export const ENGINE_MAX_GB = 1024;

/** `RamCostConstants.Base`. The floor `dynamicRamUsage` is initialised to (`WorkerScript.ts:41`). */
export const ENGINE_BASE_GB = 1.6;

/** Which of the two shapes `getFunctionRamCost` threw. Surfaces to the peer as `data.thrown`. */
export type ThrownShape = "string" | "Error";

/** The reservation succeeded. `tierGb` is the allocation the call will run under. */
export interface ReserveOk {
  ok: true;
  tierGb: number;
}

/**
 * The reservation was refused and THE CALL MUST NOT BE MADE. `code` is -32601 (no such ns path) or
 * -32002 (could not grow); the remaining fields are the `data` body for the error frame.
 */
export interface ReserveFail {
  ok: false;
  code: number;
  message: string;
  thrown?: ThrownShape;
  needGb?: number;
  haveGb?: number;
  capGb?: number;
}

export type ReserveResult = ReserveOk | ReserveFail;

/** The two members of `ns` this module touches, so tests can mock exactly this and no more. */
type RatchetNs = Pick<NS, "self" | "getFunctionRamCost" | "ramOverride">;

/**
 * Ensure the script's allocation covers `path`'s worst-case cost, growing it if it must.
 *
 * Returns `{ok:false}` rather than throwing, because the caller is the queue runner and a throw
 * there would take out an unrelated request. On `{ok:false}` the ns function must NOT be invoked —
 * that is the whole contract, and it is what turns a would-be uncatchable kill into a -32002 the
 * peer can act on.
 */
export function reserve(ns: RatchetNs, path: string, capGb: number): ReserveResult {
  let costGb: number;
  try {
    // 0 GB, takes the dotted path directly, and validates existence for free via
    // `throwOnUndefined` — which is why an unknown path can never go stale against the game build.
    costGb = (ns as unknown as Record<string, (p: string) => number>)["getFunctionRamCost"](path);
  } catch (e) {
    // BARE STRING for an undefined path, real Error for a namespace-only path. String(e) handles
    // both; `e.message` would be undefined on the first.
    return {
      ok: false,
      code: Code.NO_METHOD,
      message: String(e),
      thrown: e instanceof Error ? "Error" : "string",
    };
  }

  // A path that resolves but has no numeric cost is treated as free rather than as NaN, which
  // would poison every comparison below and silently disable the ratchet.
  if (typeof costGb !== "number" || !Number.isFinite(costGb)) costGb = 0;

  const live = (ns as unknown as Record<string, () => { dynamicRamUsage?: number; ramUsage: number }>)["self"]();
  const usedGb = live.dynamicRamUsage ?? ENGINE_BASE_GB;
  const haveGb = live.ramUsage;

  // The engine clamps dynamicRamUsage at RamCostConstants.Max and compares it against ramUsage
  // (`NetscriptHelpers.tsx:489,:495`). Once the ALLOCATION is at the clamp, the check
  // `dynamicRamUsage > 1.00000000000001 * ramUsage` can never fire again, for any call. Without
  // this short-circuit the ratchet enters PERMANENT REFUSAL near the cap: needGb = 1024 + costGb
  // is forever greater than haveGb = 1024, on calls that cost nothing.
  if (haveGb >= ENGINE_MAX_GB) return { ok: true, tierGb: haveGb };

  // Deliberately conservative: the full costGb is added even for a leaf the engine has already
  // charged once. Over-allocating by a few GB is free. Under-allocating is fatal.
  const needGb = usedGb + costGb;
  if (needGb <= haveGb) return { ok: true, tierGb: haveGb };

  const wantGb = Math.min(capGb, needGb + HEADROOM);
  const gotGb = (ns as unknown as Record<string, (n: number) => number>)["ramOverride"](wantGb);

  // THE SILENT NO-OP. `ramOverride` returns the old ramUsage when the server has no room. It does
  // not throw. Compare, or the script dies on the next dispatch.
  if (typeof gotGb !== "number" || gotGb < needGb) {
    const got = typeof gotGb === "number" ? gotGb : haveGb;
    return {
      ok: false,
      code: Code.RAM,
      message: `cannot grow allocation to ${needGb} GB on home`,
      needGb,
      haveGb: got,
      capGb,
    };
  }
  return { ok: true, tierGb: gotGb };
}
