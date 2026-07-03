import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";

/**
 * Assigns EVERY gang member to the same task in one shot. Built for the two bulk
 * moves you actually make — training and territory warfare — with short aliases,
 * but any valid task name passes through too.
 *
 *   run gang-task.js train combat        everyone -> "Train Combat"
 *   run gang-task.js train hacking       everyone -> "Train Hacking"
 *   run gang-task.js train charisma      everyone -> "Train Charisma"
 *   run gang-task.js war                 everyone -> "Territory Warfare"
 *   run gang-task.js Cyberterrorism      everyone -> any exact task name
 *   run gang-task.js "Money Laundering"  (quote names with spaces)
 *   run gang-task.js                     list valid tasks + current assignments
 *
 * Aliases: war | warfare | territory -> "Territory Warfare"
 *          train <combat|hacking|charisma> (also: train str -> Combat, cha -> Charisma,
 *          hack -> Hacking; bare `train` defaults to Combat)
 *
 * The requested task is validated against ns.gang.getTaskNames() before assigning,
 * so a typo lists your options instead of silently un-assigning the whole gang.
 */

/** Resolve the command-line args to a canonical task name (or null if unrecognized). */
function resolveTask(args: string[]): string | null {
  const joined = args.join(" ").trim();
  if (!joined) return null;
  const lower = joined.toLowerCase();

  if (["war", "warfare", "territory", "territory warfare"].includes(lower)) return "Territory Warfare";

  if (lower === "train" || lower.startsWith("train ")) {
    const skill = lower.replace(/^train\s*/, "");
    if (["", "combat", "str", "strength"].includes(skill)) return "Train Combat";
    if (["hacking", "hack"].includes(skill)) return "Train Hacking";
    if (["charisma", "cha"].includes(skill)) return "Train Charisma";
    return null; // "train foo" — unknown skill
  }

  return joined; // raw task name passthrough (validated against getTaskNames below)
}

export async function main(ns: NS): Promise<void> {
  const log: ILogger = new OtlpLogger(ns);

  // Gang API needs SF-2 / being in a gang; feature-detect instead of crashing.
  let inGang = false;
  try {
    inGang = ns.gang.inGang();
  } catch {
    /* gang API unavailable in this node/save */
  }
  if (!inGang) {
    log.log("You're not in a gang (or the gang API is unavailable) — nothing to assign.", LogLevel.ERROR);
    return;
  }

  const validTasks = ns.gang.getTaskNames();
  const members = ns.gang.getMemberNames();

  // No args: show the menu and where everyone currently is.
  const requested = resolveTask(ns.args.map(String));
  if (!requested) {
    ns.tprint("\nUsage: run gang-task.js <train [combat|hacking|charisma] | war | exact task name>");
    ns.tprint(`Valid tasks: ${validTasks.join(", ")}`);
    ns.tprint("\nCurrent assignments:");
    for (const m of members) {
      ns.tprint(`  ${m}: ${ns.gang.getMemberInformation(m).task}`);
    }
    return;
  }

  // Validate (case-insensitively) against the game's task list before touching anyone.
  const task = validTasks.find((t) => t.toLowerCase() === requested.toLowerCase());
  if (!task) {
    log.log(`"${requested}" is not a valid gang task.`, LogLevel.ERROR);
    ns.tprint(`Valid tasks: ${validTasks.join(", ")}`);
    return;
  }

  let assigned = 0;
  for (const member of members) {
    if (ns.gang.setMemberTask(member, task)) {
      assigned++;
      log.log(`${member} -> ${task}`, LogLevel.VERBOSE);
    } else {
      log.log(`setMemberTask(${member}, ${task}) failed.`, LogLevel.WARNING);
    }
  }
  log.log(`Assigned ${assigned}/${members.length} gang members to "${task}".`, LogLevel.INFO);
  ns.tprint(`Assigned ${assigned}/${members.length} gang members to "${task}".`);
}
