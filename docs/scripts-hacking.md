# Hacking, servers, and income

The money-making scripts. Two complete approaches — pick one, don't run both.

| If you want | Run |
|---|---|
| Something that just works, early game | `auto-hack.js` |
| Maximum throughput, mid game onward | `batch-manager.js` |
| Faction reputation instead of money | `share.js` |
| Contract income, alongside either | `solve-contracts.js` |

`auto-hack.js` and `batch-manager.js` both claim the whole fleet's RAM. Running both means they
fight over it and you get less than either alone.

---

## auto-hack.js — the beginner orchestrator

```
run auto-hack.js
```

One script, everything handled. Each pass it:

1. Crawls the network from `home`, **plus purchased cloud servers** (`ns.cloud.getServerNames()`),
   which may not show up in a scan.
2. Roots everything it can — opens ports with whatever `.exe` programs you own, then NUKEs.
3. **Spreads across multiple targets.** Hackable servers are ranked by throughput and each is
   capped at the RAM it can productively absorb (one hack→grow→weaken cycle), so the best targets
   fill first and surplus RAM flows to the next one.
4. Syncs every `.js` on home to every rooted server, so the fleet never runs stale code.
5. Deploys `hgw-worker.js` to fill each server's RAM with workers aimed at its assigned targets.
6. With SF-4, backdoors every eligible server.

Step 3 is the part worth understanding. The naive version points the whole fleet at the single
best server, and fifty uncoordinated workers deplete it faster than `grow` can refill it — so
throughput collapses at exactly the moment you have the most hardware. Capping per-target RAM and
spilling the surplus avoids that.

### hgw-worker.js

The worker `auto-hack` deploys. Each pass it does exactly one thing: weaken if security is high,
grow if money is low, otherwise hack.

```
tail hgw-worker.js n00dles
```

Kept tiny (~2.7 GB) so it runs with many threads on small early-game servers. It logs the verb, the
ETA, and the server's state before and after each action. Note that `hack`/`grow`/`weaken` block
until they finish, so there is no mid-action progress bar — the stream of before/after lines *is*
the progress.

---

## batch-manager.js — HWGW batching

```
run batch-manager.js
```

The serious one. Run it on home and leave it going. Each pass it crawls and roots the network,
syncs every home `.js` to every rooted server, and assigns batchers.

The assignment logic is where the value is:

- **One unique target per controller.** Two batchers on the same target desync each other and both
  produce less.
- **Matching is target-major**: each target, best first, goes to whichever host extracts the most
  $/sec from it. Ties go to the *smallest* adequate host, so dedicated purchased servers keep their
  jobs and home does not hoard. Home is just another host and may get nothing in a fresh BitNode.
- A host's first controller may run degraded on a small host, but **additional** targets are only
  stacked when the leftover RAM fits a full-fraction batch at `--depth` concurrent cycles. The
  point is near-constant payouts rather than a sliver that completes once per weaken time.
- **Healthy controllers are left alone.** Killing one mid-pipeline throws away the batches already
  in flight.

It also buys Tor and darkweb programs (minus Darkscape and Formulas), and auto-backdoors eligible
servers — never the World Daemon.

### batch-controller.js — one host, one target

Normally launched for you. Runs on one host, batches one target, using that host's RAM.

```
run batch-controller.js joesguns
run batch-controller.js joesguns --hackFraction 0.25 --gap 200
```

1. **PREP** — weaken to min security, grow to max money, re-weakening as it goes.
2. **SIZE** — compute HWGW threads for `--hackFraction`. If one batch does not fit, halve the
   fraction until it does, so the manager's estimates never have to be exact.
3. **PIPELINE** — schedule batches against a monotonic landing anchor. Each batch's four operations
   are given an absolute finish time one `--gap` apart, and each new batch is anchored **at least
   4×gap after the previous one — never earlier**, even when rising hacking skill shrinks
   operation durations between launches. Launches are paced just-in-time, so RAM is held for about
   one weaken time per batch rather than for the whole pipeline.

That "never earlier" rule is the subtle one. Your hacking skill rises *while the pipeline runs*, so
a batch launched later can finish sooner than one launched earlier. Without a monotonic anchor the
operations land out of order and the server desyncs.

### batch-hack.js / batch-grow.js / batch-weaken.js

