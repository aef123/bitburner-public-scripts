import { NS } from "../../NetScriptDefinitions";
import { removeAllUi } from "ui/lib/dom";
import { BACKUP_FILE } from "ui/lib/theme";

/**
 * Fully unload the scripts-only UI modernization:
 *
 *   1. Kill every running ui/* script (except this one) — their atExit hooks
 *      unmount their own panels.
 *   2. Sweep the DOM for anything tagged by ui/lib/dom (injected styles,
 *      panels) and remove it — belt and suspenders for anything a killed
 *      script left behind.
 *   3. Restore the theme + styles saved in ui/theme-backup.txt (your ACTUAL
 *      settings from before ui/apply.js ran — not the game defaults). Falls
 *      back to ns.ui.resetTheme()/resetStyles() if the backup is missing.
 *      The backup is deleted so the next apply captures a fresh one.
 *
 * After this the game looks exactly as it did before ui/apply.js.
 */
export async function main(ns: NS): Promise<void> {
  // 1) Kill resident UI scripts.
  let killed = 0;
  for (const p of ns.ps("home")) {
    if (p.filename.startsWith("ui/") && p.pid !== ns.pid) {
      ns.kill(p.pid);
      killed++;
    }
  }
  if (killed > 0) {
    await ns.sleep(200); // let atExit handlers unmount their panels
  }

  // 2) Sweep every tagged DOM node.
  const swept = removeAllUi();

  // 3) Restore the player's original theme/styles.
  if (ns.fileExists(BACKUP_FILE, "home")) {
    try {
      const backup = JSON.parse(ns.read(BACKUP_FILE)) as {
        theme: Parameters<NS["ui"]["setTheme"]>[0];
        styles: Parameters<NS["ui"]["setStyles"]>[0];
      };
      ns.ui.setTheme(backup.theme);
      ns.ui.setStyles(backup.styles);
      ns.rm(BACKUP_FILE, "home");
      ns.tprint(`Restored your original theme/styles from ${BACKUP_FILE}.`);
    } catch (err) {
      ns.tprint(`WARN: backup unreadable (${String(err)}) — resetting to game defaults instead.`);
      ns.ui.resetTheme();
      ns.ui.resetStyles();
    }
  } else {
    ns.ui.resetTheme();
    ns.ui.resetStyles();
    ns.tprint("No backup found — reset theme/styles to game defaults.");
  }

  ns.tprint(`UI modernization unloaded (${killed} script(s) killed, ${swept} DOM node(s) removed).`);
}
