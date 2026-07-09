import { NS, Server } from "../NetScriptDefinitions";
import { walkServers } from "shared/serverWalker";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpLogger";
import {
  batchRam,
  BatchThreads,
  computeBatchThreads,
  GROW_BUFFER,
  MIN_HACK_FRACTION,
  WorkerRams,
} from "shared/batchMath";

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
 *   3. Assigns batchers: one UNIQUE target per controller (two batchers on
 *      one target desync each other), and as many controllers per host as its
 *      RAM earns from — each granted an explicit --budget. Matching is
 *      target-major: each target, best first, goes to whichever host can
 *      extract the most $/sec from it (ties to the smallest adequate host, so
 *      dedicated purchased servers keep their jobs and home doesn't hoard —
 *      home is just another host and may get nothing in a fresh bitnode).
 *      A host's first controller may run degraded on a small host, but
 *      additional targets are only stacked when the leftover RAM fits the
 *      target's full-fraction batch at ≥ --depth concurrent cycles
 *      (near-constant payouts, not a sliver that completes once per weaken
 *      time). Existing healthy controllers are left alone — killing one
 *      throws away its prep work — so assignment is sticky; only leftover RAM
 *      gets new targets.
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
 *   --depth 16            concurrent batches a purchased server should fit;
 *                         also the minimum full-fraction depth required to
 *                         stack an extra target onto a host
 *   --headroom 0.2        extra RAM fraction on top when sizing purchases
 *   --spendFraction 0.5   buy/upgrade only when cost ≤ this fraction of cash
 *   --prefix batch        purchased server name prefix
 *   --buy true            set false to disable purchasing entirely
 *   --backdoor true       install backdoors via Singularity (never the
 *                         World Daemon — that backdoor ends the BitNode)
 *   --programs true       buy the Tor router and every darkweb program as
 *                         money allows (except DarkscapeNavigator.exe and
 *                         Formulas.exe)
 *   --logLevel 2          0=ERROR 1=WARNING 2=INFO 3=VERBOSE 4=DEBUG
 *
 * Design: docs/superpowers/specs/2026-07-05-hwgw-batcher-design.md
 */

const CONTROLLER = "batch-controller.js";
const WORKERS = ["batch-hack.js", "batch-grow.js", "batch-weaken.js"];
/** NEVER auto-backdoor: backdooring the World Daemon ENDS THE BITNODE. */
const WORLD_DAEMON = "w0r1d_d43m0n";
/**
 * Darkweb programs the manager must NOT buy: DarkscapeNavigator unlocks the
 * Dark Net (a deliberate player choice), Formulas is $5b (bootstrap handles
 * it on its own schedule).
 */
const EXCLUDED_PROGRAMS = new Set<string>(["DarkscapeNavigator.exe", "Formulas.exe"]);
const TOR_COST = 200_000;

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
    ["backdoor", true],
    ["programs", true],
    ["logLevel", LogLevel.INFO],
  ]);
  const interval = flags.interval as number;
  const buy = flags.buy as boolean;
  const wantBackdoor = flags.backdoor as boolean;
  const wantPrograms = flags.programs as boolean;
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

  const log: ILogger = new OtlpLogger(ns, { level: cfg.logLevel });
  const otel = log; // spans/metrics ride the ILogger interface (ns.telemetry underneath)

  // Backdooring and program-buying need Singularity (SF-4) — feature-detect once.
  let hasSingularity = false;
  try {
    ns.singularity.getCurrentServer();
    hasSingularity = true;
  } catch {
    log.log("Singularity (SF-4) unavailable — skipping auto-backdoor and program purchases.", LogLevel.VERBOSE);
  }
  const canBackdoor = wantBackdoor && hasSingularity;
  const canBuyPrograms = wantPrograms && hasSingularity;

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
    //    Paths from home are kept for Singularity backdoor navigation.
    const walkSpan = otel.traces.startSpan("walk-root", { parent: passSpan });
    const servers: string[] = [];
    const paths = new Map<string, string[]>();
    walkServers(ns, (node) => {
      servers.push(node.hostname);
      paths.set(node.hostname, node.path);
    });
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
        deployController(ns, a.host, a.target, a.budget, cfg, log);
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

    // 5) Tor + darkweb programs (more port crackers = more rooted servers
    //    next pass). Excluded: DarkscapeNavigator, Formulas.
    if (canBuyPrograms) {
      try {
        purchasePrograms(ns, log);
      } catch (err) {
        log.log(`program purchase pass failed: ${String(err)}`, LogLevel.WARNING);
      }
    }

    // 6) Backdoor every eligible server (NEVER the World Daemon). Blocks
    //    ~hack time per install, so it runs after everything else in the pass.
    if (canBackdoor) {
      const backdoorSpan = otel.traces.startSpan("backdoor", { parent: passSpan });
      const installed = await installBackdoors(ns, paths, log);
      if (installed > 0) log.log(`Installed ${installed} backdoor(s) this pass.`, LogLevel.INFO);
      otel.traces.endSpan(backdoorSpan, { attributes: { installed } });
    }

    otel.traces.endSpan(passSpan, { attributes: { rooted, batchers: assignments.length } });
    firstPass = false;
    await ns.sleep(interval);
  }
}

