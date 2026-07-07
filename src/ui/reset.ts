import { NS } from "../../NetScriptDefinitions";
import { removeAllUi } from "ui/lib/dom";

/**
 * Unload everything ui/ ever did:
 *
 *   1. Kill every running ui/* script (except this one) — their atExit hooks
 *      remove their own listeners/panels.
 *   2. Sweep the DOM for anything tagged by ui/lib/dom and remove it.
 *   3. If a theme backup from the (retired) skinning era exists
 *      (ui/theme-backup.txt), restore the original theme + styles from it
 *      and delete it. Without a backup the theme is left untouched — the
 *      palette never modifies it.
 */

const BACKUP_FILE = "ui/theme-backup.txt";

export async function main(ns: NS): Promise<void> {
  let killed = 0;
  for (const p of ns.ps("home")) {
    if (p.filename.startsWith("ui/") && p.pid !== ns.pid) {
      ns.kill(p.pid);
      killed++;
    }
  }
  if (killed > 0) {
    await ns.sleep(200); // let atExit handlers finish
  }

  const swept = removeAllUi();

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
  }

  ns.tprint(`UI unloaded (${killed} script(s) killed, ${swept} DOM node(s) removed).`);
}
