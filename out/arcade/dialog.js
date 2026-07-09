import { getWin } from "arcade/lib/realm";
export class ZorkDialog {
    /** glkapi checks this to pick the non-streaming file API. */
    streaming = false;
    gameKey;
    store;
    constructor(gameKey) {
        this.gameKey = gameKey;
        this.store = getWin().localStorage;
    }
    key(ref) {
        return `zork.${this.gameKey}.${ref.usage}.${ref.filename}`;
    }
    file_construct_ref(filename = "", usage = "", gameid = "") {
        return { filename, usage, gameid };
    }
    file_construct_temp_ref(usage = "") {
        return { filename: `_temp_${usage}`, usage, gameid: "" };
    }
    file_clean_fixed_name(filename, __usage) {
        return filename.replace(/["/\\<>:|?*]/g, "");
    }
    file_ref_exists(ref) {
        return this.store.getItem(this.key(ref)) !== null;
    }
    file_remove_ref(ref) {
        this.store.removeItem(this.key(ref));
    }
    /** content is an array of byte values (israw) or a string. Returns success. */
    file_write(ref, content, __israw) {
        try {
            const payload = typeof content === "string" ? { text: content } : { bytes: btoa(String.fromCharCode(...content)) };
            this.store.setItem(this.key(ref), JSON.stringify(payload));
            return true;
        }
        catch (e) {
            console.error("ZorkDialog.file_write failed", e);
            return false;
        }
    }
    file_read(ref, __israw) {
        const raw = this.store.getItem(this.key(ref));
        if (raw === null)
            return null;
        try {
            const payload = JSON.parse(raw);
            if (typeof payload.text === "string")
                return payload.text;
            if (typeof payload.bytes === "string") {
                return Array.from(atob(payload.bytes), (c) => c.charCodeAt(0));
            }
            return null;
        }
        catch {
            return null; // corrupt entry: treat as missing
        }
    }
    /** ZVM autosave hooks; unused (do_vm_autosave off), kept safe. */
    autosave_read(__signature) {
        return null;
    }
    autosave_write(__signature, __snapshot) {
        // no-op
    }
}
//# sourceMappingURL=dialog.js.map