import { GlkOteReact } from "arcade/glkote";
import { ZorkDialog } from "arcade/dialog";
export function createZorkSession(story, gameKey, listener, vendor) {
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
//# sourceMappingURL=session.js.map