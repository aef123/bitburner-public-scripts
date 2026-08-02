/**
 * paths.ts — the three hand-maintained ns-path tables the dispatcher guards on. Design §3.3.
 *
 * PURE. No `ns` import, no imports at all. Vitest loads it with zero mocking.
 *
 * These tables describe the *game engine's* behavior, not this project's, which makes them the
 * one artifact here that can rot without anything noticing. `tools/gen-paths.mjs --check` derives
 * `blockingPaths` from the `c:/git/bitburner` checkout and diffs it against this file in CI;
 * `unboundedPaths` and `unreachablePaths` are hand-curated, so every entry below carries a comment
 * naming the source line it came from. `test/remoteApi/paths.test.ts` additionally proves every
 * path and every `use:` hint resolves against `NetScriptDefinitions.d.ts`.
 *
 * **Staleness is never a correctness failure** (design §3.3). Missing a blocking path means an
 * inline call stalls the chain until its `inlineTimeoutMs` deadline — bad, survivable, because the
 * chain awaits and nothing dies. Listing a non-blocking path means a spurious `-32006` the peer
 * works around with `allowBlocking:true`. Missing an unreachable path means `serialize.ts`'s
 * class-instance hardening produces a `-32005` anyway. Latency and ergonomics, never truth.
 *
 * How `dispatch.ts` uses them:
 *   - `unreachablePaths`  → `-32005` before the ns call is ever made; the value is the `data.use`
 *                           array in the error body (§4.9).
 *   - `blockingPaths` ∪ `unboundedPaths` → `-32006` when called inline without `allowBlocking`,
 *                           and *always* refused inside `ns.every` (§4.7).
 * The three tables are mutually disjoint, so the outcome never depends on guard ordering.
 *
 * Everything is frozen: these are process-wide singletons shared by every Dispatcher, and a
 * consumer that mutated one would silently change the guard for every connection.
 */

/**
 * `Object.freeze` does NOT make a `Set` or a `Map` immutable — `add`/`set`/`delete`/`clear` write
 * internal slots, not own properties, so they sail straight through a frozen object. The mutators
 * have to be replaced explicitly. (A frozen *array* is genuinely immutable, so the hint arrays
 * below need only `Object.freeze`.)
 */
