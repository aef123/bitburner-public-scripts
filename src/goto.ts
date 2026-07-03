import { NS } from "../NetScriptDefinitions";
import { findPath } from "shared/serverWalker";

/**
 * Connect your terminal to any server by name, walking the network tree for you.
 * You give it an exact hostname; it finds the route from `home` and hops there so
 * you don't have to type a chain of `connect` commands by hand.
 *
 *   run goto.js n00dles
 *   run goto.js CSEC
 *   run goto.js run4theh111z
 *
 * Two connection paths, tried in this order:
 *   1. Singularity (Source-File 4): walks the route with ns.singularity.connect,
 *      hop by hop. Clean and fully in-API.
 *   2. Terminal fallback (no SF-4): types `home; connect a; connect b; ...` into
 *      the real terminal input via the DOM. `eval("document")` keeps this
 *      RAM-free — referencing `document` directly would add 25 GB to this script.
 *
 * The target must be an EXACT hostname (case-sensitive, as the game stores it).
 * Not sure of the name? `run server-tree.js` prints the whole reachable network.
 */

export async function main(ns: NS): Promise<void> {
  const target = String(ns.args[0] ?? "").trim();
  if (!target) {
    ns.tprint("Usage: run goto.js <hostname>   (exact name; try server-tree.js to list them)");
    return;
  }

  // findPath walks from home and returns the inclusive route [home, ..., target],
  // or null if the target isn't reachable / the name doesn't match exactly.
  const path = findPath(ns, target);
  if (!path) {
    ns.tprint(`ERROR: "${target}" not found in the network (exact hostname required). Try: run server-tree.js`);
    return;
  }
  if (path.length === 1) {
    ns.tprint("Already at home — nothing to do.");
    return;
  }

  // Prefer Singularity when it's available; otherwise drive the terminal directly.
  if (hasSingularity(ns)) {
    connectViaSingularity(ns, path, target);
  } else {
    connectViaTerminal(ns, path, target);
  }
}

/** Feature-detect Source-File 4: ns.singularity always exists but throws without it. */
function hasSingularity(ns: NS): boolean {
  try {
    ns.singularity.getCurrentServer();
    return true;
  } catch {
    return false;
  }
}

/** Walk home -> ... -> target with singularity.connect. path[0] is "home". */
function connectViaSingularity(ns: NS, path: string[], target: string): void {
  ns.singularity.connect("home");
  for (let i = 1; i < path.length; i++) {
    if (!ns.singularity.connect(path[i])) {
      ns.tprint(`ERROR: singularity.connect(${path[i]}) failed while routing to ${target}.`);
      return;
    }
  }
  ns.tprint(`Connected to ${target}  [${path.join(" > ")}]`);
}

/**
 * Fallback for saves without SF-4: inject a `home; connect ...` command chain
 * into the terminal input and press Enter. We reach the DOM through
 * `eval("document")` so the static RAM analyzer never sees a `document` global
 * (which would cost 25 GB). The terminal input is a React-controlled field, so
 * we set .value and fire its internal onChange/onKeyDown handlers.
 */
function connectViaTerminal(ns: NS, path: string[], target: string): void {
  // Reset to home first, then connect each subsequent hop.
  const command = ["home", ...path.slice(1).map((h) => `connect ${h}`)].join("; ");

  const doc = eval("document") as Document;
  const input = doc.getElementById("terminal-input") as HTMLInputElement | null;
  if (!input) {
    ns.tprint("ERROR: no Singularity (SF-4) and couldn't find the terminal input. Run this manually:");
    ns.tprint(`  ${command}`);
    return;
  }

  const handlerKey = Object.keys(input).find((k) => k.startsWith("__reactProps"));
  const handler = handlerKey ? (input as unknown as Record<string, { onChange?: (e: unknown) => void; onKeyDown?: (e: unknown) => void }>)[handlerKey] : undefined;
  if (!handler || !handler.onChange || !handler.onKeyDown) {
    ns.tprint("ERROR: couldn't drive the terminal input. Run this manually:");
    ns.tprint(`  ${command}`);
    return;
  }

  input.value = command;
  handler.onChange({ target: input });
  handler.onKeyDown({ key: "Enter", preventDefault: () => undefined });
  // The terminal will echo the hops itself; no need to tprint success here.
}
