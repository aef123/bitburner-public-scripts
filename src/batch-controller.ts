import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";
import {
  BatchThreads,
  WorkerRams,
  batchRam,
  computeBatchThreads,
  GROW_SEC_PER_THREAD,
  MIN_HACK_FRACTION,
  WEAKEN_SEC_PER_THREAD,
} from "shared/batchMath";

/**
 * The "batcher": runs on ONE host, batches ONE target, using the host's own
 * RAM. Normally launched by batch-manager.js, which gives each host a unique
 * target (two batchers on the same target desync each other).
 *
 *   run batch-controller.js joesguns
 *   run batch-controller.js joesguns --hackFraction 0.25 --gap 200
 *
 * Lifecycle (see docs/superpowers/specs/2026-07-05-hwgw-batcher-design.md):
 *   1. PREP: weaken the target to min security, grow it to max money
 *      (re-weakening as it goes), using local batch-weaken/grow workers.
 *   2. SIZE: compute HWGW threads for --hackFraction. If one batch doesn't fit
 *      this host's RAM, halve the fraction until it does — so the manager's
 *      size estimates never have to be exact.
 *   3. PIPELINE: schedule batches against a monotonic landing anchor. Each
 *      batch's four ops are told an absolute finish time (hack → weaken1 →
 *      grow → weaken2, one gap apart; the workers pad themselves with
 *      additionalMsec at invoke), and each new batch's window is anchored
 *      ≥ 4·gap after the previous batch's — never earlier, even when rising
 *      hacking skill shrinks op durations between launches. Launches are
 *      paced just-in-time: wait until a batch started NOW would land 4·gap
 *      after the previous window, so RAM is held ~one weaken time per batch.
 *   4. GUARD: if the target drifts out of spec (level-ups changing the thread
 *      math, timing jitter), stop, let in-flight ops drain, re-prep, re-size.
 *
 * Several controllers can share one host (the manager stacks them on big
 * hosts, one target each). Each gets a --budget: the RAM it may occupy with
 * its own workers. A controller identifies its workers by their target arg,
 * so budgets are enforced per-controller without any coordination.
 *
 * Flags:
 *   --hackFraction 0.25  money fraction each batch steals
 *   --gap 200            ms between op finishes (batch spacing = 4·gap)
 *   --reserve 0          GB of this host's RAM to leave untouched (manager
 *                        sets this on home so other scripts keep room)
 *   --budget 0           GB of RAM this controller's workers may occupy
 *                        (0 = no cap beyond the host's free RAM)
 *   --logLevel 2         0=ERROR 1=WARNING 2=INFO 3=VERBOSE 4=DEBUG
 */

const HACK_WORKER = "batch-hack.js";
const GROW_WORKER = "batch-grow.js";
const WEAKEN_WORKER = "batch-weaken.js";

