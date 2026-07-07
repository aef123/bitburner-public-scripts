import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";

/**
 * One full augmentation run, end to end:
 *
 *   run aug-grind.js
 *
 *   1. Hacking work for Bachman & Associates until rep covers EVERY B&A
 *      augmentation (except NeuroFlux Governor), then buy them all
 *      (most expensive first — each purchase inflates later prices ×1.9,
 *      waiting for money as needed; the batcher keeps earning meanwhile).
 *   2. Same for Aevum (hacking work). If not a member yet: waits in Aevum
 *      with $40m+ until the invitation arrives and joins.
 *   3. Same for Tetrads (FIELD work). If not a member: trains combat to 75
 *      at Powerhouse Gym, commits Homicide until karma ≤ −18, then waits in
 *      Chongqing for the invitation.
 *   4. Buys NeuroFlux Governor levels from B&A until money or rep runs out.
 *   5. Upgrades home RAM until money runs out.
 *   6. Installs all augmentations with launcher.js as the post-reset script
 *      (which restarts bootstrap → waits → starts company-factions).
 *
 * OWNS THE ACTION SLOT while running — kill it to take the slot back.
 * Requires Singularity (SF-4). Assumes B&A faction is already joined (run
 * company-factions.js first if not — this script will wait and say so).
 *
 * Flags:
 *   --interval 10000   ms between passes
 *   --focus false      focus on work
 *   --logLevel 2       0=ERROR 1=WARNING 2=INFO 3=VERBOSE 4=DEBUG
 */

const NFG = "NeuroFlux Governor";
const BNA = "Bachman & Associates";
/** Passes between INFO progress lines (10s interval → every 5 min). */
const PROGRESS_EVERY = 30;

type FactionParam = Parameters<NS["singularity"]["joinFaction"]>[0];
type WorkParam = Parameters<NS["singularity"]["workForFaction"]>[1];
type City = Parameters<NS["singularity"]["travelToCity"]>[0];

interface Step {
  faction: FactionParam;
  work: WorkParam;
}

const PLAN: Step[] = [
  { faction: BNA, work: "hacking" },
  { faction: "Aevum", work: "hacking" },
  { faction: "Tetrads", work: "field" },
];

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["interval", 10000],
    ["focus", false],
    ["logLevel", LogLevel.INFO],
  ]);
  const interval = flags.interval as number;
  const focus = flags.focus as boolean;
  const log: ILogger = new OtlpLogger(ns, { level: flags.logLevel as number });

  try {
    ns.singularity.getCurrentWork();
  } catch {
    log.log("Singularity (Source-File 4) unavailable — aug-grind needs it. Aborting.", LogLevel.ERROR);
    return;
  }

  // 1–3) Rep-grind and buy out each faction in order.
  for (const step of PLAN) {
    await ensureJoined(ns, step.faction, interval, log);
    await grindRep(ns, step, focus, interval, log);
    await buyAllAugs(ns, step.faction, interval, log);
  }

  // 4) NeuroFlux levels from B&A until money or rep says no.
  let nfgLevels = 0;
  while (ns.singularity.purchaseAugmentation(BNA, NFG)) nfgLevels++;
  log.log(`Bought ${nfgLevels} NeuroFlux Governor level(s) from ${BNA}.`, LogLevel.INFO);

  // 5) Home RAM until unaffordable.
  let ramUpgrades = 0;
  while (ns.singularity.upgradeHomeRam()) {
    ramUpgrades++;
    log.log(`Home RAM upgraded to ${ns.format.ram(ns.getServerMaxRam("home"))}.`, LogLevel.INFO);
  }
  if (ramUpgrades === 0) log.log("No home RAM upgrade affordable.", LogLevel.INFO);

  // 6) Install everything; launcher.js runs after the reset.
  const queued = ns.singularity.getOwnedAugmentations(true).length - ns.singularity.getOwnedAugmentations(false).length;
  if (queued === 0) {
    log.log("Nothing queued to install — aborting the reset step.", LogLevel.ERROR);
    return;
  }
  log.log(`Installing ${queued} augmentation(s) — launcher.js takes over after the reset.`, LogLevel.INFO);
  await ns.sleep(2000); // let the log ship before the world ends
  ns.singularity.installAugmentations("launcher.js");
}

