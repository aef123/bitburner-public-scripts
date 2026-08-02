# The in-game UI toolkit

`ui/lib/dom.ts` · `ui/lib/nav.ts`

Bitburner scripts run as ES modules inside the game's own browser realm. That means a script can
reach the real DOM, mount real React components into the running game, and add windows the game
never shipped. `ui/lib/dom.ts` is the one file that touches the realm, and it exists because doing
so naively costs 50 GB of script RAM.

Read this before writing a UI script. Two of the rules below fail in ways that are genuinely hard
to diagnose from the symptom.

## Rule 1 — never name `window` or `document`

Bitburner's static RAM analyzer charges **25 GB for each of the identifiers `window` and
`document`** appearing anywhere in a script *or its import graph*. Two identifiers, 50 GB, before
your script does anything.

The analyzer scans identifiers, not strings. `eval("document")` reaches the same object for free:

```ts
export function getDoc(): Document {
  return eval("document") as Document;
}
```

**Get your realm handles from `dom.ts` and never write the bare identifiers yourself** — not in a
UI script, not in anything a UI script imports. One stray `document.querySelector` in a shared
helper adds 25 GB to every script that transitively imports it, and the error you get is a RAM
failure somewhere else entirely.

```ts
import { getDoc, getWin, getReact, getReactDOM } from "ui/lib/dom";
```

The game exposes React and ReactDOM as globals (`globalThis.React = React` in the game's
`index.tsx`), so components need no bundling. `getReact()` and `getReactDOM()` throw a clear error
if a game update stops exposing them.

## Rule 2 — never `await ns.sleep` in a resident UI script

This one kills scripts, silently, and the stack trace does not point at the cause.

Bitburner forbids concurrent `ns` calls within a single script. A resident UI script has two things
that want to run: the main loop (refreshing every couple of seconds) and DOM event handlers (a
button someone clicked). If the main loop is parked on `await ns.sleep(…)` and a handler calls any
`ns` function, that is a concurrency violation — and it does not throw catchably. **It kills the
script.**

Idle on a plain promise instead. `ns` stays idle, so a handler's synchronous `ns` calls are always
safe — JavaScript is single-threaded, so a handler cannot interleave with the loop's own
synchronous work.

```ts
import { uiDelay } from "ui/lib/dom";

while (true) {
  redraw();
  await uiDelay(2000);   // setTimeout, not ns.sleep
}
```

`uiDelay` is exactly `new Promise(r => setTimeout(r, ms))`. The same rule applies to anything a UI
script awaits: `ScriptRunner.runAndWait` polls on `ns.sleep`, so it is not safe here either.

## Building a panel

Elements are built with `h(...)` — `React.createElement` — not JSX. This repo's `tsc` pipeline does
not compile JSX, and the in-game editor does not need it.

```ts
import { getReact, h, renderPanel, uiDelay, unmountPanel } from "ui/lib/dom";

const PANEL_ID = "my-panel";

export async function main(ns: NS): Promise<void> {
  ns.atExit(() => unmountPanel(PANEL_ID));   // always

  while (true) {
    renderPanel(PANEL_ID, h("div", { style: { padding: 12 } },
      h("h2", null, "Money"),
      h("p", null, ns.formatNumber(ns.getServerMoneyAvailable("home"))),
    ));
    await uiDelay(2000);
  }
}
```

| Function | What it does |
|---|---|
| `h(type, props, ...children)` | `React.createElement` |
| `renderPanel(id, element)` | Create or reuse a mount point and render into it. Handles both React 18+ `createRoot` and the legacy `render`. |
| `mountPoint(id)` | The container element, created on demand and tagged |
| `unmountPanel(id)` | Unmount and remove one panel |
| `removeAllUi()` | Remove everything this library ever created; returns the count |
| `UI_TAG` | The attribute (`data-afaust-ui`) stamped on every node the library makes |

**Register `ns.atExit(() => unmountPanel(id))` before your loop.** Killing the script is how a user
closes your window, and without the hook the panel stays on screen with nothing driving it.

`UI_TAG` is what makes cleanup possible without a registry — `removeAllUi()` sweeps for the
attribute and removes whatever it finds, so it can clean up after a script that crashed before its
`atExit` hook ever ran.

## nav.ts — driving the game's own sidebar

Written for `ui/palette.js`, and the interesting part is why it is written the way it is.

Sidebar nav items have **no stable ids, classes, or aria labels**. Their visible text is the only
handle. Worse, items inside a collapsed accordion section are *unmounted* (`Collapse
unmountOnExit`), and the drawer re-renders every game cycle.

So nothing here caches DOM nodes — **every call re-queries**. Copy that discipline if you extend
it; a cached node is stale by the next game tick.

| Export | What it does |
|---|---|
| `listNavItems()` | Nav items currently in the DOM |
| `listAllPages()` | Every known page, mounted or not, from `PAGE_CATALOG` |
| `clickNav(label)` | Click a nav item by visible text; `false` if not found |
| `PAGE_CATALOG` | Every standard page and its accordion section |
| `SECTION_LABELS` | Headers that toggle a group rather than navigate |

`PAGE_CATALOG` exists because a collapsed section's items are not in the DOM to be listed — the
palette still offers them, and navigation reports failure if the page is genuinely unavailable
(Gang and Corporation before you have unlocked them).

Programmatic `.click()` works on hidden elements: React 17 listens at the root, so the dispatched
event bubbles from any node still in the DOM.

## Recovering from a crash

A UI script that dies without running `atExit` leaves its panel on screen with nothing driving it.
`removeAllUi()` is the way out — a two-line script, or paste it into one you already have:

```ts
import { removeAllUi } from "ui/lib/dom";
ns.tprint(`removed ${removeAllUi()} nodes`);
```

Kill the `ui/*` scripts first so the well-behaved ones clean up after themselves; this only has to
catch the stragglers. It works by attribute, not by a registry, which is exactly why it can clean up
after a script that is already gone.

## The windows built on this

See [scripts-ui.md](scripts-ui.md) — `ui/palette.js`, `factions.js`, `ui/augs.js`.

## See also

- [network.md](network.md) — the same static-analysis quirk at 2 GB scale