/** Extra ms to wait past an op's ETA before trusting its effects landed. */
const SETTLE_MS = 500;
/** Security above min that counts as desynced (weaken buffers should hold it near 0). */
const SEC_TOLERANCE = 3;
/** Log a stats line every this many launched batches. */
const STATS_EVERY = 25;

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["hackFraction", 0.25],
    ["gap", 200],
    ["reserve", 0],
    ["budget", 0],
    ["logLevel", LogLevel.INFO],
  ]);
  const hackFraction = flags.hackFraction as number;
  const gap = flags.gap as number;
  const reserve = flags.reserve as number;
  const budget = flags.budget as number;
  const target = (flags._ as string[])[0];
  const log: ILogger = new OtlpLogger(ns, { level: flags.logLevel as number });

  if (!target) {
    log.log("batch-controller.js needs a target, e.g. `run batch-controller.js joesguns`", LogLevel.ERROR);
    return;
  }
  if (!ns.hasRootAccess(target) || ns.getServerMaxMoney(target) <= 0) {
    log.log(`${target} is not hackable (no root or no money).`, LogLevel.ERROR);
    return;
  }

  const rams: WorkerRams = {
    hack: ns.getScriptRam(HACK_WORKER),
    grow: ns.getScriptRam(GROW_WORKER),
    weaken: ns.getScriptRam(WEAKEN_WORKER),
  };
  if (rams.hack === 0 || rams.grow === 0 || rams.weaken === 0) {
    log.log("batch workers missing on this host — did the manager's script sync fail?", LogLevel.ERROR);
    return;
  }

  log.log(
    `▶ batching ${target} on ${ns.getHostname()} — fraction ${hackFraction}, gap ${gap}ms, ` +
      `reserve ${reserve} GB, budget ${budget > 0 ? ns.format.ram(budget) : "uncapped"}`,
    LogLevel.INFO,
  );

  // Outer loop: prep → size → pipeline until desync → drain → repeat. Sizing is
  // redone after every re-prep because level-ups change the thread math.
  while (true) {
    await prep(ns, target, rams, reserve, budget, log);

    const threads = sizeBatch(ns, target, hackFraction, rams, reserve, budget);
    if (!threads) {
      log.log(
        `${ns.getHostname()} can't fit even a minimal batch against ${target} — exiting so the manager reassigns.`,
        LogLevel.ERROR,
      );
      return;
    }
    const perBatch = batchRam(threads, rams);
    const depth = Math.floor(freeRam(ns, target, rams, reserve, budget) / perBatch);
    log.log(
      `batch plan for ${target}: H ${threads.hack} / W1 ${threads.weaken1} / G ${threads.grow} / W2 ${threads.weaken2}` +
        ` — ${ns.format.ram(perBatch)}/batch, skims ${ns.format.percent(threads.fraction)}, ~${depth} concurrent`,
      LogLevel.INFO,
    );

    const lastAnchor = await pipeline(ns, target, threads, rams, gap, reserve, budget, log);

    // pipeline() only returns on desync: let everything in flight land, then
    // re-prep. The last batch's window ends at lastAnchor + 2·gap (its weaken2),
    // which can be LATER than now + weakenTime when anchors were pushed out, so
    // take whichever bound is larger.
    const drainMs =
      Math.max(ns.getWeakenTime(target) + 3 * gap, lastAnchor + 2 * gap - performance.now()) + SETTLE_MS;
    log.log(`${target} drifted out of spec — draining ${ns.format.time(drainMs)} then re-prepping.`, LogLevel.WARNING);
    await ns.sleep(drainMs);
  }
}

/**
 * RAM this controller may still claim: the host's free RAM (minus reserve),
 * further capped by this controller's --budget minus what its OWN workers
 * already occupy. Workers are recognized by their target arg, so several
 * controllers on one host each stay inside their own allocation without
 * coordinating.
 */
function freeRam(ns: NS, target: string, rams: WorkerRams, reserve: number, budget: number): number {
  const host = ns.getHostname();
  const hostFree = ns.getServerMaxRam(host) - ns.getServerUsedRam(host) - reserve;
  if (budget <= 0) return Math.max(0, hostFree);

  let mine = 0;
  for (const p of ns.ps(host)) {
    if (String(p.args[0]) !== target) continue;
    if (p.filename === HACK_WORKER) mine += p.threads * rams.hack;
    else if (p.filename === GROW_WORKER) mine += p.threads * rams.grow;
    else if (p.filename === WEAKEN_WORKER) mine += p.threads * rams.weaken;
  }
  return Math.max(0, Math.min(hostFree, budget - mine));
}

/**
 * Bring the target to min security / max money using local workers. Each round
 * launches as many threads as needed-or-fits, then sleeps out the op. Grow
 * rounds launch a paired weaken sized to cancel the grow's security, so
 * security never runs away during prep.
 */
