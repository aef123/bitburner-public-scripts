import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";
import { findPath } from "shared/serverWalker";

/**
 * Grind every megacorp faction, one company at a time:
 *
 *   run company-factions.js
 *
 * For each company (Bachman & Associates FIRST, Fulcrum Technologies LAST —
 * the middle order is arbitrary): apply for a job, work it, re-apply every
 * pass so promotions are taken as soon as they're earned, and when the
 * faction invitation arrives (400k company rep while still employed —
 * CONSTANTS.CorpFactionRepRequirement in the game source), join it and move
 * to the next company. Companies whose faction you already belong to are
 * skipped, so re-running after a restart resumes where it left off.
 *
 * Fulcrum's faction additionally requires a backdoor on the fulcrumassets
 * server — while grinding Fulcrum this script installs it automatically once
 * the server is rooted and your hacking level is high enough (batch-manager
 * handles the rooting).
 *
 * THIS SCRIPT OWNS THE ACTION SLOT: it re-asserts company work every pass,
 * so anything else you start gets overridden on the next pass. Kill it to
 * take the slot back. Requires Singularity (SF-4).
 *
 * Flags:
 *   --interval 10000   ms between passes
 *   --field software   job track to apply for (software/business/security/…)
 *   --focus false      focus on work (true blocks the rest of the UI)
 *   --logLevel 2       0=ERROR 1=WARNING 2=INFO 3=VERBOSE 4=DEBUG
 */

/** CONSTANTS.CorpFactionRepRequirement (verified in game source). */
const REP_REQUIRED = 400_000;
/** Passes between progress log lines (at 10s interval → every 5 min). */
const PROGRESS_EVERY = 30;

type CompanyParam = Parameters<NS["singularity"]["applyToCompany"]>[0];
type FactionParam = Parameters<NS["singularity"]["joinFaction"]>[0];
type FieldParam = Parameters<NS["singularity"]["applyToCompany"]>[1];

interface Target {
  company: CompanyParam;
  faction: FactionParam;
}

// Bachman first and Fulcrum last per spec; the rest is an arbitrary fixed order.
const TARGETS: Target[] = [
  { company: "Bachman & Associates", faction: "Bachman & Associates" },
  { company: "Clarke Incorporated", faction: "Clarke Incorporated" },
  { company: "OmniTek Incorporated", faction: "OmniTek Incorporated" },
  { company: "Blade Industries", faction: "Blade Industries" },
  { company: "NWO", faction: "NWO" },
  { company: "Four Sigma", faction: "Four Sigma" },
  { company: "KuaiGong International", faction: "KuaiGong International" },
  { company: "MegaCorp", faction: "MegaCorp" },
  { company: "ECorp", faction: "ECorp" },
  { company: "Fulcrum Technologies", faction: "Fulcrum Secret Technologies" },
];

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["interval", 10000],
    ["field", "software"],
    ["focus", false],
    ["logLevel", LogLevel.INFO],
  ]);
  const interval = flags.interval as number;
  const focus = flags.focus as boolean;
  const log: ILogger = new OtlpLogger(ns, { level: flags.logLevel as number });

  // applyToCompany demands a JobField ENUM VALUE ("Software"), not the enum
  // key ("software") — resolve the flag through ns.enums so both spellings
  // work and typos fail fast with the valid options listed.
  const jobFields = ns.enums.JobField as Record<string, FieldParam>;
  const want = String(flags.field).toLowerCase();
  const field =
    jobFields[String(flags.field)] ??
    Object.values(jobFields).find((v) => String(v).toLowerCase() === want);
  if (!field) {
    log.log(
      `Unknown --field "${String(flags.field)}". Valid: ${Object.values(jobFields).join(", ")}`,
      LogLevel.ERROR,
    );
    return;
  }

  try {
    ns.singularity.getCurrentWork();
  } catch {
    log.log("Singularity (Source-File 4) unavailable — company-factions needs it. Aborting.", LogLevel.ERROR);
    return;
  }

  for (const target of TARGETS) {
    if (ns.getPlayer().factions.includes(target.faction)) {
      log.log(`${target.faction} already joined — skipping ${target.company}.`, LogLevel.INFO);
      continue;
    }
    log.log(`▶ grinding ${target.company} toward ${target.faction} (${ns.format.number(REP_REQUIRED)} rep).`, LogLevel.INFO);
    await grindCompany(ns, target, field, focus, interval, log);
  }

  log.log("All company factions joined — done. (Company work left running; switch tasks freely now.)", LogLevel.INFO);
}

