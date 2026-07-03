import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";

/**
 * Buys ALL gang equipment — weapons, armor, vehicles, rootkits and augmentations —
 * for every gang member, as money allows.
 *
 * Purchases go cheapest-item-first, and each item is bought for every member before
 * moving to the next pricier one, so a tight budget spreads evenly across the gang
 * instead of fully kitting one member while the rest go naked.
 *
 * Augmentations survive ascension; regular equipment does not — so after ascending,
 * run this again (or leave it running with --loop and it re-buys automatically as
 * members ascend and new members are recruited).
 *
 *   run gang-equip.js                     one pass: buy everything affordable, exit
 *   run gang-equip.js --loop              keep running, re-buying every 10s
 *   run gang-equip.js --loop --interval 30000
 *   run gang-equip.js --reserve 1e9       always keep at least $1b unspent
 *   run gang-equip.js --dry               show what it WOULD buy, buy nothing
 */

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["loop", false], // keep running and re-buy (post-ascension, new recruits)
    ["interval", 10000], // ms between passes in --loop mode
    ["reserve", 0], // never spend below this much money
    ["dry", false], // report what would be bought without buying
    ["logLevel", LogLevel.INFO],
  ]);
  const loop = flags.loop as boolean;
  const interval = flags.interval as number;
  const reserve = flags.reserve as number;
  const dry = flags.dry as boolean;

  const log: ILogger = new OtlpLogger(ns, { level: flags.logLevel as number });

  // Gang API needs SF-2 / being in a gang; feature-detect instead of crashing.
  let inGang = false;
  try {
    inGang = ns.gang.inGang();
  } catch {
    /* gang API unavailable in this node/save */
  }
  if (!inGang) {
    log.log("You're not in a gang (or the gang API is unavailable) — nothing to equip.", LogLevel.ERROR);
    return;
  }

  // Full catalog, cheapest first. Costs are static per item, so compute once.
  const catalog = ns.gang
    .getEquipmentNames()
    .map((name) => ({ name, cost: ns.gang.getEquipmentCost(name), type: ns.gang.getEquipmentType(name) }))
    .sort((a, b) => a.cost - b.cost);
  log.log(`Catalog: ${catalog.length} items across ${new Set(catalog.map((c) => c.type)).size} types.`, LogLevel.VERBOSE);

  do {
    const { bought, spent, missing } = buyPass(ns, catalog, reserve, dry, log);
    if (bought > 0 || !loop) {
      log.log(
        `${dry ? "[dry] would buy" : "Bought"} ${bought} item(s) for ${ns.format.money(spent)}; ` +
          `${missing} still unowned (unaffordable) across the gang.`,
        LogLevel.INFO,
      );
    }
    if (loop) await ns.sleep(interval);
  } while (loop);
}

/**
 * One purchasing pass: for each catalog item (cheapest first), buy it for every
 * member missing it, while money stays above `reserve`. Returns what was bought,
 * what it cost, and how many (member, item) pairs remain unowned.
 */
function buyPass(
  ns: NS,
  catalog: { name: string; cost: number; type: string }[],
  reserve: number,
  dry: boolean,
  log: ILogger,
): { bought: number; spent: number; missing: number } {
  let bought = 0;
  let spent = 0;
  let missing = 0;

  const members = ns.gang.getMemberNames();
  // Ownership per member, computed once per pass (upgrades = gear, augmentations = augs).
  const owned = new Map<string, Set<string>>();
  for (const m of members) {
    const info = ns.gang.getMemberInformation(m);
    owned.set(m, new Set([...info.upgrades, ...info.augmentations]));
  }

  for (const item of catalog) {
    for (const member of members) {
      if (owned.get(member)?.has(item.name)) continue;

      if (ns.getPlayer().money - item.cost < reserve) {
        missing++;
        log.log(`skip ${item.name} for ${member}: ${ns.format.money(item.cost)} would dip below reserve.`, LogLevel.DEBUG);
        continue;
      }

      if (dry) {
        bought++;
        spent += item.cost;
        log.log(`[dry] ${member} <- ${item.name} (${item.type}, ${ns.format.money(item.cost)})`, LogLevel.INFO);
        continue;
      }

      if (ns.gang.purchaseEquipment(member, item.name)) {
        bought++;
        spent += item.cost;
        owned.get(member)?.add(item.name);
        log.log(`${member} <- ${item.name} (${item.type}, ${ns.format.money(item.cost)})`, LogLevel.INFO);
      } else {
        missing++;
        log.log(`purchaseEquipment(${member}, ${item.name}) failed.`, LogLevel.WARNING);
      }
    }
  }

  return { bought, spent, missing };
}
