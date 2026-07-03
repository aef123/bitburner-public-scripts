import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";

/**
 * Minimal HGW worker — keeps ONE target server prepped and skims its money,
 * logging every action so you can watch it work:
 *
 *   tail hgw-worker.js n00dles
 *
 * Each pass it does exactly one of:
 *   - security too high?  weaken  (lowers security toward the minimum)
 *   - money too low?      grow    (refills money toward the maximum)
 *   - otherwise           hack    (steals a slice of the money)
 *
 * For every action it logs the verb, the ETA (how long the call will take),
 * and the server's progress (money vs max, security vs min), then logs the
 * result once the action finishes. NOTE: hack/grow/weaken block until they
 * complete, so there is no live mid-action progress bar — the running stream
 * of before/after lines IS the progress.
 *
 * This is the simple, robust "loop-per-target" pattern from
 * docs/game-architecture/hacking.md, kept tiny (~2.7 GB) so it can run with
 * many threads on small early-game servers.
 *
 * Usage (normally launched for you by auto-hack.js):
 *   run hgw-worker.js n00dles
 *   run hgw-worker.js n00dles --moneyThresh 0.9 --secOffset 3
 *
 * Flags:
 *   --moneyThresh 0.75  grow until money is at least this fraction of max
 *   --secOffset   5     weaken until security is within this much of the minimum
 */
export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL"); // silence the built-in action logs; we print our own

  const flags = ns.flags([
    ["moneyThresh", 0.75],
    ["secOffset", 5],
  ]);
  const moneyThresh = flags.moneyThresh as number;
  const secOffset = flags.secOffset as number;
  const target = (flags._ as string[])[0];
  const log: ILogger = new OtlpLogger(ns);

  if (!target) {
    //ns.tprint("ERROR: hgw-worker.js needs a target, e.g. `run hgw-worker.js n00dles`");
    log.log("ERROR: hgw-worker.js needs a target, e.g. `run hgw-worker.js n00dles`", LogLevel.ERROR);
    return;
  }
  if (!ns.hasRootAccess(target)) {
    //ns.tprint(`ERROR: no root access on ${target} — root it first (auto-hack.js does this).`);
    log.log(`ERROR: no root access on ${target} — root it first (auto-hack.js does this).`, LogLevel.ERROR);
    return;
  }

  const moneyMax = ns.getServerMaxMoney(target);
  const minSec = ns.getServerMinSecurityLevel(target);

  // Game-consistent formatters (all 0 GB RAM).
  const money = (n: number): string => ns.format.money(n);
  const pct = (n: number): string => ns.format.percent(n);
  const time = (ms: number): string => ns.format.time(ms);

  //ns.print(`▶ hgw-worker → ${target}  (cap ${money(moneyMax)}, min sec ${minSec.toFixed(2)})`);
  log.log(`▶ hgw-worker → ${target}  (cap ${money(moneyMax)}, min sec ${minSec.toFixed(2)})`, LogLevel.INFO);

  let hacks = 0;
  let stolenTotal = 0;

  // Awaiting hack/grow/weaken each pass yields control, so this loop is safe.
  while (true) {
    const sec = ns.getServerSecurityLevel(target);
    const cash = ns.getServerMoneyAvailable(target);
    const cashFrac = moneyMax > 0 ? cash / moneyMax : 0;
    const state = `$ ${money(cash)}/${money(moneyMax)} (${pct(cashFrac)}) · sec ${sec.toFixed(2)}/${minSec.toFixed(2)}`;

    if (sec > minSec + secOffset) {
      //ns.print(`WEAKEN ${target} · ETA ${time(ns.getWeakenTime(target))} · ${state}`);
      log.log(`WEAKEN ${target} · ETA ${time(ns.getWeakenTime(target))} · ${state}`, LogLevel.INFO);
      const dropped = await ns.weaken(target);
      //ns.print(`   ↳ -${dropped.toFixed(2)} sec → now ${ns.getServerSecurityLevel(target).toFixed(2)}`);
      log.log(`   ↳ -${dropped.toFixed(2)} sec → now ${ns.getServerSecurityLevel(target).toFixed(2)}`, LogLevel.INFO);
    } else if (cash < moneyMax * moneyThresh) {
      //ns.print(`GROW   ${target} · ETA ${time(ns.getGrowTime(target))} · ${state}`);
      log.log(`GROW   ${target} · ETA ${time(ns.getGrowTime(target))} · ${state}`, LogLevel.INFO);
      const mult = await ns.grow(target);
      const after = ns.getServerMoneyAvailable(target);
      //ns.print(`   ↳ x${mult.toFixed(3)} → ${money(after)} (${pct(moneyMax > 0 ? after / moneyMax : 0)})`);
      log.log(`   ↳ x${mult.toFixed(3)} → ${money(after)} (${pct(moneyMax > 0 ? after / moneyMax : 0)})`, LogLevel.INFO);
    } else {
      //ns.print(`HACK   ${target} · ETA ${time(ns.getHackTime(target))} · ${state}`);
      log.log(`HACK   ${target} · ETA ${time(ns.getHackTime(target))} · ${state}`, LogLevel.INFO);
      const stolen = await ns.hack(target);
      hacks++;
      stolenTotal += stolen;
      //ns.print(`   ↳ ${stolen > 0 ? "+" + money(stolen) : "MISS"} · ${hacks} hacks, ${money(stolenTotal)} total`);
      log.log(`   ↳ ${stolen > 0 ? "+" + money(stolen) : "MISS"} · ${hacks} hacks, ${money(stolenTotal)} total`, LogLevel.INFO);
    }
  }
}
