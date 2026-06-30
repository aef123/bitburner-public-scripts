import { NS } from "../NetScriptDefinitions";
import { walkServers } from "shared/serverWalker";
import { ILogger, Logger, LogLevel } from "shared/logger";

/**
 * Spreads ns.share() across the fleet's spare RAM to speed up faction reputation
 * gain while you work for a faction. No Singularity / Source-File 4 needed.
 *
 * Each pass it walks the whole network (+ purchased cloud servers) and, on every
 * rooted server that isn't already sharing, fills its FREE RAM with share workers.
 * It uses whatever RAM is free, so it competes with auto-hack for spare RAM — run
 * it when you want to trade some hacking throughput for faction rep. `--fraction`
 * limits how much of each server's free RAM it claims (so you can split the fleet
 * between hacking and sharing).
 *
 * IMPORTANT: ns.share() only boosts reputation while you are ACTIVELY working for
 * a faction (start that manually in the UI). Watch the logged "share power" — it's
 * the reputation-gain multiplier; 1.00x means no boost (more threads → higher).
 *
 * Usage:
 *   run share.js                  use all spare RAM for sharing
 *   run share.js --fraction 0.5   claim only half of each server's free RAM
 *   run share.js --homeReserve 32 keep 32 GB of home free
 *   run share.js --logLevel 3     show per-host launches
 */

const WORKER = "share-worker.js";

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["interval", 10000], // ms between passes
    ["fraction", 1.0], // fraction of each server's free RAM to claim for sharing
    ["homeReserve", 16], // GB of home RAM to leave free
    ["logLevel", LogLevel.INFO], // 0=ERROR 1=WARNING 2=INFO 3=VERBOSE 4=DEBUG
  ]);
  const interval = flags.interval as number;
  const fraction = flags.fraction as number;
  const homeReserve = flags.homeReserve as number;
  const log: ILogger = new Logger(ns, flags.logLevel as number, false);

  const workerRam = ns.getScriptRam(WORKER);
  if (workerRam === 0) {
    log.log(`${WORKER} not found in-game. Make sure it compiled and synced.`, LogLevel.ERROR);
    return;
  }
  log.log(`share started — worker ${workerRam.toFixed(2)} GB/thread.`, LogLevel.INFO);

  while (true) {
    const servers: string[] = [];
    walkServers(ns, (node) => void servers.push(node.hostname));
    try {
      for (const host of ns.cloud.getServerNames()) if (!servers.includes(host)) servers.push(host);
    } catch (err) {
      log.log(`cloud.getServerNames unavailable: ${String(err)}`, LogLevel.DEBUG);
    }

    let launched = 0;
    let hosts = 0;
    for (const host of servers) {
      if (!ns.hasRootAccess(host)) continue;
      const maxRam = ns.getServerMaxRam(host);
      if (maxRam === 0) continue;

      // Already sharing here? Hold it (don't thrash).
      if (ns.ps(host).some((p) => p.filename === WORKER)) continue;

      try {
        let free = maxRam - ns.getServerUsedRam(host);
        if (host === "home") free -= homeReserve;
        const threads = Math.floor((free * fraction) / workerRam);
        if (threads < 1) continue;

        if (host !== "home") {
          const copied = ns.scp(WORKER, host, "home");
          if (!copied) {
            log.log(`${host}: scp FAILED.`, LogLevel.WARNING);
            continue;
          }
        }

        const pid = ns.exec(WORKER, host, threads);
        if (pid === 0) {
          log.log(`${host}: exec FAILED (${threads} threads, free ${free.toFixed(1)} GB).`, LogLevel.WARNING);
          continue;
        }
        launched += threads;
        hosts++;
        log.log(`${host}: +${threads} share threads (pid ${pid}).`, LogLevel.VERBOSE);
      } catch (err) {
        log.log(`${host}: ${String(err)}`, LogLevel.ERROR);
      }
    }

    log.log(
      `+${launched} share threads on ${hosts} hosts this pass | share power ${ns.getSharePower().toFixed(3)}x.`,
      LogLevel.INFO,
    );
    await ns.sleep(interval);
  }
}
