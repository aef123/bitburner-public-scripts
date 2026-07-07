import { NS } from "../../NetScriptDefinitions";
import { injectStyle } from "ui/lib/dom";
import { BACKUP_FILE, chromeCss, FONT_MONO, gameTheme, STYLE_ID } from "ui/lib/theme";

/**
 * Apply the scripts-only UI modernization (design:
 * docs/superpowers/specs/2026-07-06-ui-scripts-modernization-plan.md):
 *
 *   1. Back up your CURRENT theme + styles to ui/theme-backup.txt — once, so
 *      re-running apply never overwrites the true originals. ui/reset.js
 *      restores from this backup, not to game defaults.
 *   2. Apply the handoff palette through the sanctioned ns.ui.setTheme (all
 *      41-key-validated, update-proof) and set the game-wide font to
 *      JetBrains Mono via ns.ui.setStyles.
 *   3. Inject the chrome stylesheet (two-font system on buttons/tabs, card
 *      radii, scrollbars) — best-effort CSS, cleanly removable.
 *   4. Launch ui/hud.js (docked HUD panel) unless --hud false.
 *
 * Idempotent: run it again any time (e.g. after a game reload, which clears
 * injected CSS and panels). Undo everything with: run ui/reset.js
 *
 * Flags:
 *   --hud true    also launch the docked HUD (ui/hud.js)
 *   --css true    inject the chrome stylesheet (false = sanctioned API only)
 */
export async function main(ns: NS): Promise<void> {
  const flags = ns.flags([
    ["hud", true],
    ["css", true],
  ]);

  // 1) One-time backup of the player's real settings.
  if (!ns.fileExists(BACKUP_FILE, "home")) {
    const backup = { theme: ns.ui.getTheme(), styles: ns.ui.getStyles() };
    ns.write(BACKUP_FILE, JSON.stringify(backup), "w");
    ns.tprint(`Backed up current theme/styles to ${BACKUP_FILE}.`);
  } else {
    ns.tprint(`${BACKUP_FILE} already exists — keeping the original backup.`);
  }

  // 2) Sanctioned layers: palette + global mono font.
  ns.ui.setTheme({ ...ns.ui.getTheme(), ...gameTheme() });
  const styles = ns.ui.getStyles();
  ns.ui.setStyles({ ...styles, fontFamily: FONT_MONO });
  ns.tprint("Applied theme palette and JetBrains Mono via ns.ui.");

  // 3) Best-effort chrome CSS.
  if (flags.css as boolean) {
    injectStyle(STYLE_ID, chromeCss());
    ns.tprint("Injected chrome stylesheet (fonts on chrome, radii, scrollbars).");
  }

  // 4) HUD.
  if (flags.hud as boolean) {
    if (ns.ps("home").some((p) => p.filename === "ui/hud.js")) {
      ns.tprint("ui/hud.js already running.");
    } else if (ns.run("ui/hud.js") === 0) {
      ns.tprint("WARN: could not launch ui/hud.js (RAM?). Run it manually.");
    } else {
      ns.tprint("Launched ui/hud.js.");
    }
  }

  ns.tprint("UI modernization applied. Undo with: run ui/reset.js");
}
