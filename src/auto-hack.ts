import { NS } from "../NetScriptDefinitions";
import { walkServers } from "shared/serverWalker";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpLogger";

/**
 * Beginner auto-hacker / orchestrator.
 *
 * Every pass it:
 *   1. Crawls the whole network from `home`, plus any purchased cloud servers
 *      (ns.cloud.getServerNames) which may not appear in the network scan.
 *   2. Roots every server it can (opens ports with whatever .exe programs you
 *      own, then NUKEs). Cloud servers are owned, so they already have root.
 *   3. Spreads the fleet across MULTIPLE targets: it ranks hackable servers by
 *      throughput and caps each at the RAM it can productively absorb (one
 *      hack→grow→weaken cycle), so the best targets fill first and surplus RAM
 *      flows to the next target instead of over-saturating one. This avoids the
 *      waste of 50 servers all hammering (and uncoordinatedly depleting) a
 *      single target.
 *   4. Syncs EVERY script on home (all .js, shared libs included) to every rooted
 *      server, overwriting stale copies so the whole fleet stays up to date each
 *      pass — not just the worker.
 *   5. Deploys hgw-worker.js onto every rooted server (cloud servers included),
 *      filling each one's RAM with workers aimed at its assigned target(s).
 *   6. If Singularity (Source-File 4) is available, installs backdoors on every
 *      eligible server (rooted, level met, not owned, not already backdoored).
 *
 * On home it never pushes total RAM usage above `homeMaxPct` (default 75%), so
 * home always keeps at least 25% free for other scripts.
 *
 * Run it on home and leave it going:
 *   run auto-hack.js
 *   run auto-hack.js --target foodnstuff   (force ALL hosts onto one target)
 *   run auto-hack.js --hackFraction 0.3    (size targets to skim 30% per cycle)
 *   run auto-hack.js --oversample 2        (give each target 2x its RAM budget)
 *   run auto-hack.js --homeReserve 16      (also keep at least 16 GB of home free)
 *   run auto-hack.js --homeMaxPct 0.5      (use at most 50% of home RAM)
 *   run auto-hack.js --backdoor false      (don't auto-install backdoors)
 *
 * See docs/game-architecture/servers-and-network.md (crawl + rooting) and
 * hacking.md (the HGW loop) for the mechanics behind this.
 */