async function prep(
  ns: NS,
  target: string,
  rams: WorkerRams,
  reserve: number,
  budget: number,
  log: ILogger,
): Promise<void> {
  const minSec = ns.getServerMinSecurityLevel(target);
  const maxMoney = ns.getServerMaxMoney(target);
  let round = 0;
  let announced = false;

  while (true) {
    const sec = ns.getServerSecurityLevel(target);
    const money = ns.getServerMoneyAvailable(target);
    if (sec <= minSec + 0.01 && money >= maxMoney * 0.999) {
      if (announced) log.log(`${target} prepped: money at max, security at min.`, LogLevel.INFO);
      return;
    }
    if (!announced) {
      log.log(
        `prepping ${target}: $${ns.format.number(money)}/${ns.format.number(maxMoney)}, sec ${sec.toFixed(2)}/${minSec.toFixed(2)}`,
        LogLevel.INFO,
      );
      announced = true;
    }

    round++;
    const free = freeRam(ns, target, rams, reserve, budget);

    if (sec > minSec + 0.01) {
      const need = Math.ceil((sec - minSec) / WEAKEN_SEC_PER_THREAD);
      const threads = Math.min(need, Math.floor(free / rams.weaken));
      if (threads < 1) {
        await ns.sleep(5000); // no RAM free yet — in-flight workers will exit
        continue;
      }
      ns.run(WEAKEN_WORKER, threads, target, 0, `prep-w-${round}`);
      log.log(`prep ${round}: weaken x${threads} (ETA ${ns.format.time(ns.getWeakenTime(target))})`, LogLevel.VERBOSE);
      await ns.sleep(ns.getWeakenTime(target) + SETTLE_MS);
    } else {
      // Grow + paired weaken. Budget RAM as grow threads plus the weaken
      // threads needed to cancel them (GROW_SEC/WEAKEN_SEC ≈ 0.08 per grow).
      const growNeed = Math.ceil(ns.growthAnalyze(target, maxMoney / Math.max(money, 1)));
      const ramPerGrow = rams.grow + (GROW_SEC_PER_THREAD / WEAKEN_SEC_PER_THREAD) * rams.weaken;
      const growThreads = Math.min(growNeed, Math.floor(free / ramPerGrow));
      if (growThreads < 1) {
        await ns.sleep(5000);
        continue;
      }
      const weakenThreads = Math.max(1, Math.ceil((growThreads * GROW_SEC_PER_THREAD) / WEAKEN_SEC_PER_THREAD));
      ns.run(GROW_WORKER, growThreads, target, 0, `prep-g-${round}`);
      ns.run(WEAKEN_WORKER, weakenThreads, target, 0, `prep-w-${round}`);
      log.log(
        `prep ${round}: grow x${growThreads} + weaken x${weakenThreads} (ETA ${ns.format.time(ns.getWeakenTime(target))})`,
        LogLevel.VERBOSE,
      );
      await ns.sleep(ns.getWeakenTime(target) + SETTLE_MS);
    }
  }
}

/**
 * The RAM one cycle NEEDS is set by the target, not the host: hack threads for
 * --hackFraction of max money, grow threads to completely restore it, weaken
 * threads to completely cancel both. That's the batch — host RAM never
 * inflates it. Parallelism comes later, in the pipeline loop: if leftover RAM
 * fits more full-size batches they overlap, otherwise one cycle runs at a
 * time (which is fine — a single cycle may legitimately use the whole host).
 * Only when a host can't fit even ONE full-fraction batch is the fraction
 * halved until one fits. Null if even MIN_HACK_FRACTION doesn't fit.
 * Call right after prep so the analyze numbers are accurate.
 */
function sizeBatch(
  ns: NS,
  target: string,
  fraction: number,
  rams: WorkerRams,
  reserve: number,
  budget: number,
): BatchThreads | null {
  const available = freeRam(ns, target, rams, reserve, budget);
  for (let f = fraction; f >= MIN_HACK_FRACTION; f /= 2) {
    const threads = computeBatchThreads(ns, target, f);
    if (!threads) return null;
    if (batchRam(threads, rams) <= available) return threads;
  }
  return null;
}

/**
 * Launch batches against a monotonic landing anchor while the target stays in
 * spec and RAM allows. Returns the last batch's anchor when the target
 * desyncs (the caller uses it to size the drain before re-prepping).
 *
 * Each batch's ops land at anchor−gap / anchor / anchor+gap / anchor+2·gap
 * (H, W1, G, W2). The anchor is monotonic: at least 4·gap after the previous
 * batch's, no matter how much op durations shrink between launches (padding
 * can delay a landing, never hasten it) — so windows can never interleave.
 * Launches are paced just-in-time: we wait until a batch launched NOW would
 * naturally land at lastAnchor + 4·gap, rather than launching early with a
 * big pad, so each batch holds RAM for ~one weaken time and any backlog from
 * shrinking durations is shed as a launch delay instead of accumulating.
 */