/** Work `target.company` (taking promotions) until its faction is joined. */
async function grindCompany(
  ns: NS,
  target: Target,
  field: FieldParam,
  focus: boolean,
  interval: number,
  log: ILogger,
): Promise<void> {
  let pass = 0;

  while (true) {
    const player = ns.getPlayer();
    if (player.factions.includes(target.faction)) return;

    // Join the moment the invitation exists.
    if (ns.singularity.checkFactionInvitations().includes(target.faction)) {
      if (ns.singularity.joinFaction(target.faction)) {
        log.log(`Joined ${target.faction}.`, LogLevel.INFO);
        return;
      }
      log.log(`joinFaction(${target.faction}) failed — retrying next pass.`, LogLevel.WARNING);
    }

    // Apply every pass: hires us the first time, then takes any promotion
    // we've qualified for since. Only log when the position changed.
    const before = player.jobs[target.company as keyof typeof player.jobs];
    ns.singularity.applyToCompany(target.company, field);
    const after = ns.getPlayer().jobs[target.company as keyof typeof player.jobs];
    if (after && after !== before) {
      log.log(`${target.company}: ${before ? `promoted to ${after}` : `hired as ${after}`}.`, LogLevel.INFO);
    }
    if (!after) {
      log.log(
        `${target.company}: not hireable yet for the ${String(field)} track (stats too low?) — waiting.`,
        LogLevel.WARNING,
      );
      await ns.sleep(interval);
      continue;
    }

    // Re-assert the work slot: this script's whole job is grinding this rep.
    const work = ns.singularity.getCurrentWork() as { type?: string; companyName?: string } | null;
    if (!(work?.type === "COMPANY" && work.companyName === target.company)) {
      if (ns.singularity.workForCompany(target.company, focus)) {
        log.log(`Working ${String(after)} @ ${target.company}.`, LogLevel.INFO);
      } else {
        log.log(`workForCompany(${target.company}) failed — retrying next pass.`, LogLevel.WARNING);
      }
    }

    // Fulcrum's faction also needs the fulcrumassets backdoor.
    if (target.faction === "Fulcrum Secret Technologies") {
      await ensureBackdoor(ns, "fulcrumassets", log);
    }

    const rep = ns.singularity.getCompanyRep(target.company);
    pass++;
    log.log(
      `${target.company}: ${ns.format.number(rep)}/${ns.format.number(REP_REQUIRED)} rep (${ns.format.percent(rep / REP_REQUIRED)}).`,
      pass % PROGRESS_EVERY === 1 ? LogLevel.INFO : LogLevel.VERBOSE,
    );

    await ns.sleep(interval);
  }
}

/**
 * Install a backdoor on `host` if possible (rooted, level met, not already
 * done). Navigates hop-by-hop from home, installs (blocks ~hack time), and
 * returns the terminal connection to home. Company work continues meanwhile.
 */
async function ensureBackdoor(ns: NS, host: string, log: ILogger): Promise<void> {
  let server;
  try {
    server = ns.getServer(host);
  } catch {
    return; // not discovered yet
  }
  if (server.backdoorInstalled) return;
  if (!server.hasAdminRights || ns.getHackingLevel() < (server.requiredHackingSkill ?? 0)) {
    log.log(
      `${host}: backdoor needed for Fulcrum's faction, but ${server.hasAdminRights ? "hacking level too low" : "no root yet"} — will retry.`,
      LogLevel.VERBOSE,
    );
    return;
  }

  const path = findPath(ns, host);
  if (!path) return;
  try {
    ns.singularity.connect("home");
    for (let i = 1; i < path.length; i++) {
      if (!ns.singularity.connect(path[i])) return;
    }
    log.log(`Backdooring ${host} (ETA ${ns.format.time(ns.getHackTime(host))})...`, LogLevel.INFO);
    await ns.singularity.installBackdoor();
    log.log(`Backdoor installed on ${host}.`, LogLevel.INFO);
  } catch (err) {
    log.log(`backdoor on ${host} failed: ${String(err)}`, LogLevel.WARNING);
  } finally {
    try {
      ns.singularity.connect("home");
    } catch {
      /* nothing else to do */
    }
  }
}
