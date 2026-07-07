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
 *   4. RESTART the resident companions with fresh code: any running ui/*
 *      script is killed, then ui/hud.js (docked HUD) and ui/palette.js
 *      (Ctrl+K palette + rerouted sidebar links + rail launcher icons for the
 *      custom pages) are launched. Custom pages that were open reopen from
 *      their rail icons / sidebar links with the new code.
 *
 * ONE command applies the whole new UI. Idempotent: run it again any time —
 * after a game reload (theme persists in your save but injected CSS/panels
 * don't, so a reloaded game looks half-applied until you re-run this) or
 * after a script update (companions are restarted, never left stale).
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
    ns.tprint("Reskinned the sidebar (colors only — the game's own toggle still collapses it to icons).");
  } else {
    removeStyle(RAIL_STYLE_ID);
  }

  // 4) Restart resident companions so they always run the LATEST code —
  //    "already running" must never mean "running last week's version".
  //    Their atExit hooks unmount panels/listeners; open custom pages close
  //    too and reopen fresh from their rail icons or sidebar links.
  let stopped = 0;
  for (const p of ns.ps("home")) {
    if (p.filename.startsWith("ui/") && p.pid !== ns.pid) {
      ns.kill(p.pid);
      stopped++;
    }
  }
  if (stopped > 0) {
    ns.tprint(`Stopped ${stopped} running ui script(s) to refresh their code.`);
    await ns.sleep(200); // let atExit cleanup land before relaunching
  }
  if (flags.hud as boolean) launch(ns, "ui/hud.js");
  // The palette re-injects the CSS on startup (and after every game reload,
  // since saved running scripts auto-restart) — pass the style flags along.
  if (flags.palette as boolean) {
    launch(ns, "ui/palette.js", "--css", String(flags.css), "--rail", String(flags.rail));
  }

  ns.tprint("UI modernization applied. Undo with: run ui/reset.js");
  ns.tprint("Pages: sidebar links / rail icons / Ctrl+K open Dashboard, Active Scripts, Factions.");
  ns.tprint("Tail grid: run ui/tails.js [script.js ...]");
}

/** Launch a home script (any prior instance was already killed above). */
function launch(ns: NS, script: string, ...args: string[]): void {
  if (ns.run(script, 1, ...args) === 0) {
    ns.tprint(`WARN: could not launch ${script} (RAM?). Run it manually.`);
  } else {
    ns.tprint(`Launched ${script}.`);
  }
}
