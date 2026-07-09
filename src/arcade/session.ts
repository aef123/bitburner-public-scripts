import { GlkOteReact, TerminalListener } from "arcade/glkote";
import { ZorkDialog } from "arcade/dialog";
import type { Vendor } from "arcade/lib/realm";

/**
 * Wires a fresh ZVM + glkapi instance to the display adapter and dialog.
 * Wiring pattern from ifvms 1.1.6 bin/zvm.js:
 *   vm.prepare(story, options); Glk.init(options); // Glk.init calls vm.init()
 *
 * Differs from the game source only in that the ZVM/GlkClass constructors are
 * passed in (loaded at runtime from the CDN vendor scripts) rather than
 * bundler-imported.
 */
export interface ZorkSession {
  glkote: GlkOteReact;
  dispose(): void;
}

export function createZorkSession(
  story: Uint8Array,
  gameKey: string,
  listener: TerminalListener,
  vendor: Vendor,
): ZorkSession {
  const dialog = new ZorkDialog(gameKey);
  const glkote = new GlkOteReact(dialog, listener);
  const vm = new vendor.ZVM();
  const Glk = new vendor.GlkClass();
  const options = { vm, Glk, GlkOte: glkote, Dialog: dialog };
  vm.prepare(story, options);
  Glk.init(options); // synchronously runs the VM to its first input request
  return {
    glkote,
    dispose: () => glkote.detach(),
  };
}
