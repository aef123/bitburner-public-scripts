# HWGW Batcher Design

Date: 2026-07-05

## Goal

A proper HWGW batch-hacking system to replace the simple loop-per-target `auto-hack.js`/
`hgw-worker.js` engine. One manager runs on home, assigns batchers out to servers, and buys
cloud servers to run more batches when there's money — sized to fit the batcher with a bit of
headroom, without overbuying.

## Background: what a batch is

An HWGW batch is four operations launched together against a *prepped* target (money at max,
security at min), timed with `additionalMsec` so they finish in a fixed order, each a small gap
apart:

1. **Hack** finishes first — steals a fraction of max money.
2. **Weaken 1** finishes next — cancels the security the hack added.
3. **Grow** finishes next — restores the stolen money.
4. **Weaken 2** finishes last — cancels the security the grow added.

Since weaken time > grow time > hack time, all four can be launched at the same moment with
padding (`additionalMsec`) so the finish order holds. The target passes through
max-money/min-security between every batch, so batches can be pipelined back-to-back —
that's where the yield comes from.

## Architecture

Five scripts plus one shared library:

| Script | Runs on | Role |
| --- | --- | --- |
| `batch-manager.js` | home | Root, sync, assign, purchase. The thing you run. |
| `batch-controller.js` | every assigned host | The "batcher": preps its target, then pipelines batches using local RAM |
| `batch-hack.js` / `batch-grow.js` / `batch-weaken.js` | everywhere | One-shot workers: one verb + `additionalMsec`, then exit (~1.7 GB each) |
| `shared/batchMath.ts` | (library) | Thread/RAM math shared by manager (sizing) and controller (scheduling) |

### batch-manager.js (home)

Reconciliation loop every `--interval` (default 10 s), mirroring `auto-hack.js`'s structure
(walk → root → sync → plan → deploy) with OTLP tracing per pass:

1. **Walk & root** the whole network (`shared/serverWalker`), plus `ns.cloud.getServerNames()`
   (cloud servers may not appear in the scan on this build).
2. **Sync** all home `.js` to every rooted server (scp overwrites, so new code propagates).
3. **Pick targets**: rooted, has money, hacking level met; scored by
   `maxMoney * hackChance / weakenTime` at **prepped state**. With Formulas.exe that's
   `ns.formulas.hacking` on a min-security copy; without it, live readings are rescaled to
   min-security using ratios replicated from the game's formulas (chance and per-thread
   steal ∝ `100 − sec`; times ∝ `2.5·reqSkill·sec + 500`; grow threads ∝
   `1/min(log1p(0.03/sec), maxGrowthLog)` — all player/BitNode multipliers cancel).
   Evaluating unprepped targets on live values would make rich high-security servers look
   worthless (near-zero chance, order-of-magnitude inflated batch RAM) and the fleet would
   pile onto foodnstuff-tier junk forever.