/** Unowned (and unqueued) augs from `faction`, NeuroFlux excluded. */
function missingAugs(ns: NS, faction: FactionParam): string[] {
  const owned = new Set(ns.singularity.getOwnedAugmentations(true));
  return ns.singularity.getAugmentationsFromFaction(faction).filter((a) => a !== NFG && !owned.has(a));
}

/** Travel to `city` if not there (waits for the $200k if broke). */
function ensureCity(ns: NS, city: City, log: ILogger): boolean {
  if (ns.getPlayer().city === city) return true;
  if (ns.getPlayer().money < 200_000) {
    log.log(`Waiting on $200k to travel to ${city}...`, LogLevel.VERBOSE);
    return false;
  }
  return ns.singularity.travelToCity(city);
}

/**
 * Make sure we're a member of `faction`, doing whatever its invitation needs:
 * Aevum wants you in-city with $40m; Tetrads wants combat 75+, karma ≤ −18,
 * and residence in Chongqing (this trains at Powerhouse and commits Homicide
 * to get there). B&A can't be self-served — company-factions.js earns that
 * invite — so membership is just waited on with a pointer.
 */
async function ensureJoined(ns: NS, faction: FactionParam, interval: number, log: ILogger): Promise<void> {
  let announced = false;

  while (!ns.getPlayer().factions.includes(faction)) {
    if (ns.singularity.checkFactionInvitations().includes(faction)) {
      if (ns.singularity.joinFaction(faction)) {
        log.log(`Joined ${faction}.`, LogLevel.INFO);
        return;
      }
    }
    if (!announced) {
      log.log(`Not in ${faction} yet — working on its invitation.`, LogLevel.INFO);
      announced = true;
    }

    const player = ns.getPlayer();
    if (faction === "Aevum") {
      if (player.money < 40_000_000) {
        log.log(`Aevum needs $40m (have $${ns.format.number(player.money)}) — waiting on the batcher.`, LogLevel.VERBOSE);
      }
      ensureCity(ns, "Aevum", log);
    } else if (faction === "Tetrads") {
      const s = player.skills;
      const combat: [string, number][] = [
        ["str", s.strength],
        ["def", s.defense],
        ["dex", s.dexterity],
        ["agi", s.agility],
      ];
      const weakest = combat.reduce((a, b) => (b[1] < a[1] ? b : a));
      if (weakest[1] < 75) {
        // Chongqing has no gym — train in Sector-12 first, then move.
        if (ensureCity(ns, "Sector-12", log)) {
          const work = ns.singularity.getCurrentWork() as { type?: string; classType?: string } | null;
          if (work?.type !== "CLASS") {
            ns.singularity.gymWorkout("Powerhouse Gym", weakest[0] as "str", false);
            log.log(`Tetrads prep: training ${weakest[0]} (${weakest[1]}/75) at Powerhouse Gym.`, LogLevel.INFO);
          }
        }
      } else if (player.karma > -18) {
        const work = ns.singularity.getCurrentWork() as { type?: string } | null;
        if (work?.type !== "CRIME") {
          ns.singularity.commitCrime("Homicide", false);
          log.log(`Tetrads prep: committing Homicide for karma (${player.karma.toFixed(1)}/-18).`, LogLevel.INFO);
        }
      } else {
        ensureCity(ns, "Chongqing", log);
      }
    } else {
      log.log(
        `${faction} membership can't be self-served here — company rep earns it (run company-factions.js). Waiting.`,
        LogLevel.WARNING,
      );
    }

    await ns.sleep(interval);
  }
}

