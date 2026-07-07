import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";

/**
 * Post-augmentation bootstrap. Run this on `home` right after installing
 * augmentations (which wipe your levels but keep your city, money and
 * Source-Files). It gets your income going, then trains you back up and buys
 * the port-cracking programs as money allows. 
 *
 * What it does:
 *   1. Launches solve-contracts.js (contract income) — if not already running.
 *   2. Launches batch-manager.js (HWGW batch hacking + rooting) — if not already running.
 *   3. Launches metric-scraper.js (user-space OTLP metrics) — if not already running.
 *      Also ui/palette.js (Ctrl+K page-jump palette) — if not already running.
 *   4. Loops on two independent jobs until both are complete, then exits:
 *        - TRAINING, in strict priority order, each to `--target` (default 50):
 *            a. Hacking  @ Rothman University, Sector-12
 *            b. Str/Def/Dex/Agi @ Powerhouse Gym, Sector-12
 *            c. Charisma @ ZB Institute of Technology, Volhaven
 *          Once every stat hits the target, it commits the crime with the
 *          highest expected $/s (money × success chance / time) — ONCE.
 *          Committed crimes repeat on their own, and bootstrap never touches
 *          the action slot again, so anything you switch to afterwards is
 *          respected.
 *        - PURCHASING, in parallel with training: the Tor router, then the
 *          darkweb programs. BruteSSH.exe and FTPCrack.exe are always bought
 *          first (in that order); the rest — including Formulas.exe, which
 *          makes batch-manager's planning exact — are bought in any order as
 *          money allows.
 *
 * You won't have money for all of this up front — that's expected. Travel costs
 * $200k and the darkweb programs cost more, so each action is gated on being
 * affordable and the loop just spins and waits when you're broke. Income from
 * solve-contracts and batch-manager fills the gap soon enough.
 *
 * Requires Singularity (Source-File 4) — it drives travel, studying, gym,
 * crime and darkweb purchases through ns.singularity.
 *
 * Note on the action slot: you can only perform ONE player action at a time.
 * Training holds it until every stat reaches the target; then the one-time
 * crime commit takes it. After that it's yours — start any other work and
 * bootstrap won't steal it back.
 *
 * Usage:
 *   run bootstrap.js                 train everything to 50, buy programs
 *   run bootstrap.js --target 100    train each stat to 100 instead
 *   run bootstrap.js --interval 3000 poll every 3s instead of 5s
 */

// Singularity param types, pulled straight off the ns signatures so we don't
// have to import the ambient enum type names.
type City = Parameters<NS["singularity"]["travelToCity"]>[0];
type Uni = Parameters<NS["singularity"]["universityCourse"]>[0];
type Course = Parameters<NS["singularity"]["universityCourse"]>[1];
type Gym = Parameters<NS["singularity"]["gymWorkout"]>[0];
type Stat = Parameters<NS["singularity"]["gymWorkout"]>[1];
type ProgName = Parameters<NS["singularity"]["purchaseProgram"]>[0];
type CrimeName = Parameters<NS["singularity"]["commitCrime"]>[0];

const SECTOR12: City = "Sector-12";
const VOLHAVEN: City = "Volhaven";
const ROTHMAN: Uni = "Rothman University";
const ZB_INSTITUTE: Uni = "ZB Institute of Technology";
const POWERHOUSE: Gym = "Powerhouse Gym";

// Study Computer Science is the FREE hacking course — no money risk during the
// broke early game, and auto-hack raises your hacking level alongside it.
const HACK_COURSE: Course = "Algorithms";
// Leadership is the best charisma course; by the time we reach it (phase 3)
// money is flowing, so paying for it is fine.
const CHARISMA_COURSE: Course = "Leadership";

const TRAVEL_COST = 200_000; // ns.singularity.travelToCity
const TOR_COST = 200_000; // ns.singularity.purchaseTor

// Combat stats, trained one at a time at the gym, in priority order.
const COMBAT = [
  { prop: "strength", stat: "str" },
  { prop: "defense", stat: "def" },
  { prop: "dexterity", stat: "dex" },
  { prop: "agility", stat: "agi" },
] as const;

// Programs, in purchase priority. BruteSSH + FTPCrack are forced first; REST is
// bought in any order as money allows.
const FORCED_FIRST: ProgName[] = ["BruteSSH.exe", "FTPCrack.exe"];
const REST: ProgName[] = [
  "relaySMTP.exe",
  "HTTPWorm.exe",
  "SQLInject.exe",
  "ServerProfiler.exe",
  "DeepscanV1.exe",
  "DeepscanV2.exe",
  "AutoLink.exe",
  // Expensive ($5b), but batch-manager's target pricing and sizing get exact
  // once it's owned — buy it whenever the money is there.
  "Formulas.exe",
];