const WORKER = "hgw-worker.js";

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["interval", 10000], // ms between management passes
    ["homeReserve", 8], // GB of home RAM to leave free for other scripts
    ["target", ""], // force ALL hosts onto one target; empty = multi-target auto
    ["homeMaxPct", 0.75], // never push home RAM usage above this fraction
    ["hackFraction", 0.5], // money fraction a target is sized to skim per cycle
    ["oversample", 1.0], // multiplier on each target's RAM budget
    ["backdoor", true], // install backdoors via Singularity (if SF-4 is available)
    ["logLevel", LogLevel.INFO], // 0=ERROR 1=WARNING 2=INFO 3=VERBOSE 4=DEBUG
  ]);
  const interval = flags.interval as number;
  const homeReserve = flags.homeReserve as number;
  const forcedTarget = flags.target as string;
  const homeMaxPct = flags.homeMaxPct as number;
  const hackFraction = flags.hackFraction as number;
  const oversample = flags.oversample as number;
  const wantBackdoor = flags.backdoor as boolean;

  // Engine-built-in OTLP telemetry (ns.telemetry) — logs ship through the
  // game's pipeline AND echo to this script's tail; every management pass is
  // traced (auto-hack.pass > walk / root / sync / plan / deploy / backdoor).
  // Run `auto-hack.js --logLevel 4` for DEBUG output.
  const log: ILogger = new OtlpLogger(ns, { level: flags.logLevel as number });
  const otel = log; // spans ride the ILogger interface (ns.telemetry underneath)

  const workerRam = ns.getScriptRam(WORKER);
  if (workerRam === 0) {
    log.log(`${WORKER} not found in-game. Make sure it compiled and synced.`, LogLevel.ERROR);
    return;
  }

  // Singularity (SF-4) is needed to auto-install backdoors. The ns.singularity
  // object always exists, but its functions throw without SF-4 — so feature-detect
  // by making one cheap call and seeing if it succeeds.
  let canBackdoor = false;
  if (wantBackdoor) {
    try {
      ns.singularity.getCurrentServer();
      canBackdoor = true;
    } catch {
      log.log("Singularity (SF-4) unavailable — skipping auto-backdoor.", LogLevel.VERBOSE);
    }
  }

  log.log(`auto-hack started — worker ${workerRam.toFixed(2)} GB/thread, logLevel ${flags.logLevel}.`, LogLevel.INFO);

  // On the first management pass we force-redeploy every worker: push the latest
  // hgw-worker.js to each host (overwriting any stale copy) and restart running
  // workers. This is why re-running auto-hack picks up new worker code.
  let firstPass = true;
  let passNum = 0;

  while (true) {
    // Each management pass is one trace: a root span with a child per phase.
    passNum++;
    const passSpan = otel.traces.startSpan("auto-hack.pass", { attributes: { pass: passNum, firstPass } });

    // 1) Walk the WHOLE network (recursively), logging each server as we reach it.
    //    Keep each server's path from home — Singularity backdoor navigation needs it.
    const walkSpan = otel.traces.startSpan("walk", { parent: passSpan });
    const servers: string[] = [];
    const paths = new Map<string, string[]>();
    walkServers(ns, (node) => {
      servers.push(node.hostname);
      paths.set(node.hostname, node.path);
      log.log(`walk: ${node.hostname} (depth ${node.depth}, via ${node.parent ?? "—"})`, LogLevel.DEBUG);
    });

    // 1b) Include purchased cloud servers — in this build they may not show up in
    //     the network scan, so add them explicitly (deduped against the walk).
    try {
      const known = new Set(servers);
      let added = 0;
      for (const host of ns.cloud.getServerNames()) {
        if (!known.has(host)) {
          servers.push(host);
          added++;
          log.log(`cloud: ${host} (added, not in scan).`, LogLevel.DEBUG);
        }
      }
      if (added > 0) log.log(`Added ${added} cloud server(s) beyond the scan.`, LogLevel.VERBOSE);
    } catch (err) {
      log.log(`cloud.getServerNames unavailable: ${String(err)}`, LogLevel.DEBUG);
    }

    log.log(`Walked ${servers.length} servers (incl. cloud).`, LogLevel.VERBOSE);
    otel.traces.endSpan(walkSpan, { attributes: { servers: servers.length } });

    // 2) Root everything reachable. Per-server try/catch so one odd server can't
    //    abort the pass.
    const rootSpan = otel.traces.startSpan("root", { parent: passSpan });
    let rooted = 0;
    for (const host of servers) {
      try {
        const had = ns.hasRootAccess(host);
        if (root(ns, host)) {
          rooted++;
          if (!had) log.log(`Rooted ${host}.`, LogLevel.INFO);
        } else {
          log.log(`Cannot root ${host} (need ${ns.getServerNumPortsRequired(host)} ports).`, LogLevel.DEBUG);
        }
      } catch (err) {
        log.log(`root failed on ${host}: ${String(err)}`, LogLevel.ERROR);
      }
    }

    otel.traces.endSpan(rootSpan, { attributes: { rooted, servers: servers.length } });

    // 2b) Sync ALL home scripts to every rooted server and keep them fresh. scp
    //     overwrites, so code recompiled while this runs propagates each pass; the
    //     list is recomputed every pass so newly-added scripts are picked up too.
    //     This also guarantees the worker's shared-library imports resolve on host.
    const syncSpan = otel.traces.startSpan("sync", { parent: passSpan });
    const scripts = ns.ls("home").filter((f) => f.endsWith(".js"));
    const rootedHosts = servers.filter((h) => h !== "home" && ns.hasRootAccess(h));
    const synced = syncScripts(ns, rootedHosts, scripts, log);
    log.log(`Synced ${scripts.length} scripts to ${synced}/${rootedHosts.length} rooted servers.`, LogLevel.VERBOSE);
    otel.traces.endSpan(syncSpan, { attributes: { scripts: scripts.length, synced, hosts: rootedHosts.length } });

    // 3) Build a per-host plan: host -> (target -> threads). Either force one
    //    target, or spread the fleet across multiple targets, capping each at the
    //    RAM it can absorb (a big host is split across several targets).
    const planSpan = otel.traces.startSpan("plan", { parent: passSpan });
    const deployHosts = servers.filter((h) => ns.hasRootAccess(h) && ns.getServerMaxRam(h) > 0);
    let plan: Map<string, Map<string, number>>;
    if (forcedTarget) {
      plan = new Map();
      for (const h of deployHosts) {
        const threads = Math.floor(deployableRam(ns, h, workerRam, homeReserve, homeMaxPct) / workerRam);
        if (threads >= 1) plan.set(h, new Map([[forcedTarget, threads]]));
      }
      log.log(`Forced target ${forcedTarget} for all hosts.`, LogLevel.VERBOSE);
      otel.traces.setSpanAttributes(planSpan, { forcedTarget });
    } else {
      const targets = candidateTargets(ns, servers);
      if (targets.length === 0) {
        log.log("No hackable target yet (level too low?). Waiting...", LogLevel.INFO);
        // Close out the trace before waiting — this pass is over.
        otel.traces.endSpan(planSpan, { attributes: { targets: 0 } });
        otel.traces.endSpan(passSpan, { attributes: { waiting: true } });
        await ns.sleep(interval);
        continue;
      }
      plan = allocate(ns, deployHosts, targets, workerRam, homeReserve, homeMaxPct, hackFraction, oversample, log);
      log.log(`${targets.length} candidate targets; planned ${plan.size} hosts.`, LogLevel.VERBOSE);
      otel.traces.setSpanAttributes(planSpan, { targets: targets.length });
    }
    otel.traces.endSpan(planSpan, { attributes: { hosts: plan.size } });

    // 4) Reconcile each host's running workers to its plan. Per-host try/catch so
    //    one bad server can't abort the pass.
    const deploySpan = otel.traces.startSpan("deploy", { parent: passSpan });
    let relaunched = 0;
    const perTarget = new Map<string, number>();
    for (const [host, hostPlan] of plan) {
      for (const [t, th] of hostPlan) perTarget.set(t, (perTarget.get(t) ?? 0) + th);
      try {
        if (deployHost(ns, host, hostPlan, firstPass, log) > 0) relaunched++;
      } catch (err) {
        log.log(`deploy failed on ${host}: ${String(err)}`, LogLevel.ERROR);
      }
    }

    const totalThreads = [...perTarget.values()].reduce((a, b) => a + b, 0);
    const top = [...perTarget.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([t, n]) => `${t}:${n}`)
      .join(" ");
    log.log(
      `rooted ${rooted}/${servers.length} | ${perTarget.size} targets, ${totalThreads} threads ` +
        `over ${plan.size} hosts (${relaunched} (re)deployed) | top ${top}`,
      LogLevel.INFO,
    );
    otel.traces.endSpan(deploySpan, {
      attributes: { hosts: plan.size, relaunched, threads: totalThreads, targets: perTarget.size },
    });

    // 5) If Singularity is available, install backdoors on eligible servers. This
    //    blocks (each backdoor takes ~hack time), so it runs after deployment.
    if (canBackdoor) {
      const backdoorSpan = otel.traces.startSpan("backdoor", { parent: passSpan });
      const installed = await installBackdoors(ns, paths, log);
      if (installed > 0) log.log(`Installed ${installed} backdoor(s) this pass.`, LogLevel.INFO);
      otel.traces.endSpan(backdoorSpan, { attributes: { installed } });
    }

    otel.traces.endSpan(passSpan, {
      attributes: { servers: servers.length, rooted, threads: totalThreads },
    });
    firstPass = false;
    await ns.sleep(interval);
  }
}

