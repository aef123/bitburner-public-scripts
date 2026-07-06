import { NS, Server } from "../NetScriptDefinitions";
import { walkServers } from "shared/serverWalker";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";
import { batchRam, BatchThreads, computeBatchThreads, MIN_HACK_FRACTION, WorkerRams } from "shared/batchMath";

/**
 * HWGW batch manager — run this on home and leave it going:
 *
 *   run batch-manager.js
 *
 * Every pass it:
 *   1. Crawls the network from home (plus ns.cloud servers, which may not
 *      appear in the scan) and roots everything it can.
 *   2. Syncs every home .js to every rooted server so controllers and workers
 *      are always fresh.
 *   3. Assigns batchers: one batch-controller.js per host, one UNIQUE target
 *      per controller (two batchers on one target desync each other). Existing
 *      healthy controllers are left alone — killing one throws away its prep
 *      work — so assignment is sticky; only idle hosts get new targets.
 *   4. Buys cloud servers when there's money: sized to fit a controller plus
 *      --depth concurrent batches against the best unassigned target, plus
 *      --headroom to spare, rounded up to the next power of 2 — and no bigger.
 *      Spends only when the price is within --spendFraction of current cash.
 *      When server slots are full it upgrades the smallest one instead.
 *
 * Don't run this alongside auto-hack.js — they'd fight over the same RAM and
 * targets (it warns if it sees hgw-worker.js running).
 *
 * Flags:
 *   --interval 10000      ms between management passes
 *   --homeReserve 8       GB of home RAM to leave free for other scripts
 *   --homeMaxPct 0.75     never let the home batcher push past this fraction
 *   --hackFraction 0.25   money fraction each batch steals (passed to controllers)
 *   --gap 200             ms between op finishes (passed to controllers)
 *   --depth 16            concurrent batches a purchased server should fit
 *   --headroom 0.2        extra RAM fraction on top when sizing purchases
 *   --spendFraction 0.5   buy/upgrade only when cost ≤ this fraction of cash
 *   --prefix batch        purchased server name prefix
 *   --buy true            set false to disable purchasing entirely
 *   --logLevel 2          0=ERROR 1=WARNING 2=INFO 3=VERBOSE 4=DEBUG
 *
 * Design: docs/superpowers/specs/2026-07-05-hwgw-batcher-design.md
 */

const CONTROLLER = "batch-controller.js";
const WORKERS = ["batch-hack.js", "batch-grow.js", "batch-weaken.js"];