async function pipeline(
  ns: NS,
  target: string,
  threads: BatchThreads,
  rams: WorkerRams,
  gap: number,
  reserve: number,
  budget: number,
  log: ILogger,
): Promise<number> {
  const minSec = ns.getServerMinSecurityLevel(target);
  const maxMoney = ns.getServerMaxMoney(target);
  const ramNeeded = batchRam(threads, rams);
  // Money legitimately dips to (1−fraction)·max between a batch's hack and
  // grow landing, so only well below that counts as drift.
  const moneyFloor = maxMoney * (1 - threads.fraction) * 0.5;
  let lastAnchor = 0;
  let id = 0;
  let launched = 0;

  while (true) {
    const sec = ns.getServerSecurityLevel(target);
    const money = ns.getServerMoneyAvailable(target);
    if (sec > minSec + SEC_TOLERANCE || money < moneyFloor) {
      log.log(
        `desync on ${target}: sec ${sec.toFixed(2)}/${minSec.toFixed(2)}, ` +
          `$${ns.format.number(money)} (floor $${ns.format.number(moneyFloor)}) after ${launched} batches.`,
        LogLevel.WARNING,
      );
      return lastAnchor;
    }

    const now = performance.now();
    const weakenTime = ns.getWeakenTime(target);
    const wait = lastAnchor + 4 * gap - (now + weakenTime);
    if (wait > 0) {
      await ns.sleep(wait); // too early — a batch launched now would land inside the previous window
      continue;
    }

    if (freeRam(ns, target, rams, reserve, budget) >= ramNeeded) {
      // The third bound keeps the hack's own padding non-negative when op
      // times get very short (hack lands at anchor − gap, and it can only be
      // delayed to there if that is ≥ now + hackTime).
      const anchor = Math.max(now + weakenTime, lastAnchor + 4 * gap, now + ns.getHackTime(target) + gap);
      if (launchBatch(ns, target, threads, gap, anchor, ++id, log)) {
        lastAnchor = anchor;
        launched++;
        if (launched % STATS_EVERY === 0) {
          log.log(
            `${target}: ${launched} batches launched, ~${ns.format.money(maxMoney * threads.fraction)}/batch, ` +
              `cycle ${ns.format.time(weakenTime)}`,
            LogLevel.INFO,
          );
        }
        continue; // next iteration's just-in-time wait paces the following launch
      }
    }
    await ns.sleep(gap); // RAM full (or a launch raced) — retry shortly
  }
}

/**
 * Launch one batch's four workers, each told the absolute time its op should
 * land (the workers compute their own additionalMsec at invoke, which is
 * immune to duration changes between our clock reads and their start). Hack
 * threads are re-capped against live hackAnalyze each launch: as skill rises,
 * per-thread steal grows, and launching the originally-sized count would
 * oversteal and ratchet money below what the grows refill. If any op fails to
 * launch (RAM race), the batch's earlier ops are killed — a partial batch
 * would desync the target, a missing one just costs time.
 */
function launchBatch(
  ns: NS,
  target: string,
  threads: BatchThreads,
  gap: number,
  anchor: number,
  id: number,
  log: ILogger,
): boolean {
  const perThread = ns.hackAnalyze(target);
  const hackThreads =
    perThread > 0 ? Math.min(threads.hack, Math.max(1, Math.floor(threads.fraction / perThread))) : threads.hack;
  const plan: [string, number, number, string][] = [
    [HACK_WORKER, hackThreads, anchor - gap, "h"],
    [WEAKEN_WORKER, threads.weaken1, anchor, "w1"],
    [GROW_WORKER, threads.grow, anchor + gap, "g"],
    [WEAKEN_WORKER, threads.weaken2, anchor + 2 * gap, "w2"],
  ];

  const pids: number[] = [];
  for (const [script, t, landAt, tag] of plan) {
    const pid = ns.run(script, t, target, landAt, `b${id}-${tag}`);
    if (pid === 0) {
      for (const p of pids) ns.kill(p); // killed ops are cancelled cleanly — no partial effects
      log.log(`batch ${id}: ${script} x${t} failed to launch — batch rolled back.`, LogLevel.VERBOSE);
      return false;
    }
    pids.push(pid);
  }
  return true;
}