4. **Assign one *unique* target per controller, as many controllers per host as its RAM
   earns from** — two controllers batching the same target would desync each other, but a
   big host caps out at one target's saturation point (batch RAM × timing-limited depth), so
   leftover RAM gets additional targets. Each controller is granted an explicit `--budget`
   (RAM its workers may occupy, enforced per-controller by matching workers' target arg), so
   siblings on one host never fight over free RAM — and budgets, not live usage, drive
   planning, so a controller that's mid-prep (bursty RAM usage) keeps its allocation.
   Matching is **target-major**: each target, best-scored first, goes to whichever host can
   extract the most *achievable* $/sec from it — money per batch (`maxMoney × fraction ×
   hackChance`) times sustainable depth, over the cycle time. Rates cap at the target's
   saturation depth, so when several hosts would all saturate a target, the smallest adequate
   one wins (best-fit): purchased servers keep the jobs they were sized for, home is just
   another host (it may get nothing in a fresh bitnode with a small home), and big pools stay
   free for targets that need them. This also keeps high-security, high-value targets off
   small hosts. A host's FIRST controller may
   run a degraded fraction (small hosts should batch something), but an ADDITIONAL target is
   stacked only when leftover RAM fits that target's **full-fraction batch at ≥ `--depth`
   concurrent cycles** — the slot must pay out near-constantly, not complete once per weaken
   time. Home participates, minus `--homeReserve` GB and capped at `--homeMaxPct`.
5. **Reconcile**: a host already running a controller on its assigned target is left alone;
   otherwise controllers there are killed and relaunched.
6. **Purchase cloud servers** when there's money:
   - Desired size = smallest power of 2 ≥ `(controllerRam + batchRam(bestUnassignedTarget) ×
     --depth) × (1 + --headroom)`, clamped to `ns.cloud.getRamLimit()`. Defaults: depth 16,
     headroom 0.2. That's "large enough to run the batcher with a bit to spare" without
     overbuying.
   - Buy only when cost ≤ `--spendFraction` (default 0.5) of current money.
   - When slots are full, upgrade the smallest cloud server to the desired size instead
     (same budget rule), via `ns.cloud.upgradeServer`.

### batch-controller.js (the batcher)

Launched as `batch-controller.js <target>` on each host. Loop:

1. **Prep**: while security > min, exec local `batch-weaken.js` with all free threads; then
   while money < max, exec paired grow+weaken (weaken sized to cancel the grow); wait each
   round out. Prep uses the same tiny workers, so no extra RAM shapes.
2. **Size the batch** *after* prep, when `hackAnalyze`/`growthAnalyze` are accurate:
   hack threads for `--hackFraction` (default 0.25) of max money, weaken1 to completely
   cancel it, grow (×1.1 buffer) to completely restore it, weaken2 (×1.1) to cancel the
   grow. That is the RAM a cycle **needs** — set by the target, never inflated to fill the
   host. Parallelism comes from leftover RAM: if more full-size batches fit, they overlap;
   if only one fits, one cycle runs at a time (a single cycle may legitimately use the whole
   host). Only when a host can't fit even one full-fraction batch is the fraction halved
   until one fits — self-sizing, so the manager's estimates don't have to be exact.
3. **Pipeline**: schedule batches against a **monotonic landing anchor**. Each batch's four
   ops are told the absolute time to land (H at anchor−g, W1 at anchor, G at anchor+g, W2 at
   anchor+2g) and each new anchor is `max(now + weakenTime, lastAnchor + 4g, now + hackTime
   + g)` — never earlier than 4g after the previous window, even when rising hacking skill
   shrinks op durations between launches (padding can delay a landing, never hasten it).
   Launches are paced just-in-time (wait until a batch launched now would land at
   lastAnchor + 4g) so each batch holds RAM for only ~one weaken time and duration shrinkage
   becomes launch delay, not accumulating pad. When RAM is full, wait a gap and retry —
   depth degrades gracefully on small hosts. Hack threads are re-capped against live
   `hackAnalyze` per launch so rising skill doesn't oversteal past what the grows refill.
4. **Desync guard**: before each launch, check security ≤ min + tolerance and money ≥ 90% max.
   If out of spec, stop launching, let in-flight ops drain (one weaken time), and re-prep.
   This self-heals drift from missed hacks or level-ups changing thread math.

### Workers

`batch-hack.js` / `batch-grow.js` / `batch-weaken.js`: read `target`, `additionalMsec`, and a
batch id (debugging only) from `ns.args`, run their one verb, exit. No imports, no logger —
keeps them at 1.6 + 0.10/0.15 GB so thread counts stay high.

## Timing math

Op durations differ (`Tw = 4×`, `Tg = 3.2×`, `Th = 1×` hack time) and are FIXED at the moment
the worker invokes hack/grow/weaken; `additionalMsec` adds pure delay to completion; effects
apply atomically at landing, in completion-time order (all verified against the game source —
`NetscriptHelpers.tsx` / `NetscriptFunctions.ts`).

**Workers self-schedule.** Each worker receives an absolute `landAt` (performance.now()
timebase) and computes `additionalMsec = landAt − now − ns.getXTime(target)` itself, at
invoke. The duration read and the op call are adjacent statements in one synchronous block,
so no other op's landing can slip between them and skew the padding — computing paddings in
the controller is race-prone (a landing between the controller's clock read and the worker
starting changes the actual duration by far more than the gap).

**Landings are anchored monotonically.** Batch ops land at `anchor − g` (H), `anchor` (W1),
`anchor + g` (G), `anchor + 2g` (W2), with

```
anchor = max(now + Tw,            // natural: can't land before the op finishes
             lastAnchor + 4g,     // never inside/before the previous batch's window
             now + Th + g)        // keeps the hack's own padding non-negative
```

Durations shrink as hacking skill rises, so a later batch could naturally land *before* an
earlier one; the `lastAnchor + 4g` bound converts that into extra padding instead. Padding
can only delay a landing, never hasten one, so windows can never interleave.

**Launches are paced just-in-time**: the controller waits until `now + Tw ≥ lastAnchor + 4g`
before launching, so batches land back-to-back (4g apart) while each holds RAM for only ~one
weaken time; duration shrinkage is shed as launch delay rather than accumulating as pad.

**Drain** (on desync) waits `max(Tw + 3g, lastAnchor + 2g − now) + settle` — the second bound
covers batches whose anchors were pushed past their natural landing times.

## Error handling

- Per-host try/catch in the manager so one bad server can't abort a pass (same as auto-hack).
- Controller exits with an ERROR log if the target is unrooted or a single batch can't fit
  even at minimum fraction; the manager will reassign RAM next pass.
- `exec` returning pid 0 (RAM race) inside a batch: kill the batch's already-launched sibling
  ops and retry after a gap — a partial batch is worse than a late one.
- Purchases log via OtlpLogger (the user watches spend centrally).

## Non-goals / notes

- **Don't run `auto-hack.js` and `batch-manager.js` at once** — they'd fight over the same
  RAM and targets. The manager logs a warning if `hgw-worker.js` instances are seen.
- No port-based coordination; the manager reconciles from `ns.ps` state (stateless, like
  auto-hack).
- Testing = `tsc` typecheck plus in-game observation; there's no unit-test harness in this
  repo and the logic is inseparable from live `ns` state.