interface Config {
  homeReserve: number;
  homeMaxPct: number;
  hackFraction: number;
  gap: number;
  depth: number;
  headroom: number;
  spendFraction: number;
  prefix: string;
  logLevel: number;
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["interval", 10000],
    ["homeReserve", 8],
    ["homeMaxPct", 0.75],
    ["hackFraction", 0.25],
    ["gap", 200],
    ["depth", 16],
    ["headroom", 0.2],
    ["spendFraction", 0.5],
    ["prefix", "batch"],
    ["buy", true],
    ["logLevel", LogLevel.INFO],
  ]);
  const interval = flags.interval as number;
  const buy = flags.buy as boolean;
  const cfg: Config = {
    homeReserve: flags.homeReserve as number,
    homeMaxPct: flags.homeMaxPct as number,
    hackFraction: flags.hackFraction as number,
    gap: flags.gap as number,
    depth: flags.depth as number,
    headroom: flags.headroom as number,
    spendFraction: flags.spendFraction as number,
    prefix: flags.prefix as string,
    logLevel: flags.logLevel as number,
  };

  const otlp = new OtlpLogger(ns, { level: cfg.logLevel });
  const log: ILogger = otlp;
  const otel = otlp.client;

  const controllerRam = ns.getScriptRam(CONTROLLER);
  const rams: WorkerRams = {
    hack: ns.getScriptRam(WORKERS[0]),
    grow: ns.getScriptRam(WORKERS[1]),
    weaken: ns.getScriptRam(WORKERS[2]),
  };
  if (controllerRam === 0 || rams.hack === 0 || rams.grow === 0 || rams.weaken === 0) {
    log.log("batch-controller.js / batch workers not found — make sure they compiled and synced.", LogLevel.ERROR);
    return;
  }

  log.log(
    `batch-manager started — controller ${controllerRam.toFixed(2)} GB, ` +
      `fraction ${cfg.hackFraction}, gap ${cfg.gap}ms, depth ${cfg.depth}.`,
    LogLevel.INFO,
  );

  // Force-redeploy controllers once on startup so they pick up new code.
  let firstPass = true;
  let passNum = 0;

  while (true) {
    passNum++;
    const passSpan = otel.traces.startSpan("batch-manager.pass", { attributes: { pass: passNum, firstPass } });

    // 1) Walk + root (cloud servers merged in — they may not be in the scan).
    const walkSpan = otel.traces.startSpan("walk-root", { parent: passSpan });
    const servers: string[] = [];
    walkServers(ns, (node) => void servers.push(node.hostname));
    const known = new Set(servers);
    for (const host of ns.cloud.getServerNames()) {
      if (!known.has(host)) servers.push(host);
    }
    let rooted = 0;
    for (const host of servers) {
      try {
        const had = ns.hasRootAccess(host);
        if (root(ns, host)) {
          rooted++;
          if (!had) log.log(`Rooted ${host}.`, LogLevel.INFO);
        }
      } catch (err) {
        log.log(`root failed on ${host}: ${String(err)}`, LogLevel.ERROR);
      }
    }
    otel.traces.endSpan(walkSpan, { attributes: { servers: servers.length, rooted } });

    // 2) Sync all home scripts to every rooted server (scp overwrites).
    const syncSpan = otel.traces.startSpan("sync", { parent: passSpan });
    const scripts = ns.ls("home").filter((f) => f.endsWith(".js"));
    const remoteHosts = servers.filter((h) => h !== "home" && ns.hasRootAccess(h));
    let synced = 0;
    for (const host of remoteHosts) {
      try {
        if (ns.scp(scripts, host, "home")) synced++;
      } catch (err) {
        log.log(`${host}: script sync failed: ${String(err)}`, LogLevel.WARNING);
      }
    }
    otel.traces.endSpan(syncSpan, { attributes: { scripts: scripts.length, synced } });

    // Warn (once per run of them) if the old loop-based engine is running too.
    if (servers.some((h) => ns.ps(h).some((p) => p.filename === "hgw-worker.js"))) {
      log.log("hgw-worker.js is running — auto-hack.js and batch-manager.js will fight over RAM/targets.", LogLevel.WARNING);
    }

    // 3) Assign batchers: sticky for healthy controllers, best-target-to-biggest-host
    //    for idle hosts, one controller per target fleet-wide.
    const planSpan = otel.traces.startSpan("assign", { parent: passSpan });
    const targets = candidateTargets(ns, servers);
    const assignments = planAssignments(ns, servers, targets, controllerRam, rams, cfg, firstPass, log);
    let deployed = 0;
    for (const a of assignments) {
      if (!a.redeploy) continue;
      try {
        deployController(ns, a.host, a.target, cfg, log);
        deployed++;
      } catch (err) {
        log.log(`deploy failed on ${a.host}: ${String(err)}`, LogLevel.ERROR);
      }
    }
    log.log(
      `pass ${passNum}: ${rooted}/${servers.length} rooted | ${assignments.length} batchers ` +
        `(${deployed} (re)deployed) over ${targets.length} candidate targets.`,
      LogLevel.INFO,
    );
    otel.traces.endSpan(planSpan, { attributes: { batchers: assignments.length, deployed, targets: targets.length } });

    // 4) Buy or upgrade a cloud server for the best target nobody is batching yet.
    if (buy) {
      const buySpan = otel.traces.startSpan("purchase", { parent: passSpan });
      try {
        purchasePass(ns, targets, assignments, controllerRam, rams, cfg, log);
      } catch (err) {
        log.log(`purchase pass failed: ${String(err)}`, LogLevel.ERROR);
      }
      otel.traces.endSpan(buySpan);
    }

    otel.traces.endSpan(passSpan, { attributes: { rooted, batchers: assignments.length } });
    firstPass = false;
    await ns.sleep(interval);
  }
}

/** Open what ports we can, then NUKE if that's enough (same as auto-hack.js). */
function root(ns: NS, host: string): boolean {
  if (ns.hasRootAccess(host)) return true;

  let opened = 0;
  if (ns.fileExists("BruteSSH.exe", "home")) {
    ns.brutessh(host);
    opened++;
  }
  if (ns.fileExists("FTPCrack.exe", "home")) {
    ns.ftpcrack(host);
    opened++;
  }
  if (ns.fileExists("relaySMTP.exe", "home")) {
    ns.relaysmtp(host);
    opened++;
  }
  if (ns.fileExists("HTTPWorm.exe", "home")) {
    ns.httpworm(host);
    opened++;
  }
  if (ns.fileExists("SQLInject.exe", "home")) {
    ns.sqlinject(host);
    opened++;
  }

  if (opened >= ns.getServerNumPortsRequired(host)) {
    ns.nuke(host);
    return ns.hasRootAccess(host);
  }
  return false;
}

