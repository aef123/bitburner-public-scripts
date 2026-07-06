import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";
import {
  BatchThreads,
  WorkerRams,
  batchOffsets,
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
 *   3. PIPELINE: launch a batch every 4·gap ms while RAM allows. Each op is
 *      padded with additionalMsec so finishes land hack → weaken1 → grow →
 *      weaken2, one gap apart, keeping the target prepped between batches.
 *   4. GUARD: if the target drifts out of spec (missed hacks, level-ups
 *      changing the math), stop, let in-flight ops drain, re-prep, re-size.
 *
 * Flags:
 *   --hackFraction 0.25  money fraction each batch steals
 *   --gap 200            ms between op finishes (batch spacing = 4·gap)
 *   --reserve 0          GB of this host's RAM to leave untouched (manager
 *                        sets this on home so other scripts keep room)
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
    ["logLevel", LogLevel.INFO],
  ]);
  const hackFraction = flags.hackFraction as number;
  const gap = flags.gap as number;
  const reserve = flags.reserve as number;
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
    `▶ batching ${target} on ${ns.getHostname()} — fraction ${hackFraction}, gap ${gap}ms, reserve ${reserve} GB`,
    LogLevel.INFO,
  );

  // Outer loop: prep → size → pipeline until desync → drain → repeat. Sizing is
  // redone after every re-prep because level-ups change the thread math.
  while (true) {
    await prep(ns, target, rams, reserve, log);

    const threads = sizeBatch(ns, target, hackFraction, rams, gap, reserve);
    if (!threads) {
      log.log(
        `${ns.getHostname()} can't fit even a minimal batch against ${target} — exiting so the manager reassigns.`,
        LogLevel.ERROR,
      );
      return;
    }
    const perBatch = batchRam(threads, rams);
    const depth = Math.floor(freeRam(ns, reserve) / perBatch);
    log.log(
      `batch plan for ${target}: H ${threads.hack} / W1 ${threads.weaken1} / G ${threads.grow} / W2 ${threads.weaken2}` +
        ` — ${ns.format.ram(perBatch)}/batch, skims ${ns.format.percent(threads.fraction)}, ~${depth} concurrent`,
      LogLevel.INFO,
    );

    await pipeline(ns, target, threads, rams, gap, reserve, log);

    // pipeline() only returns on desync: let everything in flight land, then re-prep.
    const drainMs = ns.getWeakenTime(target) + 3 * gap + SETTLE_MS;
    log.log(`${target} drifted out of spec — draining ${ns.format.time(drainMs)} then re-prepping.`, LogLevel.WARNING);
    await ns.sleep(drainMs);
  }
}

/** RAM this controller may still claim on its host. */
function freeRam(ns: NS, reserve: number): number {
  const host = ns.getHostname();
  return Math.max(0, ns.getServerMaxRam(host) - ns.getServerUsedRam(host) - reserve);
}

/**
 * Bring the target to min security / max money using local workers. Each round
 * launches as many threads as needed-or-fits, then sleeps out the op. Grow
 * rounds launch a paired weaken sized to cancel the grow's security, so
 * security never runs away during prep.
 */
async function prep(ns: NS, target: string, rams: WorkerRams, reserve: number, log: ILogger): Promise<void> {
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
    const free = freeRam(ns, reserve);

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
 * Pick batch threads that maximize throughput, not batch size: for each rung
 * of the fraction ladder, score fraction × concurrent batches the RAM budget
 * sustains (capped at the pipeline's timing limit of one launch per 4·gap).
 * A batch that hogs all free RAM runs at depth 1 — one completion per weaken
 * time — while half the fraction fits twice as many overlapping batches for
 * the same total skim, with completions landing every 4·gap instead. Ties
 * prefer depth (smoother income, smaller loss when a batch is rolled back).
 * Null if even MIN_HACK_FRACTION doesn't fit. Call right after prep so the
 * analyze numbers are accurate.
 */
function sizeBatch(
  ns: NS,
  target: string,
  fraction: number,
  rams: WorkerRams,
  gap: number,
  reserve: number,
): BatchThreads | null {
  const budget = freeRam(ns, reserve);
  const maxDepth = Math.max(1, Math.floor(ns.getWeakenTime(target) / (4 * gap)));
  let best: BatchThreads | null = null;
  let bestScore = 0;
  let bestDepth = 0;
  for (let f = fraction; f >= MIN_HACK_FRACTION; f /= 2) {
    const threads = computeBatchThreads(ns, target, f);
    if (!threads) return null;
    const ram = batchRam(threads, rams);
    if (ram > budget) continue;
    const depth = Math.min(Math.floor(budget / ram), maxDepth);
    const score = threads.fraction * depth;
    if (score > bestScore * 1.001 || (score > bestScore * 0.999 && depth > bestDepth)) {
      best = threads;
      bestScore = score;
      bestDepth = depth;
    }
  }
  return best;
}

/**
 * Launch batches every 4·gap ms while the target stays in spec and RAM allows.
 * Returns when the target desyncs (caller drains and re-preps).
 */
async function pipeline(
  ns: NS,
  target: string,
  threads: BatchThreads,
  rams: WorkerRams,
  gap: number,
  reserve: number,
  log: ILogger,
): Promise<void> {
  const minSec = ns.getServerMinSecurityLevel(target);
  const maxMoney = ns.getServerMaxMoney(target);
  const ramNeeded = batchRam(threads, rams);
  // Money legitimately dips to (1−fraction)·max between a batch's hack and
  // grow landing, so only well below that counts as drift.
  const moneyFloor = maxMoney * (1 - threads.fraction) * 0.5;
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
      return;
    }

    if (freeRam(ns, reserve) >= ramNeeded && launchBatch(ns, target, threads, gap, ++id, log)) {
      launched++;
      if (launched % STATS_EVERY === 0) {
        log.log(
          `${target}: ${launched} batches launched, ~${ns.format.money(maxMoney * threads.fraction)}/batch, ` +
            `cycle ${ns.format.time(ns.getWeakenTime(target))}`,
          LogLevel.INFO,
        );
      }
      await ns.sleep(4 * gap);
    } else {
      await ns.sleep(gap); // RAM full (or a launch raced) — retry shortly
    }
  }
}

/**
 * Launch one batch's four workers together, each padded to finish in order.
 * Times are read fresh per batch so new batches track the player's level.
 * If any op fails to launch (RAM race), the batch's earlier ops are killed —
 * a partial batch would desync the target, a missing one just costs time.
 */
function launchBatch(ns: NS, target: string, threads: BatchThreads, gap: number, id: number, log: ILogger): boolean {
  const offsets = batchOffsets(ns.getHackTime(target), ns.getGrowTime(target), ns.getWeakenTime(target), gap);
  const plan: [string, number, number, string][] = [
    [HACK_WORKER, threads.hack, offsets.hack, "h"],
    [WEAKEN_WORKER, threads.weaken1, offsets.weaken1, "w1"],
    [GROW_WORKER, threads.grow, offsets.grow, "g"],
    [WEAKEN_WORKER, threads.weaken2, offsets.weaken2, "w2"],
  ];

  const pids: number[] = [];
  for (const [script, t, additionalMsec, tag] of plan) {
    const pid = ns.run(script, t, target, additionalMsec, `b${id}-${tag}`);
    if (pid === 0) {
      for (const p of pids) ns.kill(p);
      log.log(`batch ${id}: ${script} x${t} failed to launch — batch rolled back.`, LogLevel.VERBOSE);
      return false;
    }
    pids.push(pid);
  }
  return true;
}
