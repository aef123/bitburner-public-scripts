/**
 * Realm access for UI scripts — the ONE place that touches the browser realm.
 *
 * Bitburner's static RAM analyzer charges 25 GB for each of the identifiers
 * `window` and `document` appearing in a script (or its imports). Scripts run
 * in the game's own browser realm though, so `eval("document")` reaches the
 * same object with zero RAM cost — the analyzer only scans identifiers, not
 * strings. Every UI script gets its DOM/React handles from here so the dodge
 * (and any future breakage from game updates) lives in exactly one file.
 *
 * The game exposes React/ReactDOM as globals (bitburner-src src/index.tsx:
 * `globalThis.React = React`), so custom components need no bundling — build
 * elements with `h(...)` (React.createElement) rather than JSX; this repo's
 * tsc pipeline doesn't compile JSX and the in-game editor doesn't need to.
 *
 * Everything mounted or injected here is tagged so ui/reset.js can find and
 * remove it all without knowing what the individual scripts did.
 */

/** Attribute stamped on every DOM node this library creates. */
export const UI_TAG = "data-afaust-ui";

/**
 * Plain-JS sleep for resident UI scripts. NEVER idle a UI script on
 * ns.sleep: Bitburner forbids concurrent ns calls in one script, so a DOM
 * event handler calling any ns function while the main loop awaits ns.sleep
 * throws a concurrency error and KILLS the script. Awaiting a plain promise
 * keeps ns idle; handlers' synchronous ns calls are then always safe (JS is
 * single-threaded — a handler can't run mid-way through the loop's own
 * synchronous ns work).
 */
export const uiDelay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The game's document, RAM-free. */
export function getDoc(): Document {
  return eval("document") as Document;
}

/** The game's window/globalThis, RAM-free. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getWin(): any {
  return eval("window");
}

/** The game's React global (bitburner exposes it for scripts). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getReact(): any {
  const react = getWin().React;
  if (!react) throw new Error("globalThis.React missing — game version no longer exposes it?");
  return react;
}

/** The game's ReactDOM global. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getReactDOM(): any {
  const reactDom = getWin().ReactDOM;
  if (!reactDom) throw new Error("globalThis.ReactDOM missing — game version no longer exposes it?");
  return reactDom;
}

/** React.createElement shorthand for building UIs without JSX. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function h(type: unknown, props?: unknown, ...children: unknown[]): any {
  return getReact().createElement(type, props, ...children);
}

// React-18/19 roots per container, module-local (one script owns one panel).
// The game ships React 17 today, but its source carries a React-19 upgrade
// TODO — ReactDOM.render will disappear. Feature-detect createRoot now so the
// migration is contained to this file.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const roots = new Map<string, any>();

/** Render a React element into a tagged panel, across React 17/18+ APIs. */
export function renderPanel(id: string, element: unknown): void {
  const el = mountPoint(id);
  const reactDom = getReactDOM();
  if (typeof reactDom.createRoot === "function") {
    let root = roots.get(id);
    if (!root) {
      root = reactDom.createRoot(el);
      roots.set(id, root);
    }
    root.render(element);
  } else {
    reactDom.render(element, el);
  }
}

/**
 * Insert (or replace) a tagged <style> element in document.head. Idempotent:
 * re-running a script replaces its previous CSS instead of stacking copies.
 */
export function injectStyle(id: string, css: string): void {
  const doc = getDoc();
  doc.getElementById(id)?.remove();
  const el = doc.createElement("style");
  el.id = id;
  el.setAttribute(UI_TAG, "style");
  el.textContent = css;
  doc.head.appendChild(el);
}

/** Remove one injected <style> by id. */
export function removeStyle(id: string): void {
  getDoc().getElementById(id)?.remove();
}

/**
 * Get-or-create a tagged container <div> on document.body for a React panel.
 * The caller renders into it with getReactDOM().render(element, container).
 */
export function mountPoint(id: string): HTMLElement {
  const doc = getDoc();
  let el = doc.getElementById(id);
  if (!el) {
    el = doc.createElement("div");
    el.id = id;
    el.setAttribute(UI_TAG, "panel");
    doc.body.appendChild(el);
  }
  return el;
}

/** Unmount a panel's React tree and remove its container. Safe if absent. */
export function unmountPanel(id: string): void {
  const doc = getDoc();
  const el = doc.getElementById(id);
  const root = roots.get(id);
  if (root) {
    roots.delete(id);
    try {
      root.unmount();
    } catch {
      // best effort
    }
  }
  if (!el) return;
  try {
    getReactDOM().unmountComponentAtNode?.(el);
  } catch {
    // React tree may already be gone — removal below still cleans the DOM.
  }
  el.remove();
}

/** Remove EVERYTHING this library ever created (styles and panels). */
export function removeAllUi(): number {
  const doc = getDoc();
  const nodes = [...doc.querySelectorAll(`[${UI_TAG}]`)];
  for (const el of nodes) {
    if (el.getAttribute(UI_TAG) === "panel") {
      try {
        // React-17 path; createRoot panels belong to other scripts' module
        // instances, so their roots aren't reachable here — removing the
        // container node below is the effective teardown either way.
        getReactDOM().unmountComponentAtNode?.(el);
      } catch {
        // best effort — node removal below is what matters
      }
    }
    el.remove();
  }
  return nodes.length;
}
