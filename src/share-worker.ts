import { NS } from "../NetScriptDefinitions";

/**
 * Tiny share worker. Dedicates this server's RAM to "sharing" with whatever
 * faction you are currently working for, which raises your reputation gain rate.
 * Loops forever; deployed across the fleet by share.js. ~4 GB/thread.
 *
 * ns.share() works WITHOUT Singularity / Source-File 4. It only helps while you
 * are ACTIVELY working for a faction (start that in the game UI) — on its own it
 * generates no reputation, it just multiplies what you're already earning.
 */
export async function main(ns: NS): Promise<void> {
  //ns.disableLog("ALL");
  // share() resolves after ~10s; awaiting it yields control, so this loop is safe.
  while (true) {
    await ns.share();
  }
}