/** Faction work until rep covers the priciest rep requirement we still need. */
async function grindRep(ns: NS, step: Step, focus: boolean, interval: number, log: ILogger): Promise<void> {
  let pass = 0;

  while (true) {
    const missing = missingAugs(ns, step.faction);
    if (missing.length === 0) return;
    const needRep = Math.max(...missing.map((a) => ns.singularity.getAugmentationRepReq(a)));
    const rep = ns.singularity.getFactionRep(step.faction);
    if (rep >= needRep) {
      log.log(`${step.faction}: rep goal reached (${ns.format.number(rep)} ≥ ${ns.format.number(needRep)}).`, LogLevel.INFO);
      return;
    }

    const work = ns.singularity.getCurrentWork() as { type?: string; factionName?: string } | null;
    if (!(work?.type === "FACTION" && work.factionName === step.faction)) {
      if (!ns.singularity.workForFaction(step.faction, step.work, focus)) {
        log.log(`workForFaction(${step.faction}, ${String(step.work)}) failed — retrying next pass.`, LogLevel.WARNING);
      } else {
        log.log(`Working ${String(step.work)} for ${step.faction}.`, LogLevel.INFO);
      }
    }

    pass++;
    log.log(
      `${step.faction}: ${ns.format.number(rep)}/${ns.format.number(needRep)} rep ` +
        `(${ns.format.percent(rep / needRep)}) — ${missing.length} aug(s) pending.`,
      pass % PROGRESS_EVERY === 1 ? LogLevel.INFO : LogLevel.VERBOSE,
    );
    await ns.sleep(interval);
  }
}

/**
 * Buy every missing aug from the faction, priciest first (each purchase
 * multiplies remaining prices ×1.9, so expensive-first minimizes total),
 * waiting for money between rounds. An aug that fails to purchase with rep
 * AND money in hand (prerequisite living in another faction) is skipped
 * after repeated failures rather than stalling the run.
 */
async function buyAllAugs(ns: NS, faction: FactionParam, interval: number, log: ILogger): Promise<void> {
  const failCounts = new Map<string, number>();
  const skipped = new Set<string>();

  while (true) {
    const missing = missingAugs(ns, faction).filter((a) => !skipped.has(a));
    if (missing.length === 0) {
      log.log(`${faction}: all augmentations purchased${skipped.size ? ` (${skipped.size} skipped)` : ""}.`, LogLevel.INFO);
      return;
    }
    missing.sort((a, b) => ns.singularity.getAugmentationPrice(b) - ns.singularity.getAugmentationPrice(a));

    let progress = false;
    for (const aug of missing) {
      const price = ns.singularity.getAugmentationPrice(aug);
      const repOk = ns.singularity.getFactionRep(faction) >= ns.singularity.getAugmentationRepReq(aug);
      if (!repOk || ns.getPlayer().money < price) continue;
      if (ns.singularity.purchaseAugmentation(faction, aug)) {
        progress = true;
        log.log(`Queued ${aug} from ${faction} ($${ns.format.number(price)}).`, LogLevel.INFO);
      } else {
        const fails = (failCounts.get(aug) ?? 0) + 1;
        failCounts.set(aug, fails);
        if (fails >= 3) {
          skipped.add(aug);
          log.log(`${aug}: purchase keeps failing with rep+money in hand (missing prerequisite?) — skipping.`, LogLevel.WARNING);
        }
      }
    }

    if (!progress) {
      const cheapest = missing.reduce((a, b) =>
        ns.singularity.getAugmentationPrice(b) < ns.singularity.getAugmentationPrice(a) ? b : a,
      );
      log.log(
        `${faction}: waiting on money — cheapest pending is ${cheapest} at ` +
          `$${ns.format.number(ns.singularity.getAugmentationPrice(cheapest))}.`,
        LogLevel.VERBOSE,
      );
      await ns.sleep(interval);
    }
  }
}