/**
 * Buy the Tor router, then every darkweb program we're missing and can afford
 * — EXCEPT the excluded ones (DarkscapeNavigator: a deliberate player unlock;
 * Formulas: $5b, bootstrap's job). The program list comes from the darkweb
 * itself, so fork-added programs are covered automatically.
 */
function purchasePrograms(ns: NS, log: ILogger): void {
  if (!ns.hasTorRouter()) {
    if (ns.getServerMoneyAvailable("home") >= TOR_COST && ns.singularity.purchaseTor()) {
      log.log("Bought the Tor router.", LogLevel.INFO);
    }
    return; // no darkweb access until Tor exists
  }

  for (const program of ns.singularity.getDarkwebPrograms()) {
    if (EXCLUDED_PROGRAMS.has(program) || ns.fileExists(program, "home")) continue;
    const cost = ns.singularity.getDarkwebProgramCost(program);
    if (cost <= 0 || ns.getServerMoneyAvailable("home") < cost) continue;
    if (ns.singularity.purchaseProgram(program)) {
      log.log(`Bought ${program} for $${ns.format.number(cost)}.`, LogLevel.INFO);
    }
  }
}

/**
 * Install backdoors via Singularity on every eligible server: rooted, hacking
 * level met, not already backdoored, not player-owned — and NEVER the World
 * Daemon, whose backdoor ends the BitNode (that click stays manual). For each
 * one we walk the network path from home with singularity.connect hop-by-hop,
 * run installBackdoor (which awaits ~the hack time), then return to home.
 * Per-server try/catch so one failure can't abort the rest.
 */
async function installBackdoors(ns: NS, paths: Map<string, string[]>, log: ILogger): Promise<number> {
  const myLevel = ns.getHackingLevel();
  let installed = 0;

  for (const [host, path] of paths) {
    if (host === "home" || host === WORLD_DAEMON) continue;

    let server;
    try {
      server = ns.getServer(host);
    } catch (err) {
      log.log(`backdoor: getServer(${host}) failed: ${String(err)}`, LogLevel.DEBUG);
      continue;
    }
    if (server.purchasedByPlayer) continue; // home / cloud — can't backdoor
    if (!server.hasAdminRights) continue; // need root first
    if (server.backdoorInstalled) continue; // already done
    if ((server.requiredHackingSkill ?? 0) > myLevel) continue; // level too low

    try {
      // Navigate home -> ... -> host. path[0] is "home"; connect each hop.
      ns.singularity.connect("home");
      let reached = true;
      for (let i = 1; i < path.length; i++) {
        if (!ns.singularity.connect(path[i])) {
          log.log(`backdoor: connect to ${path[i]} failed (path to ${host}).`, LogLevel.WARNING);
          reached = false;
          break;
        }
      }
      if (!reached) continue;

      log.log(`Backdooring ${host} (ETA ${ns.format.time(ns.getHackTime(host))})...`, LogLevel.INFO);
      await ns.singularity.installBackdoor();
      installed++;
      log.log(`Backdoor installed on ${host}.`, LogLevel.INFO);
    } catch (err) {
      log.log(`backdoor failed on ${host}: ${String(err)}`, LogLevel.WARNING);
    } finally {
      try {
        ns.singularity.connect("home"); // always return home so nothing else is disrupted
      } catch {
        /* ignore — nothing we can do */
      }
    }
  }

  return installed;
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
 * Ratios that rescale LIVE readings of an unprepped target to its prepped
 * (min-security) state, for when Formulas.exe isn't available. Without this,
 * high-value targets — which sit at high security until a controller preps
 * them — look terrible at planning time (near-zero hack chance, tiny
 * per-thread steal inflating batch RAM, long weaken times) and the manager
 * ends up preferring foodnstuff-tier servers it should ignore.
 *
 * Replicated from the game's formulas (src/Hacking.ts, src/Server/formulas/
 * grow.ts — quoted in docs/game-architecture/hacking.md); every player/
 * BitNode multiplier cancels in the ratio, so these are exact:
 *   chance, percent/thread ∝ (100 − sec)
 *   hack/grow/weaken time  ∝ 2.5·reqSkill·sec + 500
 *   grow threads           ∝ 1 / min(log1p(0.03/sec), ServerMaxGrowthLog)
 */
