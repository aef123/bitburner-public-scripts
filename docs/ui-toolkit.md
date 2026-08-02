# The in-game UI toolkit

`ui/lib/dom.ts` · `ui/lib/nav.ts`

Bitburner scripts run as ES modules inside the game's own browser realm, so a script can reach the
real DOM, mount real React components into the running game, and add windows the game never
shipped. `ui/lib/dom.ts` is the one file that touches the realm, and it exists because reaching the
realm by the obvious route costs 50 GB of script RAM.

Read this page before writing a UI script. Two of the rules below fail in ways whose symptoms do
not identify the cause.

## Rule 1: never name `window` or `document`

Bitburner's static RAM analyzer charges **25 GB for each of the identifiers `window` and
`document`** appearing anywhere in a script *or its import graph*. Two identifiers, 50 GB, before
the script does anything.

The analyzer scans identifiers, not strings. `eval("document")` reaches the same object for free:

```ts
export function getDoc(): Document {
  return eval("document") as Document;
}
```

**Take realm handles from `dom.ts`. Never write the bare identifiers `window` or `document` in a UI
script or in anything a UI script imports.** One stray `document.querySelector` in a shared helper
adds 25 GB to every script that transitively imports it, and the reported failure is a RAM failure
in a different script.

```ts
import { getDoc, getWin, getReact, getReactDOM } from "ui/lib/dom";
```

The game exposes React and ReactDOM as globals (`globalThis.React = React` in the game's
`index.tsx`), so components need no bundling. `getReact()` and `getReactDOM()` throw if a game
update stops exposing them.

## Rule 2: never `await ns.sleep` in a resident UI script

Breaking this rule kills the script silently, and the stack trace does not point at the cause.

Bitburner forbids concurrent `ns` calls within a single script. A resident UI script has two callers
competing for `ns`: the main loop, which redraws on a timer, and DOM event handlers, which fire when
a user clicks. If the main loop is parked on `await ns.sleep(…)` and a handler calls any `ns`
function, that is a concurrency violation, and the violation does not throw catchably. **It kills
the script.**

**Idle on a plain promise instead of `ns.sleep` in any script that stays resident and handles DOM
events.** `ns` then stays idle across the delay, so a handler's synchronous `ns` calls do not
overlap a pending `ns` call. JavaScript is single-threaded, so a handler cannot interleave with the
loop's own synchronous work.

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

Elements are built with `h(...)`, an alias for `React.createElement`, not with JSX. This repo's
`tsc` pipeline does not compile JSX, and the in-game editor does not require it.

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
| `renderPanel(id, element)` | Creates or reuses a mount point and renders into it. Handles both React 18+ `createRoot` and the legacy `render`. |
| `mountPoint(id)` | Returns the container element, created on demand and tagged |
| `unmountPanel(id)` | Unmounts and removes one panel |
| `removeAllUi()` | Removes every node this library created; returns the count |
| `UI_TAG` | The attribute (`data-afaust-ui`) stamped on every node the library makes |

**Register `ns.atExit(() => unmountPanel(id))` before the main loop.** Killing the script is how a
user closes the window, and without the hook the panel stays on screen with nothing driving it.

`UI_TAG` makes cleanup possible without a registry. `removeAllUi()` sweeps for the attribute and
removes whatever it finds, so it cleans up after a script that crashed before its `atExit` hook ever
ran.

## nav.ts: driving the game's own sidebar

`nav.ts` was written for `ui/palette.js`. Its structure follows from two constraints in the game's
own sidebar.

Sidebar nav items have **no stable ids, classes, or aria labels**. Their visible text is the only
handle. Items inside a collapsed accordion section are *unmounted* (`Collapse unmountOnExit`), and
the drawer re-renders every game cycle.

Nothing here caches DOM nodes. **Every call re-queries.** Re-query on every call in any extension to
this module. A cached node is stale by the next game tick.

| Export | What it does |
|---|---|
| `listNavItems()` | Returns the nav items currently in the DOM |
| `listAllPages()` | Returns every known page, mounted or not, from `PAGE_CATALOG` |
| `clickNav(label)` | Clicks a nav item by visible text; returns `false` if not found |
| `PAGE_CATALOG` | Every standard page and its accordion section |
| `SECTION_LABELS` | Headers that toggle a group rather than navigate |

`PAGE_CATALOG` exists because a collapsed section's items are not in the DOM to be listed. The
palette still offers those pages, and navigation reports failure when the page is unavailable (Gang
and Corporation before they are unlocked).

Programmatic `.click()` works on hidden elements: React 17 listens at the root, so the dispatched
event bubbles from any node still in the DOM.

## Recovering from a crash

A UI script that dies without running `atExit` leaves its panel on screen with nothing driving it.
`removeAllUi()` removes it. Run it as a two-line script, or paste it into an existing one:

```ts
import { removeAllUi } from "ui/lib/dom";
ns.tprint(`removed ${removeAllUi()} nodes`);
```

Kill the `ui/*` scripts first. Scripts with a working `atExit` hook then unmount their own panels,
leaving `removeAllUi()` only the stragglers. It works by attribute, not by a registry, so it also
cleans up after a script that is already gone.

## The windows built on this

See [scripts-ui.md](scripts-ui.md) for `ui/palette.js`, `factions.js`, and `ui/augs.js`.

## See also

- [network.md](network.md): the same static-analysis behaviour at 2 GB scale