/**
 * Install backdoors via Singularity on every eligible server: rooted, hacking
 * level met, not already backdoored, and not owned (home / purchased). For each
 * one we walk the network path from home with singularity.connect (hop-by-hop),
 * run installBackdoor (which awaits ~the hack time), then return to home.
 * Per-server try/catch so one failure can't abort the rest. Returns the count
 * actually installed.
 */
async function installBackdoors(ns: NS, paths: Map<string, string[]>, log: ILogger): Promise<number> {
  const myLevel = ns.getHackingLevel();
  let installed = 0;

  for (const [host, path] of paths) {
    if (host === "home") continue;

    let server;
    try {
      server = ns.getServer(host);
    } catch (err) {
      log.log(`backdoor: getServer(${host}) failed: ${String(err)}`, LogLevel.DEBUG);
      continue;
    }
    if (server.purchasedByPlayer) continue; // home / purchased / cloud — can't backdoor
    if (!server.hasAdminRights) continue; // need root first
    if (server.backdoorInstalled) continue; // already done
    if ((server.requiredHackingSkill ?? 0) > myLevel) continue; // level too low

    try {
      // Navigate home -> ... -> host. path[0] is "home"; connect each subsequent hop.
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
        ns.singularity.connect("home"); // always return to home so other work isn't disrupted
      } catch {
        /* ignore — nothing we can do */
      }
    }
  }

  return installed;
}