function preppedScaling(ns: NS, target: string): { money: number; time: number; grow: number } {
  const cur = Math.min(ns.getServerSecurityLevel(target), 99); // clamp: at 100 the live ratios degenerate
  const min = ns.getServerMinSecurityLevel(target);
  const req = ns.getServerRequiredHackingLevel(target);
  const MAX_GROWTH_LOG = 0.00349388925425578; // log1p(0.0035), ServerConstants.ServerMaxGrowthLog
  const growthLog = (sec: number): number => Math.min(Math.log1p(0.03 / sec), MAX_GROWTH_LOG);
  return {
    money: (100 - min) / (100 - cur),
    time: (2.5 * req * min + 500) / (2.5 * req * cur + 500),
    grow: growthLog(cur) / growthLog(min),
  };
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
      // Live values describe the UNPREPPED server — rescale to prepped state
      // or rich high-security targets always lose to prepped junk ones.
      const s = preppedScaling(ns, host);
      const chance = Math.min(1, ns.hackAnalyzeChance(host) * s.money);
      const weakenTime = ns.getWeakenTime(host) * s.time;
      score = weakenTime > 0 ? (maxMoney * chance) / weakenTime : 0;
    }
    scored.push({ host, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.host);
}

/**
 * Batch threads for `target` at prepped state. With Formulas.exe this is exact
 * even mid-drift; without it, live analyze values are rescaled to min-security
 * via preppedScaling — otherwise an unprepped high-value target's batch RAM is
 * overestimated by an order of magnitude and it never gets assigned at all.
 */
function estimateBatchThreads(ns: NS, target: string, fraction: number): BatchThreads | null {
  if (!ns.fileExists("Formulas.exe", "home")) {
    const s = preppedScaling(ns, target);
    const perThread = ns.hackAnalyze(target) * s.money;
    if (perThread <= 0) return null;
    const hack = Math.max(1, Math.floor(fraction / perThread));
    const actual = Math.min(hack * perThread, 0.99);
    const grow = Math.max(1, Math.ceil(ns.growthAnalyze(target, 1 / (1 - actual)) * s.grow * GROW_BUFFER));
    const weaken1 = Math.max(1, Math.ceil((hack * 0.002) / 0.05));
    const weaken2 = Math.max(1, Math.ceil((grow * 0.004) / 0.05));
    return { hack, weaken1, grow, weaken2, fraction: actual };
  }

  const player = ns.getPlayer();
  const prepped = preppedCopy(ns, target);
  const perThread = ns.formulas.hacking.hackPercent(prepped, player);
  if (perThread <= 0) return null;
  const hack = Math.max(1, Math.floor(fraction / perThread));
  const actual = Math.min(hack * perThread, 0.99);
  const afterHack = preppedCopy(ns, target);
  afterHack.moneyAvailable = (afterHack.moneyMax ?? 0) * (1 - actual);
  const grow = Math.max(
    1,
    Math.ceil(ns.formulas.hacking.growThreads(afterHack, player, afterHack.moneyMax ?? 0) * GROW_BUFFER),
  );
  const weaken1 = Math.max(1, Math.ceil((hack * 0.002) / 0.05));
  const weaken2 = Math.max(1, Math.ceil((grow * 0.004) / 0.05));
  return { hack, weaken1, grow, weaken2, fraction: actual };
}

