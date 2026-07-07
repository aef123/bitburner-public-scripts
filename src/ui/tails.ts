import { NS } from "../../NetScriptDefinitions";

/**
 * Tail-window grid manager (the scripts-only stand-in for the ops-workspace
 * mockups 3D/4A — real game pages can't be tiled without a source mod, but
 * script tail windows can, via the sanctioned 0 GB ns.ui window API).
 *
 * Opens the tail of each named script running on home and arranges all of
 * them in a grid across the game window:
 *
 *   run ui/tails.js batch-manager.js solve-contracts.js metric-scraper.js
 *   run ui/tails.js --cols 3 batch-manager.js ui/hud.js ...
 *   run ui/tails.js               (no args: every distinct script on home,
 *                                  excluding batch workers and ui/ scripts)
 *
 * One-shot: arranges and exits. Re-run to re-arrange.
 */

const DEFAULT_EXCLUDE = [/^batch-(hack|grow|weaken)\.js$/, /^ui\//];
const TOP_MARGIN = 60;
const GAP = 8;

export async function main(ns: NS): Promise<void> {
  const flags = ns.flags([["cols", 2]]);
  const cols = Math.max(1, flags.cols as number);
  const wanted = (flags._ as string[]).map(String);

  const procs = ns.ps("home");
  const targets =
    wanted.length > 0
      ? procs.filter((p) => wanted.includes(p.filename))
      : procs.filter((p) => !DEFAULT_EXCLUDE.some((re) => re.test(p.filename)) && p.pid !== ns.pid);

  // One tail per distinct filename (first instance wins) to keep the grid sane.
  const seen = new Set<string>();
  const pids: number[] = [];
  for (const p of targets) {
    if (seen.has(p.filename)) continue;
    seen.add(p.filename);
    pids.push(p.pid);
  }
  if (pids.length === 0) {
    ns.tprint("ui/tails.js: no matching running scripts on home.");
    return;
  }

  const [winW, winH] = ns.ui.windowSize();
  const rows = Math.ceil(pids.length / cols);
  const cellW = Math.max(300, Math.floor((winW - GAP * (cols + 1)) / cols));
  const cellH = Math.max(200, Math.floor((winH - TOP_MARGIN - GAP * (rows + 1)) / rows));

  pids.forEach((pid, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    ns.ui.openTail(pid);
    ns.ui.setTailMinimized(false, pid);
    ns.ui.resizeTail(cellW, cellH, pid);
    ns.ui.moveTail(GAP + col * (cellW + GAP), TOP_MARGIN + GAP + row * (cellH + GAP), pid);
  });

  ns.tprint(`ui/tails.js: arranged ${pids.length} tail(s) in a ${cols}-column grid.`);
}