/**
 * Copy `scripts` (all of home's .js files) to every host, overwriting whatever's
 * there so the fleet always runs the latest code. Per-host try/catch so one bad
 * server can't abort the pass. Returns the number of hosts that copied cleanly.
 */
function syncScripts(ns: NS, hosts: string[], scripts: string[], log: ILogger): number {
  if (scripts.length === 0) return 0;
  let synced = 0;
  for (const host of hosts) {
    try {
      if (ns.scp(scripts, host, "home")) {
        synced++;
      } else {
        log.log(`${host}: script sync (scp) returned false.`, LogLevel.WARNING);
      }
    } catch (err) {
      log.log(`${host}: script sync failed: ${String(err)}`, LogLevel.WARNING);
    }
  }
  return synced;
}

/** Open as many ports as we have programs for, then NUKE if that's enough. */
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

/**
 * Hackable servers (rooted, has money, level met) sorted best-first by a rough
 * throughput score: money per second of weaken time (rich + fast servers win).
 */
function candidateTargets(ns: NS, servers: string[]): string[] {
  const myLevel = ns.getHackingLevel();
  const scored: { host: string; score: number }[] = [];
  for (const host of servers) {
    if (host === "home" || !ns.hasRootAccess(host)) continue;
    const maxMoney = ns.getServerMaxMoney(host);
    if (maxMoney <= 0) continue;
    if (ns.getServerRequiredHackingLevel(host) > myLevel) continue;
    const weakenTime = ns.getWeakenTime(host);
    scored.push({ host, score: weakenTime > 0 ? maxMoney / weakenTime : maxMoney });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.host);
}

/**
 * RAM a host can devote to workers: its max, minus RAM used by NON-worker scripts
 * (our own workers are reclaimable since we redeploy them; other scripts — e.g.
 * auto-hack itself on home — are not), minus home's reserve.
 */
function deployableRam(ns: NS, host: string, workerRam: number, homeReserve: number, homeMaxPct: number): number {
  const maxRam = ns.getServerMaxRam(host);
  if (maxRam === 0) return 0;
  const workerThreads = ns
    .ps(host)
    .filter((p) => p.filename === WORKER)
    .reduce((sum, p) => sum + p.threads, 0);
  const nonWorkerUsed = Math.max(0, ns.getServerUsedRam(host) - workerThreads * workerRam);
  let cap = maxRam - nonWorkerUsed;
  if (host === "home") cap -= Math.max(homeReserve, (1 - homeMaxPct) * maxRam);
  return Math.max(0, cap);
}

/**
 * RAM a single target can productively absorb ≈ one hack→grow→weaken cycle:
 * threads to skim `hackFraction`, grow it back, and weaken off the added
 * security. Beyond this, extra threads just thrash the server (the over-
 * saturation we're avoiding). `oversample` widens the budget if you want more.
 * Uses current-state analyze functions (no Formulas.exe / SF-4 needed).
 */
function targetCapacityRam(ns: NS, target: string, workerRam: number, hackFraction: number, oversample: number): number {
  const perThread = ns.hackAnalyze(target); // money fraction stolen per thread
  const hackThreads = perThread > 0 ? Math.ceil(hackFraction / perThread) : 1000;
  const growThreads = Math.ceil(ns.growthAnalyze(target, 1 / (1 - hackFraction)));
  const weakenThreads = Math.ceil((hackThreads * 0.002 + growThreads * 0.004) / 0.05);
  const cycleThreads = hackThreads + growThreads + weakenThreads;
  return cycleThreads * workerRam * oversample;
}