interface Assignment {
  host: string;
  target: string;
  /** RAM (GB) this controller's workers may occupy on the host. */
  budget: number;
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
 * Decide which controllers run where. A host can run SEVERAL controllers, one
 * target each, each with an explicit RAM budget — so a big host (looking at
 * you, home) is filled with as many targets as its RAM earns from, instead of
 * capping out at one target's saturation point.
 *
 * Sticky first: controllers already running on a still-valid, un-duplicated
 * target keep their slot and budget (killing one wastes its prep — and a
 * prepping controller's RAM usage is bursty, so budgets, not live usage, are
 * what's subtracted). Then every host's REMAINING RAM is filled: repeatedly
 * grant the unclaimed target with the best achievable $/sec a budget equal to
 * the RAM it can actually use there (batch RAM × depth, capped at the
 * pipeline's timing limit — beyond that more RAM earns nothing and the next
 * target gets a slot instead).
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

  const plans = new Map<string, TargetPlan>();
  for (const target of targets) {
    const plan = buildTargetPlan(ns, target, rams, cfg);
    if (plan) plans.set(target, plan);
  }

  const fillable: { host: string; remaining: number }[] = [];
  const hosts = servers.filter((h) => ns.hasRootAccess(h) && ns.getServerMaxRam(h) > 0);
  for (const host of hosts) {
    const maxRam = ns.getServerMaxRam(host);
    const otherUsed = Math.max(0, ns.getServerUsedRam(host) - ramUsedByBatchScripts(ns, host, rams, controllerRam));
    const reserve = host === "home" ? Math.max(cfg.homeReserve, (1 - cfg.homeMaxPct) * maxRam) : 0;
    let remaining = maxRam - reserve - otherUsed;

    // Sticky: keep healthy controllers and subtract their granted budgets.
    // Stale ones (dup/invalid target, unparseable budget, force-redeploy) are
    // killed along with their workers so the RAM counts as free again.
    for (const p of ns.ps(host).filter((proc) => proc.filename === CONTROLLER)) {
      const target = String(p.args[0]);
      const budget = parseBudget(p.args);
      if (!forceRedeploy && budget !== null && validTargets.has(target) && !claimed.has(target)) {
        claimed.add(target);
        assignments.push({ host, target, budget, redeploy: false });
        remaining -= budget + controllerRam;
      } else {
        killTargetScripts(ns, host, p.pid, target);
        log.log(`${host}: retired stale controller for ${target}.`, LogLevel.VERBOSE);
      }
    }
    if (remaining > controllerRam) fillable.push({ host, remaining });
  }

  // Fill leftover RAM target-major: each target, best-scored first, goes to
  // whichever host can extract the most $/sec from it — NOT to home or the
  // biggest pool by default. Rates cap at the target's saturation depth, so
  // when several hosts would all saturate a target, the SMALLEST adequate one
  // wins (best-fit): dedicated purchased servers keep the jobs they were
  // sized for, and big pools stay free for targets that need them. A host's
  // FIRST controller may run degraded (small hosts should still batch
  // something), but an ADDITIONAL target is only stacked when the leftover
  // fits the target's FULL-fraction batch at ≥ --depth concurrency — enough
  // parallel cycles to pay out near-constantly, not a sliver that completes
  // once per weaken time.
  const hasController = new Set(assignments.map((a) => a.host));
  for (const target of targets) {
    if (claimed.has(target)) continue;
    const plan = plans.get(target);
    if (!plan) continue;

    let bestHost: { host: string; remaining: number } | null = null;
    let best: Allocation | null = null;
    for (const f of fillable) {
      const avail = f.remaining - controllerRam;
      if (avail <= 0) continue;
      const alloc = hasController.has(f.host)
        ? fullAllocation(plan, avail, cfg.depth)
        : bestAllocation(plan, avail);
      if (!alloc) continue;
      const better =
        !best ||
        !bestHost ||
        alloc.rate > best.rate * 1.001 ||
        (alloc.rate > best.rate * 0.999 && f.remaining < bestHost.remaining);
      if (better) {
        best = alloc;
        bestHost = f;
      }
    }
    if (!bestHost || !best) continue;

    claimed.add(target);
    hasController.add(bestHost.host);
    assignments.push({ host: bestHost.host, target, budget: best.budget, redeploy: true });
    bestHost.remaining -= best.budget + controllerRam;
    log.log(
      `${target} → ${bestHost.host}: budget ${ns.format.ram(best.budget)}, ~$${ns.format.number(best.rate)}/s ` +
        `estimated (${ns.format.ram(Math.max(0, bestHost.remaining))} left on host).`,
      LogLevel.VERBOSE,
    );
  }
  return assignments;
}

/** The --budget value a running controller was launched with, or null. */
function parseBudget(args: (string | number | boolean)[]): number | null {
  const i = args.indexOf("--budget");
  if (i === -1 || i + 1 >= args.length) return null;
  const budget = Number(args[i + 1]);
  return Number.isFinite(budget) && budget > 0 ? budget : null;
}

/** Kill a controller and the workers it launched (identified by target arg). */
function killTargetScripts(ns: NS, host: string, controllerPid: number, target: string): void {
  ns.kill(controllerPid);
  for (const p of ns.ps(host)) {
    if (WORKERS.includes(p.filename) && String(p.args[0]) === target) ns.kill(p.pid);
  }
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
    const s = preppedScaling(ns, target);
    weakenTime = ns.getWeakenTime(target) * s.time;
    chance = Math.min(1, ns.hackAnalyzeChance(target) * s.money);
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

interface Allocation {
  /** Estimated $/sec from this target with the granted budget. */
  rate: number;
  /** RAM the controller's workers can actually use (batch RAM × depth). */
  budget: number;
}

/**
 * What a host's FIRST controller can pull from this target with `usable` RAM,
 * mirroring what the controller will actually do: take the largest fraction
 * rung that fits (the cycle's needed RAM is set by the target, not stretched
 * to the host), then count how many of those full cycles the leftover RAM can
 * overlap. Rungs are in descending-fraction order. Degraded fractions and
 * depth 1 are allowed — a small host should still batch something.
 */
function bestAllocation(plan: TargetPlan, usable: number): Allocation | null {
  for (const rung of plan.rungs) {
    if (rung.ram > usable) continue;
    const depth = Math.min(Math.floor(usable / rung.ram), plan.maxDepth);
    return { rate: (rung.moneyPerBatch * depth) / (plan.weakenTime / 1000), budget: rung.ram * depth };
  }
  return null;
}

/**
 * Allocation for STACKING an additional target onto a host: only the
 * full-fraction batch counts (rungs[0]), and only when it fits at least
 * `minDepth` concurrent cycles — the bar for "this slot pays out near-
 * constantly". Returns null when the leftover RAM doesn't clear that bar.
 */
function fullAllocation(plan: TargetPlan, usable: number, minDepth: number): Allocation | null {
  const rung = plan.rungs[0];
  const depth = Math.min(Math.floor(usable / rung.ram), plan.maxDepth);
  if (depth < Math.min(minDepth, plan.maxDepth)) return null;
  return { rate: (rung.moneyPerBatch * depth) / (plan.weakenTime / 1000), budget: rung.ram * depth };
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

/**
 * Launch a controller for one assignment. Stale controllers were already
 * killed during planning — no killing here, since a host may be running
 * several healthy sibling controllers that must survive.
 */
function deployController(ns: NS, host: string, target: string, budget: number, cfg: Config, log: ILogger): void {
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
    "--budget",
    budget,
    "--logLevel",
    cfg.logLevel,
  );
  if (pid === 0) {
    log.log(`${host}: failed to launch controller for ${target}.`, LogLevel.WARNING);
  } else {
    log.log(`${host}: batching ${target} with ${ns.format.ram(budget)} budget (pid ${pid}).`, LogLevel.INFO);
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
