import { NS } from "../NetScriptDefinitions";
import { ServerNode, walkServers } from "shared/serverWalker";

/**
 * Prints the reachable network as a tree (by depth from home) with a status line
 * for each server. Darkweb/darknet servers are excluded — the regular scan walk
 * doesn't surface darknet servers anyway, and the "darkweb" TOR node is skipped.
 *
 *   run server-tree.js
 *
 * Status columns: ROOT access · required hacking LVL · max RAM · max money and
 * current % · current/min security.
 */

const TREE_BRANCH = "├─ ";
const TREE_LAST = "└─ ";
const TREE_PIPE = "│  ";
const TREE_GAP = "   ";

/** Darkweb TOR node, or any darknet server — excluded from the tree. */
function isDarkweb(ns: NS, host: string): boolean {
  if (host === "darkweb") return true;
  try {
    return ns.dnet.isDarknetServer(host);
  } catch {
    return false;
  }
}

/** Compact, fixed-width status fields for one server (for column alignment). */
function statusOf(ns: NS, host: string): string {
  const root = ns.hasRootAccess(host) ? "ROOT" : " -- ";
  const lvl = `L${ns.getServerRequiredHackingLevel(host)}`.padStart(6);
  const ram = ns.format.ram(ns.getServerMaxRam(host)).padStart(9);

  const maxMoney = ns.getServerMaxMoney(host);
  const money = (
    maxMoney > 0 ? `${ns.format.money(maxMoney)} ${ns.format.percent(ns.getServerMoneyAvailable(host) / maxMoney)}` : "—"
  ).padStart(17);
  const sec = (
    maxMoney > 0 ? `${ns.getServerSecurityLevel(host).toFixed(1)}/${ns.getServerMinSecurityLevel(host).toFixed(1)}` : "—"
  ).padStart(11);

  return `${root}  ${lvl}  ${ram}  ${money}  ${sec}`;
}

export async function main(ns: NS): Promise<void> {
  // Walk the network, skipping (and not descending past) darkweb/darknet nodes.
  const nodes: ServerNode[] = [];
  walkServers(ns, (node) => {
    if (isDarkweb(ns, node.hostname)) return false;
    nodes.push(node);
  });

  // Build child lists from each node's BFS parent.
  const childrenOf = new Map<string, ServerNode[]>();
  for (const node of nodes) {
    if (!node.parent) continue;
    let kids = childrenOf.get(node.parent);
    if (!kids) {
      kids = [];
      childrenOf.set(node.parent, kids);
    }
    kids.push(node);
  }

  // Render the tree into labeled lines.
  const lines: { label: string; host: string }[] = [];
  const render = (host: string, prefix: string, isLast: boolean, depth: number): void => {
    const connector = depth === 0 ? "" : isLast ? TREE_LAST : TREE_BRANCH;
    lines.push({ label: prefix + connector + host, host });
    const kids = (childrenOf.get(host) ?? []).slice().sort((a, b) => a.hostname.localeCompare(b.hostname));
    const childPrefix = depth === 0 ? "" : prefix + (isLast ? TREE_GAP : TREE_PIPE);
    kids.forEach((kid, i) => render(kid.hostname, childPrefix, i === kids.length - 1, depth + 1));
  };
  render("home", "", true, 0);

  // Print: header + aligned tree, then a summary.
  const labelWidth = Math.max(...lines.map((l) => l.label.length), "SERVER".length);
  const header = `${"SERVER".padEnd(labelWidth)}  ${"ROOT"}  ${"LVL".padStart(6)}  ${"RAM".padStart(9)}  ${"MONEY (cur)".padStart(17)}  ${"SEC c/m".padStart(11)}`;
  ns.tprint("\n" + header);
  ns.tprint("-".repeat(header.length));
  for (const { label, host } of lines) {
    ns.tprint(`${label.padEnd(labelWidth)}  ${statusOf(ns, host)}`);
  }

  const rooted = lines.filter((l) => ns.hasRootAccess(l.host)).length;
  const hackable = lines.filter((l) => ns.getServerMaxMoney(l.host) > 0).length;
  ns.tprint(`\n${lines.length} servers (${rooted} rooted, ${hackable} with money), darkweb/darknet excluded.`);
}
