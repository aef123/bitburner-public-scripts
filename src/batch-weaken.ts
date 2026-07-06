import { NS } from "../NetScriptDefinitions";

/**
 * One-shot HWGW batch worker: weaken the target once, padded so it finishes on
 * the batch schedule, then exit. Launched by batch-controller.js — no imports
 * and no logging so the per-thread RAM stays at 1.6 + 0.15 GB.
 *
 * args: [target, additionalMsec, id] — id only makes the args unique per
 * launch (identical script+args can't run twice) and tags it in `ps`.
 */
export async function main(ns: NS): Promise<void> {
  const target = ns.args[0] as string;
  const additionalMsec = (ns.args[1] as number) ?? 0;
  await ns.weaken(target, { additionalMsec });
}