interface State {
  lastAction: string; // key of the training action we last issued (avoids re-issuing every pass)
}

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["target", 50], // stat level to train each skill to
    ["interval", 5000], // ms between passes
  ]);
  const target = flags.target as number;
  const interval = flags.interval as number;

  const log: ILogger = new OtlpLogger(ns);

  // Feature-detect Singularity (SF-4) — every action here needs it.
  try {
    ns.singularity.getCurrentServer();
  } catch {
    log.log("Singularity (Source-File 4) unavailable — bootstrap needs it to travel/train/buy. Aborting.", LogLevel.ERROR);
    return;
  }

  // 1)–3) Kick off income + telemetry + the Ctrl+K palette. All idempotent —
  // skipped if already running.
  launch(ns, "solve-contracts.js", log);
  launch(ns, "batch-manager.js", log);
  launch(ns, "metric-scraper.js", log);
  launch(ns, "ui/palette.js", log);

  log.log(`bootstrap started — training every stat to ${target}, buying programs as money allows.`, LogLevel.INFO);

  const state: State = { lastAction: "" };
  let trainingDone = false;

  // 4) Loop on training + buying until both are finished, then exit so bootstrap
  //    stops holding RAM (solve-contracts, batch-manager and metric-scraper keep
  //    running, and the committed crime repeats on its own).
  while (true) {
    // Purchasing runs every pass, in parallel with training.
    doPurchases(ns, log);

    if (!trainingDone) {
      trainingDone = trainingStep(ns, log, target, state);
      if (trainingDone) {
        log.log(`All training complete — hacking, combat and charisma are all >= ${target}.`, LogLevel.INFO);
        startBestCrime(ns, log);
      }
    }

    if (trainingDone && purchasesComplete(ns)) {
      log.log("Bootstrap complete — training done, crime started and all programs owned. Exiting.", LogLevel.INFO);
      return;
    }

    await ns.sleep(interval);
  }
}

/**
 * One-time switch to the crime with the highest expected $/s
 * (money × success chance / time). Committed crimes repeat on their own and
 * this is never called again, so any action the player starts afterwards is
 * respected.
 */
function startBestCrime(ns: NS, log: ILogger): void {
  let best: CrimeName | null = null;
  let bestEv = 0;
  for (const crime of Object.values(ns.enums.CrimeType)) {
    const stats = ns.singularity.getCrimeStats(crime);
    const ev = (stats.money * ns.singularity.getCrimeChance(crime)) / (stats.time / 1000);
    if (ev > bestEv) {
      bestEv = ev;
      best = crime;
    }
  }
  if (!best) return;

  ns.singularity.commitCrime(best, false);
  log.log(`Crime: ${best} (~$${ns.format.number(bestEv)}/s expected).`, LogLevel.INFO);
}

/** Launch a script on home once — no-op (with a note) if it's already running. */
function launch(ns: NS, script: string, log: ILogger): void {
  if (!ns.fileExists(script, "home")) {
    log.log(`${script} not found on home — did it compile/sync? Skipping.`, LogLevel.WARNING);
    return;
  }
  if (ns.ps("home").some((p) => p.filename === script)) {
    log.log(`${script} already running — not relaunching.`, LogLevel.VERBOSE);
    return;
  }
  const pid = ns.exec(script, "home");
  if (pid === 0) log.log(`Failed to launch ${script} (not enough home RAM?).`, LogLevel.WARNING);
  else log.log(`Launched ${script} (pid ${pid}).`, LogLevel.INFO);
}

/**
 * Advance training by one pass. Trains the first skill (in priority order) that
 * is still below `target`, travelling to the right city first when needed.
 * Returns true only when every trained stat has reached the target.
 */
