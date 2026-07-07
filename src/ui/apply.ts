import { NS } from "../../NetScriptDefinitions";
import { injectStyle, removeStyle } from "ui/lib/dom";
import { BACKUP_FILE, chromeCss, FONT_MONO, gameTheme, RAIL_STYLE_ID, railCss, STYLE_ID } from "ui/lib/theme";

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
 * injected CSS and panels — the theme persists in your save but the CSS/HUD
 * don't, so a reloaded game looks half-applied until you re-run this).
 * Undo everything with: run ui/reset.js
 *
 * Flags:
 *   --hud true      also launch the docked HUD (ui/hud.js)
 *   --palette true  also launch the ⌘K command palette (ui/palette.js)
 *   --rail true     reskin the sidebar into a 64px icon rail (CSS only)
 *   --css true      inject the chrome stylesheet (false = sanctioned API only)
 */
export async function main(ns: NS): Promise<void> {
  const flags = ns.flags([
    ["hud", true],
    ["palette", true],
    ["rail", true],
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

  // 3) Best-effort chrome CSS + icon rail reskin.
  if (flags.css as boolean) {
    injectStyle(STYLE_ID, chromeCss());
    ns.tprint("Injected chrome stylesheet (fonts on chrome, radii, scrollbars).");
  }
  if (flags.rail as boolean) {
    injectStyle(RAIL_STYLE_ID, railCss());
    ns.tprint("Reskinned the sidebar into a 64px icon rail (navigation unchanged).");
  } else {
    removeStyle(RAIL_STYLE_ID);
  }

  // 4) Resident companions (both singularity-free and RAM-cheap).
  if (flags.hud as boolean) launchOnce(ns, "ui/hud.js");
  if (flags.palette as boolean) launchOnce(ns, "ui/palette.js");

  ns.tprint("UI modernization applied. Undo with: run ui/reset.js");
  ns.tprint("Pages (on-demand): run ui/pages/dashboard.js | active-scripts.js | factions.js");
  ns.tprint("Tail grid: run ui/tails.js [script.js ...]  ·  Palette: Ctrl+K / ⌘K");
}

/** Launch a home script once — no-op if it's already running. */
function launchOnce(ns: NS, script: string): void {
  if (ns.ps("home").some((p) => p.filename === script)) {
    ns.tprint(`${script} already running.`);
  } else if (ns.run(script) === 0) {
    ns.tprint(`WARN: could not launch ${script} (RAM?). Run it manually.`);
  } else {
    ns.tprint(`Launched ${script}.`);
  }
}
