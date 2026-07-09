import { NS } from "../NetScriptDefinitions";
import { findPath, listServers } from "shared/serverWalker";

/**
 * Find a server and print the connection path from home to it. Add --go to
 * actually take you there.
 *
 *   run goto.js CSEC              print the path to CSEC
 *   run goto.js csec              partial/case-insensitive names work too
 *   run goto.js run4 --go         find run4theh111z and connect to it
 *
 * Name matching: exact hostname first; otherwise a case-insensitive
 * substring search across the whole network — a unique match is used, and
 * multiple matches are listed so you can be more specific.
 *
 * Connecting (--go) tries two routes, in order:
 *   1. Singularity (Source-File 4): walks the route with
 *      ns.singularity.connect, hop by hop. Clean and fully in-API.
 *   2. Terminal fallback (no SF-4): types `home; connect a; connect b; ...`
 *      into the real terminal input via the DOM. `eval("document")` keeps
 *      this RAM-free — referencing `document` directly would add 25 GB.
 */

export async function main(ns: NS): Promise<void> {
  const flags = ns.flags([["go", false]]);
  const query = String((flags._ as string[])[0] ?? "").trim();
  const go = flags.go as boolean;

  if (!query) {
    ns.tprint("Usage: run goto.js <name> [--go]   (partial names ok; --go connects you there)");
    return;
  }

  const target = resolveServer(ns, query);
  if (!target) return; // resolveServer already explained why

  const path = findPath(ns, target);
  if (!path) {
    ns.tprint(`ERROR: "${target}" is not reachable from home.`);
    return;
  }

  // Always show the route — both as a picture and as a paste-able command.
  ns.tprint(`Path to ${target}:  ${path.join(" > ")}`);
  if (path.length > 1) {
    ns.tprint(`Terminal: home; ${path.slice(1).map((h) => `connect ${h}`).join("; ")}`);
  }

  if (!go) return;
  if (path.length === 1) {
    ns.tprint("Already at home — nothing to connect to.");
    return;
  }
  if (hasSingularity(ns)) {
    connectViaSingularity(ns, path, target);
  } else {
    connectViaTerminal(ns, path, target);
  }
}

/**
 * Exact hostname match first; otherwise case-insensitive substring search.
 * Returns the single match, or null after printing the problem (no match /
 * ambiguous).
 */
function resolveServer(ns: NS, query: string): string | null {
  const servers = listServers(ns);
  if (servers.includes(query)) return query;

  const q = query.toLowerCase();
  const matches = servers.filter((s) => s.toLowerCase().includes(q));
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) {
    ns.tprint(`ERROR: no server matches "${query}". Try: run server-tree.js`);
    return null;
  }
  ns.tprint(`"${query}" matches ${matches.length} servers — be more specific:`);
  for (const m of matches.sort()) ns.tprint(`  ${m}`);
  return null;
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
  ns.tprint(`Connected to ${target}.`);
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