/** A copy of the server pretending it's prepped, for Formulas-based estimates. */
function preppedCopy(ns: NS, host: string): Server {
  const s = ns.getServer(host);
  s.hackDifficulty = s.minDifficulty;
  s.moneyAvailable = s.moneyMax;
  return s;
}

/**
 * Hackable servers (rooted, has money, level met) best-first. With Formulas.exe
 * the score is expected income rate at prepped state (maxMoney · hackChance /
 * weakenTime); without it, maxMoney / current weakenTime — cruder but the same
 * shape.
 */
function candidateTargets(ns: NS, servers: string[]): string[] {
  const myLevel = ns.getHackingLevel();
  const hasFormulas = ns.fileExists("Formulas.exe", "home");
  const player = ns.getPlayer();
  const scored: { host: string; score: number }[] = [];
  for (const host of servers) {
    if (host === "home" || !ns.hasRootAccess(host)) continue;
    const maxMoney = ns.getServerMaxMoney(host);
    if (maxMoney <= 0) continue;
    if (ns.getServerRequiredHackingLevel(host) > myLevel) continue;
    let score: number;
    if (hasFormulas) {
      const prepped = preppedCopy(ns, host);
      const chance = ns.formulas.hacking.hackChance(prepped, player);
      const weakenTime = ns.formulas.hacking.weakenTime(prepped, player);
      score = weakenTime > 0 ? (maxMoney * chance) / weakenTime : 0;
    } else {
      const weakenTime = ns.getWeakenTime(host);
      score = weakenTime > 0 ? maxMoney / weakenTime : maxMoney;
    }
    scored.push({ host, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.host);
}

/**
 * Batch threads for `target` at prepped state. With Formulas.exe this is exact
 * even mid-drift; without it we fall back to live analyze values (conservative
 * on unprepped servers — they overestimate, which for sizing is the safe side).
 */
function estimateBatchThreads(ns: NS, target: string, fraction: number): BatchThreads | null {
  if (!ns.fileExists("Formulas.exe", "home")) return computeBatchThreads(ns, target, fraction);

  const player = ns.getPlayer();
  const prepped = preppedCopy(ns, target);
  const perThread = ns.formulas.hacking.hackPercent(prepped, player);
  if (perThread <= 0) return null;
  const hack = Math.max(1, Math.floor(fraction / perThread));
  const actual = Math.min(hack * perThread, 0.99);
  const afterHack = preppedCopy(ns, target);
  afterHack.moneyAvailable = (afterHack.moneyMax ?? 0) * (1 - actual);
  const grow = Math.max(1, Math.ceil(ns.formulas.hacking.growThreads(afterHack, player, afterHack.moneyMax ?? 0) * 1.1));
  const weaken1 = Math.max(1, Math.ceil((hack * 0.002) / 0.05));
  const weaken2 = Math.max(1, Math.ceil((grow * 0.004) / 0.05));
  return { hack, weaken1, grow, weaken2, fraction: actual };
}

interface Assignment {
  host: string;
  target: string;
  /** True if the controller needs to be (re)launched this pass. */
  redeploy: boolean;
}

/**
 * What batching a target can yield, precomputed once per pass so host/target
 * matching is cheap. `rungs` holds the fraction ladder the controller itself
 * will walk (full --hackFraction, halved until MIN_HACK_FRACTION), so the
 * manager predicts exactly what a given host will end up running.
 */
interface TargetPlan {
  target: string;
  weakenTime: number;
  /** Most batches that can be in flight at once (one lands every 4·gap). */
  maxDepth: number;
  rungs: { ram: number; moneyPerBatch: number }[];
}

/**
 * Decide which host batches which target. Sticky first: hosts already running
 * a controller on a still-valid, un-duplicated target keep it (killing a
 * controller wastes its prep). Then each idle host, biggest first, takes the
 * unclaimed target with the best ACHIEVABLE $/sec on that host — money per
 * batch times the batch depth the host's RAM sustains, over the cycle time.
 * That's what keeps a high-security, high-value target off a small host: with
 * little RAM it gets few threads and few concurrent cycles there, so a cheaper,
 * faster target scores higher for that host.
 */
function planAssignments(
  ns: NS,
  servers: string[],
  targets: string[],
  controllerRam: number,
  rams: WorkerRams,
  cfg: Config,
  forceRedeploy: boolean,
  log: ILogger,
): Assignment[] {
  const validTargets = new Set(targets);
  const assignments: Assignment[] = [];
  const claimed = new Set<string>();
  const idleHosts: { host: string; usable: number }[] = [];

  const hosts = servers.filter((h) => ns.hasRootAccess(h) && ns.getServerMaxRam(h) > 0);
  for (const host of hosts) {
    const running = ns.ps(host).filter((p) => p.filename === CONTROLLER);
    const current = running.length > 0 ? String(running[0].args[0]) : null;

    if (!forceRedeploy && current && validTargets.has(current) && !claimed.has(current)) {
      claimed.add(current);
      assignments.push({ host, target: current, redeploy: false });
      continue;
    }

    // Idle, stale (dup/invalid target), or force-redeploy: measure what's
    // usable. Our own batch scripts are reclaimable (a redeploy kills them);
    // other scripts' RAM is not. Home also keeps its reserve — the same one
    // deployController passes to the controller.
    const maxRam = ns.getServerMaxRam(host);
    const otherUsed = Math.max(0, ns.getServerUsedRam(host) - ramUsedByBatchScripts(ns, host, rams, controllerRam));
    const reserve = host === "home" ? Math.max(cfg.homeReserve, (1 - cfg.homeMaxPct) * maxRam) : 0;
    const usable = maxRam - reserve - otherUsed - controllerRam;
    if (usable > 0) idleHosts.push({ host, usable });
  }

  // Each idle host, biggest first, takes the unclaimed target it can earn the
  // most from given its RAM.
  const plans = new Map<string, TargetPlan>();
  for (const target of targets) {
    const plan = buildTargetPlan(ns, target, rams, cfg);
    if (plan) plans.set(target, plan);
  }
  idleHosts.sort((a, b) => b.usable - a.usable);
  for (const { host, usable } of idleHosts) {
    let bestTarget: string | null = null;
    let bestRate = 0;
    for (const target of targets) {
      if (claimed.has(target)) continue;
      const plan = plans.get(target);
      if (!plan) continue;
      const rate = achievableRate(plan, usable);
      if (rate > bestRate) {
        bestRate = rate;
        bestTarget = target;
      }
    }
    if (bestTarget) {
      claimed.add(bestTarget);
      assignments.push({ host, target: bestTarget, redeploy: true });
      log.log(
        `${host} (${ns.format.ram(usable)}) → ${bestTarget} at ~$${ns.format.number(bestRate)}/s estimated.`,
        LogLevel.VERBOSE,
      );
    } else {
      log.log(`${host}: no unclaimed target fits its ${ns.format.ram(usable)} — idle this pass.`, LogLevel.DEBUG);
    }
  }
  return assignments;
}

/**
 * Precompute a target's fraction ladder: batch RAM and expected money per
 * batch (maxMoney · fraction · hackChance) at each fraction the controller
 * might settle on. Uses prepped-state Formulas numbers when available, live
 * analyze values otherwise.
 */
function buildTargetPlan(ns: NS, target: string, rams: WorkerRams, cfg: Config): TargetPlan | null {
  const maxMoney = ns.getServerMaxMoney(target);
  let weakenTime: number;
  let chance: number;
  if (ns.fileExists("Formulas.exe", "home")) {
    const prepped = preppedCopy(ns, target);
    const player = ns.getPlayer();
    weakenTime = ns.formulas.hacking.weakenTime(prepped, player);
    chance = ns.formulas.hacking.hackChance(prepped, player);
  } else {
    weakenTime = ns.getWeakenTime(target);
    chance = ns.hackAnalyzeChance(target);
  }
  if (weakenTime <= 0 || chance <= 0) return null;

  const rungs: TargetPlan["rungs"] = [];
  for (let f = cfg.hackFraction; f >= MIN_HACK_FRACTION; f /= 2) {
    const threads = estimateBatchThreads(ns, target, f);
    if (!threads) break;
    rungs.push({ ram: batchRam(threads, rams), moneyPerBatch: maxMoney * threads.fraction * chance });
  }
  if (rungs.length === 0) return null;
  return { target, weakenTime, maxDepth: Math.max(1, Math.floor(weakenTime / (4 * cfg.gap))), rungs };
}

/**
 * Best $/sec a host with `usable` RAM can pull from this target: for each
 * fraction rung that fits, money per batch × concurrent batches the RAM
 * sustains (capped at the pipeline's max depth) ÷ cycle time. A smaller
 * fraction at greater depth often beats a bigger fraction at depth 1, so all
 * rungs are checked, mirroring how the controller degrades on small hosts.
 */
function achievableRate(plan: TargetPlan, usable: number): number {
  let best = 0;
  for (const rung of plan.rungs) {
    if (rung.ram > usable) continue;
    const depth = Math.min(Math.floor(usable / rung.ram), plan.maxDepth);
    best = Math.max(best, (rung.moneyPerBatch * depth) / (plan.weakenTime / 1000));
  }
  return best;
}

/** RAM on `host` currently used by our own batch scripts (reclaimable on redeploy). */
function ramUsedByBatchScripts(ns: NS, host: string, rams: WorkerRams, controllerRam: number): number {
  let used = 0;
  for (const p of ns.ps(host)) {
    if (p.filename === CONTROLLER) used += controllerRam;
    else if (p.filename === WORKERS[0]) used += p.threads * rams.hack;
    else if (p.filename === WORKERS[1]) used += p.threads * rams.grow;
    else if (p.filename === WORKERS[2]) used += p.threads * rams.weaken;
  }
  return used;
}

/** Kill any batch scripts on the host and launch a fresh controller for `target`. */
function deployController(ns: NS, host: string, target: string, cfg: Config, log: ILogger): void {
  for (const p of ns.ps(host)) {
    if (p.filename === CONTROLLER || WORKERS.includes(p.filename)) ns.kill(p.pid);
  }

  const reserve =
    host === "home" ? Math.max(cfg.homeReserve, (1 - cfg.homeMaxPct) * ns.getServerMaxRam(host)) : 0;
  const pid = ns.exec(
    CONTROLLER,
    host,
    1,
    target,
    "--hackFraction",
    cfg.hackFraction,
    "--gap",
    cfg.gap,
    "--reserve",
    reserve,
    "--logLevel",
    cfg.logLevel,
  );
  if (pid === 0) {
    log.log(`${host}: failed to launch controller for ${target}.`, LogLevel.WARNING);
  } else {
    log.log(`${host}: batching ${target} (pid ${pid}).`, LogLevel.INFO);
  }
}

/**
 * Buy (or, when slots are full, upgrade) at most one cloud server per pass,
 * sized for the best target no batcher has claimed: controller + depth
 * concurrent batches + headroom, rounded UP to a power of 2 and no further —
 * "big enough with a bit to spare, don't overbuy".
 */
function purchasePass(
  ns: NS,
  targets: string[],
  assignments: Assignment[],
  controllerRam: number,
  rams: WorkerRams,
  cfg: Config,
  log: ILogger,
): void {
  const claimed = new Set(assignments.map((a) => a.target));
  const nextTarget = targets.find((t) => !claimed.has(t));
  if (!nextTarget) {
    log.log("every candidate target already has a batcher — nothing to buy for.", LogLevel.DEBUG);
    return;
  }

  const threads = estimateBatchThreads(ns, nextTarget, cfg.hackFraction);
  if (!threads) return;
  const needed = (controllerRam + batchRam(threads, rams) * cfg.depth) * (1 + cfg.headroom);
  const size = Math.min(2 ** Math.ceil(Math.log2(Math.max(needed, 2))), ns.cloud.getRamLimit());
  const budget = ns.getServerMoneyAvailable("home") * cfg.spendFraction;

  const owned = ns.cloud.getServerNames();
  if (owned.length < ns.cloud.getServerLimit()) {
    const cost = ns.cloud.getServerCost(size);
    if (cost > budget) {
      log.log(
        `next server for ${nextTarget}: ${ns.format.ram(size)} at $${ns.format.number(cost)} — over budget ` +
          `($${ns.format.number(budget)}), waiting.`,
        LogLevel.VERBOSE,
      );
      return;
    }
    const name = ns.cloud.purchaseServer(cfg.prefix, size);
    if (name === "") {
      log.log(`purchaseServer(${cfg.prefix}, ${size}) failed unexpectedly.`, LogLevel.WARNING);
      return;
    }
    log.log(`purchased ${name} (${ns.format.ram(size)}) for $${ns.format.number(cost)} — will batch ${nextTarget}.`, LogLevel.INFO);
    return;
  }

  // Slots full — upgrade the smallest server if it's below the desired size.
  const smallest = owned.reduce((min, h) => (ns.getServerMaxRam(h) < ns.getServerMaxRam(min) ? h : min), owned[0]);
  if (ns.getServerMaxRam(smallest) >= size) return;
  const cost = ns.cloud.getServerUpgradeCost(smallest, size);
  if (cost <= 0 || cost > budget) return;
  if (ns.cloud.upgradeServer(smallest, size)) {
    log.log(`upgraded ${smallest} to ${ns.format.ram(size)} for $${ns.format.number(cost)}.`, LogLevel.INFO);
  }
}
