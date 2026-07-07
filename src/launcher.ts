import { NS } from "../NetScriptDefinitions";
import { ILogger, LogLevel } from "shared/logger";
import { OtlpLogger } from "shared/otlpTelemetry";

/**
 * Post-install relauncher — aug-grind.js passes this to installAugmentations,
 * so it runs automatically right after the reset. Can also be run by hand.
 *
 *   1. Starts bootstrap.js (income, training, programs, crime, palette).
 *   2. Waits until bootstrap EXITS. (Note: bootstrap runs until training is
 *      done AND every darkweb program incl. Formulas.exe ($5b) is owned —
 *      that wait is expected to be long on a fresh reset.)
 *   3. If hacking skill is below --minHack (the megacorp software-intern
 *      requirement), studies Algorithms at ZB Institute of Technology in
 *      Volhaven until it isn't.
 *   4. Starts company-factions.js. (It skips already-joined factions on its
 *      own, so Bachman & Associates — which persists through the install —
 *      is naturally excluded.)
 *
 * Flags:
 *   --minHack 250      hacking level needed before company work is startable
 *   --interval 5000    ms between checks
 *   --logLevel 2       0=ERROR 1=WARNING 2=INFO 3=VERBOSE 4=DEBUG
 */

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  const flags = ns.flags([
    ["minHack", 250],
    ["interval", 5000],
    ["logLevel", LogLevel.INFO],
  ]);
  const minHack = flags.minHack as number;
  const interval = flags.interval as number;
  const log: ILogger = new OtlpLogger(ns, { level: flags.logLevel as number });

  log.log("launcher: post-install sequence starting.", LogLevel.INFO);

  // 1) Bootstrap (idempotent — skip if it's somehow already up).
  if (!ns.ps("home").some((p) => p.filename === "bootstrap.js")) {
    if (ns.run("bootstrap.js") === 0) {
      log.log("launcher: failed to start bootstrap.js (missing or no RAM) — aborting.", LogLevel.ERROR);
      return;
    }
    log.log("launcher: bootstrap.js started.", LogLevel.INFO);
  }

  // 2) Wait for bootstrap to finish (training + crime + all programs owned).
  while (ns.ps("home").some((p) => p.filename === "bootstrap.js")) {
    await ns.sleep(interval);
  }
  log.log("launcher: bootstrap.js has finished.", LogLevel.INFO);

  // 3) Study up to company-work level if needed.
  if (ns.getHackingLevel() < minHack) {
    log.log(`launcher: hacking ${ns.getHackingLevel()} < ${minHack} — studying Algorithms at ZB Institute.`, LogLevel.INFO);
    let studying = false;
    while (ns.getHackingLevel() < minHack) {
      if (!studying) {
        if (ns.getPlayer().city !== "Volhaven") {
          if (ns.getPlayer().money < 200_000) {
            await ns.sleep(interval); // wait for travel money
            continue;
          }
          ns.singularity.travelToCity("Volhaven");
        }
        studying = ns.singularity.universityCourse("ZB Institute of Technology", "Algorithms", false);
        if (!studying) log.log("launcher: couldn't start the Algorithms course — retrying.", LogLevel.WARNING);
      }
      // Re-check that nothing displaced the class (and repair if so).
      const work = ns.singularity.getCurrentWork() as { type?: string } | null;
      if (work?.type !== "CLASS") studying = false;
      await ns.sleep(interval);
    }
    log.log(`launcher: hacking ${ns.getHackingLevel()} — study complete.`, LogLevel.INFO);
  }

  // 4) Company grind (skips Bachman & Associates by itself — already joined).
  if (ns.run("company-factions.js") === 0) {
    log.log("launcher: failed to start company-factions.js (missing or no RAM).", LogLevel.ERROR);
    return;
  }
  log.log("launcher: company-factions.js started — done.", LogLevel.INFO);
}