function denyMutators<T extends object>(target: T, ...names: string[]): T {
  for (const name of names) {
    Object.defineProperty(target, name, {
      value: () => {
        throw new Error(`paths.ts: ${name}() on a frozen table — these are process-wide singletons`);
      },
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
  return Object.freeze(target);
}

function frozenSet(values: readonly string[]): ReadonlySet<string> {
  return denyMutators(new Set<string>(values), "add", "delete", "clear");
}

function frozenMap(
  entries: ReadonlyArray<readonly [string, readonly string[]]>,
): ReadonlyMap<string, readonly string[]> {
  return denyMutators(new Map<string, readonly string[]>(entries), "set", "delete", "clear");
}

/**
 * Paths that route through `helpers.netscriptDelay` — they take a known, finite amount of game
 * time and hold the serialization chain for its whole duration unless detached.
 *
 * 17, derived from the 28 `helpers.netscriptDelay(` call sites in `c:/git/bitburner/src`
 * (excluding the definition site in `NetscriptHelpers.tsx`) by mapping each back to its enclosing
 * ns API function.
 *
 * The design (§3.3) says 16 from 27 sites. That was accurate when it was written; the checkout has
 * since gained `dnet.phishingAttack` (Darknet.ts:643). The design's own rule is that this list is
 * "checked, not trusted" and that `gen-paths.mjs` is the authority, so the generated result wins
 * over the prose count. Omitting it is NOT benign, contrary to an earlier comment here: `dispatch`
 * applies the `setTimeout` deadline race to any path *not* in this set, and abandoning a
 * `netscriptDelay` promise leaves `ws.runningFn` set, so the next ns call trips `checkEnvFlags` ->
 * `killWorkerScript` uncatchably (§5.2). A missing blocking path is a session-killer, not a stall.
 *
 * NOT the singularity work/travel/crime family. `Singularity.ts` contains exactly one
 * `netscriptDelay` call and it is in `installBackdoor`. `travelToCity`, `workForCompany`,
 * `commitCrime` and friends start work and return synchronously.
 */
export const blockingPaths: ReadonlySet<string> = frozenSet([
  "sleep", //                        NetscriptFunctions.ts:257  (sleep:252)
  "grow", //                         NetscriptFunctions.ts:288  (grow:268)
  "weaken", //                       NetscriptFunctions.ts:364  (weaken:344)
  "share", //                        NetscriptFunctions.ts:401  (share:396)
  "hack", //                         NetscriptFunctions.ts:199 -> helpers.hack -> NetscriptHelpers.tsx:608
  "singularity.manualHack", //       Singularity.ts:516 -> helpers.hack -> NetscriptHelpers.tsx:608
  "singularity.installBackdoor", //  Singularity.ts:548  (installBackdoor:518)
  "stanek.chargeFragment", //        Stanek.ts:52
  "dnet.authenticate", //            Darknet.ts:117,136,139  (authenticate:94)
  "dnet.heartbleed", //              Darknet.ts:253,273,281  (heartbleed:244)
  "dnet.setStasisLink", //           Darknet.ts:364,375  (setStasisLink:357)
  "dnet.induceServerMigration", //   Darknet.ts:446,458,468,474  (induceServerMigration:437)
  "dnet.memoryReallocation", //      Darknet.ts:542,552,562,568  (memoryReallocation:533)
  "dnet.promoteStock", //            Darknet.ts:622  (promoteStock:606)
  "dnet.labreport", //               Darknet.ts:694  (labreport:668)
  "dnet.labradar", //                Darknet.ts:724  (labradar:698)
  "dnet.phishingAttack", //          Darknet.ts:643  (phishingAttack:638)
]);

/**
 * Paths returning a promise with **no guaranteed resolution**. Distinct from `blockingPaths`:
 * none of these route through `netscriptDelay`, so no finite game-time bound exists at all. They
 * resolve on a human click or on another script's action, or never.
 *
 * Treated identically to `blockingPaths` for the `-32006` guard. The inline `setTimeout` deadline
 * (§5.2) is what keeps one of these from stalling the chain forever rather than for `timeoutMs`.
 */
export const unboundedPaths: ReadonlySet<string> = frozenSet([
  "prompt", //                       NetscriptFunctions.ts:1337 — resolves only on a modal click
  "nextPortWrite", //                NetscriptFunctions.ts:1104 -> NetscriptPort.ts:88
  "stock.nextUpdate", //             StockMarket.ts:339
  "bladeburner.nextUpdate", //       Bladeburner.ts:371
  "gang.nextUpdate", //              Gang.ts:344
  "corporation.nextUpdate", //       Corporation.ts:808
  "go.makeMove", //                  Go.ts:45  — waits on the opponent
  "go.passTurn", //                  Go.ts:54
  "go.opponentNextTurn", //          Go.ts:61
  "go.cheat.removeRouter", //        Go.ts:154
  "go.cheat.playTwoMoves", //        Go.ts:171
  "go.cheat.repairOfflineNode", //   Go.ts:193
  "go.cheat.destroyNode", //         Go.ts:211
  "grafting.waitForOngoingGrafting", // Grafting.ts:99
]);

/**
 * Paths refused with `-32005` **before** the ns call is made, mapped to the `data.use` hint array
 * that goes in the error body (§4.9).
 *
 * Three of these return handle objects whose value is their *methods*, not their data — a
 * `JSON.stringify` replacer cannot rescue them. `PortHandle` in particular is a class
 * (`NetscriptPort.ts:52`), so its methods live on the prototype and a replacer sees no own
 * function properties at all: it would emit `{}`, indistinguishable from a legitimately empty
 * object. Hence a hardcoded list rather than serializer discovery.
 *
 * `singularity.getSaveData` is here for a different reason — size, not shape. Base64 of an entire
 * save is multiple megabytes in a single text frame and there is no chunking anywhere in this
 * design.
 *
 * Hints are fully-qualified ns paths relative to the `NS` root, so a client can hand one straight
 * back to `ns.call`.
 */
export const unreachablePaths: ReadonlyMap<string, readonly string[]> = frozenMap([
  [
    // NetscriptFunctions.ts:1093 -> NetscriptPort.ts:52 `export class PortHandle`.
    // Methods on the prototype: read, tryWrite, write, nextWrite, peek, full, empty, clear.
    // `nextWrite` has no data-shaped equivalent and is the documented loss (design §2.1).
    "getPortHandle",
    Object.freeze(["readPort", "writePort", "tryWritePort", "peek", "clearPort"]),
  ],
  [
    // CodingContract.ts — returns an object literal carrying `submit`, so its methods ARE own
    // properties and would be elided rather than lost. Listed anyway so the whole category
    // behaves one way instead of three.
    "codingcontract.getContract",
    Object.freeze([
      "codingcontract.attempt",
      "codingcontract.getData",
      "codingcontract.getDescription",
      "codingcontract.getNumTriesRemaining",
    ]),
  ],
  [
    // DISPUTED, implemented as specified: design §2.1 classifies this as a handle-object return,
    // but `CacheResult` is `{success, message} & CacheReward` (NetScriptDefinitions.d.ts:4480)
    // — all plain data — and Darknet.ts:313 builds it via `getRewardFromCache` as an object
    // literal with no methods. It would serialize correctly. Reported, not silently dropped.
    // There is no data-shaped equivalent for *opening* a cache, so the hint points at discovery.
    "dnet.openCache",
    Object.freeze(["ls"]),
  ],
  [
    // NetScriptDefinitions.d.ts:1964 `getSaveData(): Promise<Uint8Array<ArrayBuffer>>`.
    // Size-excluded, not capability-excluded. Chunked transfer is future work (§12).
    "singularity.getSaveData",
    Object.freeze(["singularity.exportGame"]),
  ],
]);
