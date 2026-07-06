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
   `maxMoney * hackChance / weakenTime` (uses `ns.formulas.hacking` at min-security when
   Formulas.exe is present, live values otherwise).
4. **Assign one controller per host, one *unique* target per controller** — two controllers
   batching the same target would desync each other. Each idle host (biggest first) takes the
   unclaimed target with the best *achievable* $/sec **on that host**: money per batch
   (`maxMoney × fraction × hackChance`) times the batch depth the host's RAM sustains, over
   the cycle time, evaluated across the same fraction ladder the controller self-sizes with.
   This keeps high-security, high-value targets off small hosts — with little RAM they get few
   threads and few concurrent cycles there, so a cheaper, faster target scores higher. Home
   participates, minus `--homeReserve` GB and capped at `--homeMaxPct`. Hosts that can't earn
   from any unclaimed target sit idle.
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
3. **Pipeline**: launch a full batch every `4 × --gap` ms (gap default 200 ms), RAM permitting.
   Each op gets `additionalMsec` so finishes land at weakenTime −g / +0 / +g / +2g. When RAM is
   full, wait a gap and retry — depth degrades gracefully on small hosts.
4. **Desync guard**: before each launch, check security ≤ min + tolerance and money ≥ 90% max.
   If out of spec, stop launching, let in-flight ops drain (one weaken time), and re-prep.
   This self-heals drift from missed hacks or level-ups changing thread math.

### Workers

`batch-hack.js` / `batch-grow.js` / `batch-weaken.js`: read `target`, `additionalMsec`, and a
batch id (debugging only) from `ns.args`, run their one verb, exit. No imports, no logger —
keeps them at 1.6 + 0.10/0.15 GB so thread counts stay high.

## Timing math

With `Tw = weakenTime`, `Tg = growTime`, `Th = hackTime`, gap `g`:

| Op | additionalMsec | Finishes at |
| --- | --- | --- |
| hack | `Tw − g − Th` | `Tw − g` |
| weaken1 | `0` | `Tw` |
| grow | `Tw + g − Tg` | `Tw + g` |
| weaken2 | `2g` | `Tw + 2g` |

All paddings are non-negative because `Tw > Tg > Th` always (4× / 3.2× / 1× hack time).
Next batch launches ≥ `4g` later so its hack lands after this batch's weaken2.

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