The workers. Each takes an absolute finish time and pads itself with `additionalMsec` at invoke, so
the *landing* time is what is scheduled, not the start time. Not run by hand.

See [servers-and-batching.md](servers-and-batching.md) for the thread math, and note the RAM
constraint on `batchMath.ts` before editing it.

---

## share.js — trade throughput for reputation

```
run share.js
run share.js --fraction 0.5      claim only half of each server's free RAM
run share.js --homeReserve 32    keep 32 GB free on home
```

Spreads `ns.share()` across the fleet's spare RAM to speed up faction reputation gain. **No SF-4
needed.**

Two things that trip people up:

- **`ns.share()` only helps while you are actively working for a faction.** Start that in the game
  UI. On its own it generates nothing — it multiplies what you are already earning.
- It uses *free* RAM, so it competes with your hacking scripts. `--fraction` is how you split the
  fleet.

Watch the logged "share power" — that is the multiplier. `1.00x` means no boost.

`share-worker.js` is the ~4 GB/thread worker it deploys.

---

## solve-contracts.js — free money, safely

```
run solve-contracts.js                  loop forever
run solve-contracts.js --once           single pass
run solve-contracts.js --dry            print answers, submit nothing
run solve-contracts.js --interval 30000
run solve-contracts.js --host n00
run solve-contracts.js --quiet
```

Crawls the network and solves every `.cct` it finds. Every solver is ported 1:1 from the game
source, so the output matches the grader exactly.

**Unknown contract types are skipped, never attempted.** Contracts have limited tries and are
destroyed when exhausted, so guessing is strictly worse than skipping.

Run `--dry` first if you have modified a solver.

---

## Supporting scripts

### server-tree.js

```
run server-tree.js
```

Prints the reachable network as a tree by depth, with root access, required hacking level, max RAM,
money and current percentage, and current/min security. Darkweb and darknet servers are excluded.

### goto.js

```
run goto.js CSEC              print the path from home
run goto.js csec              case-insensitive partial names work
run goto.js run4 --go         find run4theh111z and connect
```

Exact hostname first, then a case-insensitive substring search across the network. A unique match
is used; multiple matches are listed.

`--go` tries Singularity first (`ns.singularity.connect`, hop by hop), then falls back to typing
`home; connect a; connect b; …` into the real terminal via the DOM. **No SF-4 required** thanks to
the fallback. `eval("document")` keeps it RAM-free — see [ui-toolkit.md](ui-toolkit.md).

### buy-cloud-servers.js

```
run buy-cloud-servers.js                        just print the pricing table
run buy-cloud-servers.js --prefix web --count 5
```

Always prints a pricing table for every valid size (powers of two, 2 GB up to your RAM limit)
alongside your slot usage. With `--count` it also buys, naming them `<prefix>-0`, `<prefix>-1`, and
so on.

### bootstrap.js — post-augmentation restart

```
run bootstrap.js
run bootstrap.js --target 50
```

Run on home right after installing augmentations. Starts `solve-contracts.js`,
`batch-manager.js`, and `ui/palette.js` if they are not already running, then works two jobs in
parallel until both finish:

- **Training**, in priority order to `--target`: hacking at Rothman University, then combat stats
  at Powerhouse Gym, then charisma at ZB Institute. Once every stat hits the target it commits the
  highest expected-value crime **once** — committed crimes repeat on their own, and bootstrap never
  touches the action slot again, so whatever you switch to afterward is respected.
- **Purchasing**: the Tor router, then the darkweb programs as money allows.

### launcher.js — post-install relauncher

`aug-grind.js` passes this to `installAugmentations`, so it runs automatically after a reset.

```
run launcher.js --minHack 250
```

Starts `bootstrap.js`, waits for it to exit, studies Algorithms if hacking is below `--minHack`,
then starts `company-factions.js`. Expect the wait to be long on a fresh reset — bootstrap runs
until training is done *and* every darkweb program including Formulas.exe ($5b) is owned.

### remoteLoggerReceiver.js

The drain for `RemoteLogger`. See [logging.md](logging.md).

### allExamples.ts

Usage examples for `Logger`, `RemoteLogger`, `ScriptRunner`, and `ExecutionController`. Read it as
a reference, not as a tool.

## See also

- [servers-and-batching.md](servers-and-batching.md) · [logging.md](logging.md) · [otel.md](otel.md)
- [scripts-progression.md](scripts-progression.md) — factions, augmentations, crime