/**
 * Build a per-host plan (host -> target -> threads). Two phases:
 *   1. Priority fill — for each target in value order, pull RAM from the host
 *      pool (largest first) until its budget is met. A big host naturally gets
 *      split across many targets, so no single target is over-piled.
 *   2. Overflow — any RAM left after every target hits budget is spread across
 *      targets round-robin (it's genuine surplus, so just distribute it evenly).
 */
function allocate(
  ns: NS,
  hosts: string[],
  targets: string[],
  workerRam: number,
  homeReserve: number,
  homeMaxPct: number,
  hackFraction: number,
  oversample: number,
  log: ILogger,
): Map<string, Map<string, number>> {
  const plan = new Map<string, Map<string, number>>();
  if (targets.length === 0) return plan;

  const give = (host: string, target: string, threads: number): void => {
    if (threads < 1) return;
    let m = plan.get(host);
    if (!m) {
      m = new Map();
      plan.set(host, m);
    }
    m.set(target, (m.get(target) ?? 0) + threads);
  };

  // Deployable RAM per host, largest first.
  const pool = hosts
    .map((h) => ({ host: h, freeRam: deployableRam(ns, h, workerRam, homeReserve, homeMaxPct) }))
    .filter((h) => h.freeRam >= workerRam)
    .sort((a, b) => b.freeRam - a.freeRam);

  // Phase 1: fill each target to its budget.
  for (const target of targets) {
    let needRam = targetCapacityRam(ns, target, workerRam, hackFraction, oversample);
    log.log(`target ${target}: budget ${(needRam / 1e3).toFixed(1)} TB.`, LogLevel.DEBUG);
    for (const h of pool) {
      if (needRam < workerRam) break;
      if (h.freeRam < workerRam) continue;
      const threads = Math.floor(Math.min(needRam, h.freeRam) / workerRam);
      if (threads < 1) continue;
      give(h.host, target, threads);
      const consumed = threads * workerRam;
      h.freeRam -= consumed;
      needRam -= consumed;
    }
  }

  // Phase 2: distribute leftover RAM (surplus beyond all budgets) round-robin.
  let ti = 0;
  for (const h of pool) {
    if (h.freeRam < workerRam) continue;
    const threads = Math.floor(h.freeRam / workerRam);
    give(h.host, targets[ti % targets.length], threads);
    h.freeRam -= threads * workerRam;
    ti++;
  }

  return plan;
}

/**
 * Reconcile the workers running on `host` to match `hostPlan` (target -> threads),
 * possibly several workers for several targets. Returns total threads (re)launched.
 *
 * To avoid thrashing every pass, if the SET of targets already running matches the
 * plan (and we're not force-redeploying), the host is left alone. When it differs
 * (or on the first pass), all workers are killed and the planned set is relaunched.
 */
function deployHost(
  ns: NS,
  host: string,
  hostPlan: Map<string, number>,
  force: boolean,
  log: ILogger,
): number {
  const running = ns.ps(host).filter((p) => p.filename === WORKER);
  const runningTargets = new Set(running.map((p) => String(p.args[0])));
  const plannedTargets = [...hostPlan.keys()];

  const sameSet =
    runningTargets.size === plannedTargets.length && plannedTargets.every((t) => runningTargets.has(t));
  if (!force && sameSet && plannedTargets.length > 0) {
    log.log(`${host}: workers already match (${plannedTargets.join(", ")}).`, LogLevel.DEBUG);
    return 0;
  }

  // Clear existing workers, then (re)launch the planned set. The script-sync step
  // earlier this pass already pushed the worker AND its shared libraries here; if
  // that failed (worker missing), skip rather than exec a script whose imports
  // won't resolve.
  for (const p of running) ns.kill(p.pid);

  if (host !== "home" && hostPlan.size > 0 && !ns.fileExists(WORKER, host)) {
    log.log(`${host}: ${WORKER} missing (script sync failed?) — skipping deploy.`, LogLevel.WARNING);
    return 0;
  }

  let launched = 0;
  for (const [target, threads] of hostPlan) {
    if (threads < 1) continue;
    const pid = ns.exec(WORKER, host, threads, target);
    if (pid === 0) {
      log.log(`${host}: EXEC FAILED -> ${target} (${threads} threads).`, LogLevel.WARNING);
      continue;
    }
    launched += threads;
    log.log(`${host}: launched ${threads} threads -> ${target} (pid ${pid}).`, LogLevel.VERBOSE);
  }
  return launched;
}
