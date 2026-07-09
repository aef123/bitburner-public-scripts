import { NS } from "../../NetScriptDefinitions";
import { h, installVendor, base64ToBytes, Vendor } from "arcade/lib/realm";
import { Cabinet, Colors } from "arcade/cabinet";
import { GAMES } from "arcade/games";

/**
 * Launch the New Tokyo Arcade in its own in-game window.
 *
 *   run arcade/arcade.js
 *
 * Fully self-contained — no download, no install, no CDN. Everything ships in
 * this repo and syncs to the game like any other script: the story files are
 * bundled as base64 modules (imported via arcade/games), and the Parchment
 * vendor libraries ride along as arcade/vendor/*.js (read here and injected as
 * inline <script> tags, since they're UMD/classic, not ES modules).
 *
 * Opens this script's tail as the cabinet window, renders a menu of Zork games
 * (ns.printRaw hosts the live React UI), and plays the picked game — same ZVM
 * interpreter and localStorage saves as the built-in arcade. Idles on a plain
 * timer while you play; exits (closing the window) on "Quit arcade".
 */
const VENDOR_GLKAPI = "arcade/vendor/glkapi.js";
const VENDOR_ZVM = "arcade/vendor/zvm.js";

export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  // Vendor libraries: synced in-game as ordinary scripts, read as text here.
  const glkapi = ns.read(VENDOR_GLKAPI);
  const zvm = ns.read(VENDOR_ZVM);
  if (!glkapi || !zvm) {
    ns.tprint(`ERROR: vendor code not found (${VENDOR_GLKAPI}, ${VENDOR_ZVM}). Did the build sync?`);
    return;
  }

  let vendor: Vendor;
  try {
    vendor = installVendor(glkapi, zvm);
  } catch (err) {
    ns.tprint(`ERROR: arcade vendor code failed to load — ${String(err)}`);
    return;
  }

  // Decode every bundled story once (each ~86 KB).
  const stories: Record<string, Uint8Array> = {};
  for (const game of GAMES) stories[game.key] = base64ToBytes(game.storyB64);

  const t = ns.ui.getTheme();
  const colors: Colors = {
    primary: t.primary,
    primarydark: t.primarydark,
    secondary: t.secondary,
    info: t.info,
    error: t.error,
    background: t.backgroundprimary,
  };

  let running = true;
  const onQuit = (): void => {
    running = false;
  };

  ns.ui.openTail();
  ns.ui.setTailTitle("New Tokyo Arcade");
  ns.ui.resizeTail(820, 640);
  // One render: the Cabinet owns its state via hooks and reconciles in place
  // as you navigate and play.
  ns.printRaw(h(Cabinet, { colors, vendor, stories, onQuit }));

  // Idle on a plain delay (never ns.sleep — keeps the loop ns-free while the
  // cabinet's DOM handlers run, the safe resident-UI pattern).
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  while (running) {
    await wait(500);
  }
  ns.ui.closeTail();
}