function trainingStep(ns: NS, log: ILogger, target: number, state: State): boolean {
  const skills = ns.getPlayer().skills;

  // Phase 1: Hacking @ Rothman University, Sector-12.
  if (skills.hacking < target) {
    if (ensureCity(ns, SECTOR12, log)) {
      ensureAction(ns, state, `study ${HACK_COURSE} @ Rothman`, () => ns.singularity.universityCourse(ROTHMAN, HACK_COURSE, false), log);
    }
    return false;
  }

  // Phase 2: Str/Def/Dex/Agi @ Powerhouse Gym, Sector-12 (one stat at a time).
  for (const c of COMBAT) {
    if (skills[c.prop] < target) {
      if (ensureCity(ns, SECTOR12, log)) {
        ensureAction(ns, state, `gym ${c.stat} @ Powerhouse`, () => ns.singularity.gymWorkout(POWERHOUSE, c.stat, false), log);
      }
      return false;
    }
  }

  // Phase 3: Charisma @ ZB Institute of Technology, Volhaven.
  if (skills.charisma < target) {
    if (ensureCity(ns, VOLHAVEN, log)) {
      ensureAction(ns, state, `study ${CHARISMA_COURSE} @ ZB`, () => ns.singularity.universityCourse(ZB_INSTITUTE, CHARISMA_COURSE, false), log);
    }
    return false;
  }

  return true;
}

/**
 * Make sure we're in `city`, travelling there if needed. Travel costs $200k, so
 * when we can't afford it we just log and wait (returning false) — the caller
 * skips training this pass and tries again next time.
 */
function ensureCity(ns: NS, city: City, log: ILogger): boolean {
  if (ns.getPlayer().city === city) return true;
  if (ns.getPlayer().money < TRAVEL_COST) {
    log.log(`Waiting on $${TRAVEL_COST.toLocaleString()} to travel to ${city}...`, LogLevel.INFO);
    return false;
  }
  if (ns.singularity.travelToCity(city)) {
    log.log(`Traveled to ${city}.`, LogLevel.INFO);
    return true;
  }
  log.log(`travelToCity(${city}) failed.`, LogLevel.WARNING);
  return false;
}

/**
 * Issue a training action, but only when it isn't already the one running.
 * We re-issue if either the desired action changed (moved to a new stat/phase)
 * or we're no longer performing a class at all (e.g. something interrupted us).
 * `issue` returns whether the ns.singularity call succeeded.
 */
function ensureAction(ns: NS, state: State, key: string, issue: () => boolean, log: ILogger): void {
  const work = ns.singularity.getCurrentWork();
  const classing = !!work && work.type === "CLASS";
  if (state.lastAction === key && classing) return; // already doing exactly this

  if (issue()) {
    state.lastAction = key;
    log.log(`Training: ${key}.`, LogLevel.INFO);
  } else {
    log.log(`Failed to start "${key}".`, LogLevel.WARNING);
  }
}

/**
 * One purchasing pass. Buys, in strict priority: the Tor router, then
 * BruteSSH.exe, then FTPCrack.exe, then any remaining program as money allows.
 * Each step only fires when the item is still needed AND affordable, so a broke
 * pass simply buys nothing and we try again next time.
 */
function doPurchases(ns: NS, log: ILogger): void {
  const money = () => ns.getPlayer().money;

  // Tor router is the gateway to the darkweb — nothing else can be bought first.
  if (!ns.hasTorRouter()) {
    if (money() >= TOR_COST && ns.singularity.purchaseTor()) {
      log.log("Bought the Tor router.", LogLevel.INFO);
    }
    return; // no darkweb access yet
  }

  // BruteSSH.exe then FTPCrack.exe, strictly before anything else. If one is
  // still missing we stop here — even if a later program is affordable — so
  // these two always come first.
  for (const p of FORCED_FIRST) {
    if (ns.fileExists(p, "home")) continue;
    buyProgram(ns, p, money(), log);
    return;
  }

  // The rest, bought in list order whenever each one is affordable.
  for (const p of REST) {
    if (ns.fileExists(p, "home")) continue;
    buyProgram(ns, p, money(), log);
  }
}

/** Buy a single darkweb program if it's available and affordable. */
function buyProgram(ns: NS, program: ProgName, money: number, log: ILogger): void {
  const cost = ns.singularity.getDarkwebProgramCost(program); // -1 if unavailable
  if (cost <= 0 || money < cost) return;
  if (ns.singularity.purchaseProgram(program)) {
    log.log(`Bought ${program} for $${cost.toLocaleString()}.`, LogLevel.INFO);
  } else {
    log.log(`purchaseProgram(${program}) failed.`, LogLevel.WARNING);
  }
}

/** True once the Tor router and every program in the list are owned. */
function purchasesComplete(ns: NS): boolean {
  if (!ns.hasTorRouter()) return false;
  for (const p of [...FORCED_FIRST, ...REST]) {
    if (!ns.fileExists(p, "home")) return false;
  }
  return true;
}
