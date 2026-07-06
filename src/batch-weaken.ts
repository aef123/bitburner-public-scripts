import { NS } from "../NetScriptDefinitions";

/**
 * One-shot HWGW batch worker: weaken the target once, self-scheduled to finish
 * at a caller-chosen instant, then exit.
 *
 * args: [target, landAt, id]
 *   landAt — absolute performance.now() time this op should FINISH at
 *            (0 = just run at natural speed, used by prep).
 *   id     — makes args unique per launch and tags it in `ps`.
 *
 * The worker computes its own additionalMsec here, at invoke: the duration
 * read and the weaken call are adjacent statements in one synchronous block,
 * so no other op's landing can slip between them and skew the padding.
 * Computing the padding in the controller instead is race-prone — an op
 * landing between the controller's time read and this script starting changes
 * the duration.
 *
 * No imports and no logging; RAM is 1.6 + 0.15 (weaken) + 0.05 (getWeakenTime).
 */
export async function main(ns: NS): Promise<void> {
  const target = ns.args[0] as string;
  const landAt = (ns.args[1] as number) ?? 0;
  const additionalMsec = Math.max(0, landAt - performance.now() - ns.getWeakenTime(target));
  await ns.weaken(target, { additionalMsec });
}
