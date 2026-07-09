import { NS } from "../../NetScriptDefinitions";
import { h, installVendor, base64ToBytes, Vendor } from "arcade/lib/realm";
import { Cabinet, Colors } from "arcade/cabinet";
import { GAMES, VENDOR_GLKAPI, VENDOR_ZVM } from "arcade/config";

/**
 * Launch the New Tokyo Arcade in its own in-game window.
 *
 *   run arcade/arcade.js
 *
 * Opens this script's tail as the cabinet window, renders a menu of Zork
 * games (ns.printRaw hosts the live React UI), and plays the selected game —
 * the same ZVM interpreter, story files, and localStorage saves as the
 * built-in arcade. EVERYTHING loads from the in-game home filesystem that
 * install.js unpacked — no network access at play time. Vendor libraries are
 * injected once as inline <script> tags; story files are decoded from base64.
 *
 * The script idles while you play (a plain timer, no ns.sleep) and exits when
 * you pick "Quit arcade", tearing the window down.
 */
export async function main(ns: NS): Promise<void> {
  ns.disableLog("ALL");

  // Read the unpacked assets from home (0 GB ns.read). Missing = not installed.
  const glkapi = ns.read(VENDOR_GLKAPI);
  const zvm = ns.read(VENDOR_ZVM);
  if (!glkapi || !zvm) {
    ns.tprint(`ERROR: vendor code not found (${VENDOR_GLKAPI}, ${VENDOR_ZVM}). Run: run arcade/install.js`);
    return;
  }

  let vendor: Vendor;
  try {
    vendor = installVendor(glkapi, zvm);
  } catch (err) {
    ns.tprint(`ERROR: arcade vendor code failed to load — ${String(err)}`);
    return;
  }

  // Decode every story once, up front (each ~86 KB).
  const stories: Record<string, Uint8Array> = {};
  for (const game of GAMES) {
    const b64 = ns.read(game.story);
    if (b64) stories[game.key] = base64ToBytes(b64.trim());
    else ns.tprint(`WARN: ${game.story} missing — ${game.title} won't be playable. Re-run install.js.`);
  }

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
  // Render the live cabinet into this script's tail. The component owns its
  // own state via hooks, so this single render call is enough — it reconciles
  // in place as you navigate and play.
  ns.printRaw(h(Cabinet, { colors, vendor, stories, onQuit }));

  // Idle on a plain delay (never ns.sleep — keeps the loop ns-free while the
  // cabinet's DOM handlers run, the safe resident-UI pattern).
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  while (running) {
    await wait(500);
  }
  ns.ui.closeTail();
}
