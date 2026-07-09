/**
 * Browser-realm access for the arcade — self-contained so the arcade package
 * is distributable on its own (no dependency on the rest of this repo).
 *
 * Bitburner's static RAM analyzer charges 25 GB for the identifiers `window`
 * and `document`. Scripts run in the game's own browser realm, so
 * `eval("document")` reaches the same object for 0 GB — the analyzer only
 * scans identifiers, never strings. React/ReactDOM are exposed as globals by
 * the game (globalThis.React), so components build with h() (createElement),
 * no JSX/bundler needed. `fetch`, `URL`, `Blob` are ordinary globals (0 GB).
 */

/** The game's document, RAM-free. */
export function getDoc(): Document {
  return eval("document") as Document;
}

/** The game's window/globalThis, RAM-free. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getWin(): any {
  return eval("window");
}

/** The game's React global. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getReact(): any {
  const react = getWin().React;
  if (!react) throw new Error("globalThis.React missing — game version no longer exposes it?");
  return react;
}

/** The game's ReactDOM global. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getReactDOM(): any {
  return getWin().ReactDOM;
}

/** React.createElement shorthand (build UIs without JSX). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function h(type: unknown, props?: unknown, ...children: unknown[]): any {
  return getReact().createElement(type, props, ...children);
}

/** Run vendor source as an inline classic <script> (once per tag id). */
function injectSource(id: string, source: string): void {
  const doc = getDoc();
  if (doc.getElementById(id)) return;
  const el = doc.createElement("script");
  el.id = id;
  el.textContent = source; // classic script: runs synchronously on append
  doc.head.appendChild(el);
}

/** The ZVM interpreter + Glk API constructors, once the vendor code is loaded. */
export interface Vendor {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ZVM: new () => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  GlkClass: new () => any;
}

/**
 * Install the Parchment vendor libraries from their SOURCE TEXT (read from the
 * in-game files that install.js unpacked — nothing hits the network here).
 * zvm.js is a UMD bundle that assigns window.ZVM; glkapi.js is a classic
 * script whose top-level `var GlkClass` becomes a window global. Injected as
 * inline classic scripts, which run synchronously; cached on window so
 * re-launching doesn't re-inject.
 */
export function installVendor(glkapiSource: string, zvmSource: string): Vendor {
  const win = getWin();
  if (!win.ZVM || !win.GlkClass) {
    injectSource("arcade-vendor-glkapi", glkapiSource);
    injectSource("arcade-vendor-zvm", zvmSource);
  }
  if (!win.ZVM) throw new Error("zvm.js ran but window.ZVM is missing.");
  if (!win.GlkClass) throw new Error("glkapi.js ran but window.GlkClass is missing.");
  return { ZVM: win.ZVM, GlkClass: win.GlkClass };
}

/** Decode a base64 story file (as unpacked in-game) to raw bytes. 0 GB. */
export function base64ToBytes(b64: string): Uint8Array {
  const binary = getWin().atob(b64) as string;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
