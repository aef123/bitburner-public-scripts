# UI Modernization — Scripts Only: Implementation Plan

Date: 2026-07-06

## Goal

Deliver as much of the approved UI redesign (see
`Bitburner interface redesign/design_handoff_bitburner_ui/README.md`) as possible **purely
from in-game scripts** — no game-source modifications. Everything ships from `src/ui/` in
this repo, deploys through the normal tsc → filesync pipeline into an in-game `ui/` folder,
and is fully reversible via `ui/reset.js`.

Capability baseline: `UIUpdate.md`. Scripts share the game's browser realm — `ns.ui.*` is
all 0 GB, and `React` / `ReactDOM` / `window` / `document` are live globals. The `window`/
`document` identifiers cost 25 GB each in static RAM analysis, so all realm access goes
through `eval("document")`-style indirection in one shared library.

## Architecture

```
src/ui/
  lib/dom.ts      realm access (eval-based, RAM-free), style injection, React panel mounting
  lib/theme.ts    design tokens from the handoff → ns.ui theme mapping + injected CSS
  apply.ts        one-shot: backup current theme → apply tokens/fonts/CSS → launch HUD
  reset.ts        one-shot: kill ui scripts, remove CSS/panels, restore backed-up theme
  hud.ts          resident: docked HUD panel (money + rate, HP, skills, current city)
  (later phases)  active-scripts.ts, dashboard.ts, tails.ts, palette.ts, world.ts
```

Rules:
- Every DOM/React touch goes through `lib/dom.ts` (one place to fix if the game changes).
- Everything is **idempotent** (re-running replaces, never duplicates) and **reversible**
  (`reset.js` returns the game to its pre-apply state, including the player's own prior
  theme, which is backed up to `ui/theme-backup.txt` on first apply).
- Resident scripts clean up after themselves via `ns.atExit` — killing them from the game's
  process list also unmounts their DOM.
- The sanctioned API is preferred wherever it covers the need; raw DOM/CSS is used only
  beyond that, kept conservative, and documented as best-effort per game version.

## The shadow-UI pattern

The original plan under-reached: it treated "can't restyle the game's page" as the ceiling.
The stronger tactic is **hide the original, rebuild it, and keep the hidden original
authoritative**. Three tiers, in order of robustness:

1. **Rebuild on the API (most robust).** For any screen whose data AND actions exist in
   `ns` — factions/augments (`ns.singularity.getFactionRep`, `purchaseAugmentation`,
   `workForFaction`…), gang (`ns.gang.*`), travel (`travelToCity`, `goToLocation`) — a
   replacement page needs no DOM scraping at all. The DOM's only job is hosting our panel
   and hiding the stock content. The `ns` API is versioned and stable; this tier is LESS
   brittle than CSS restyling, not more.
2. **Drive the hidden original.** Where no API exists (page navigation, badges), hide the
   element with CSS but leave it in the DOM and `.click()` its items programmatically;
   scrape its state (active page, badge counts) with a MutationObserver. The game keeps
   full control of behavior; we only re-skin.
3. **Proxy interactive internals (riskiest).** The terminal input has a stable
   `#terminal-input` id; the React-controlled-input native-setter trick + dispatched Enter
   lets a custom panel submit commands, and observing the output list enables command-block
   presentation. Powerful, but it races the game's renderer — experimental tier.

Safety rules that make hiding acceptable:
- **Never remove game DOM — only hide it**, via one flag-gated injected stylesheet.
- **Self-healing:** any script that hides something unhides it in `ns.atExit`; if a nav
  driver can't find its selectors after a game update, it refuses to hide and logs.
- **The terminal is never hidden or proxied away** — `run ui/reset.js` must always be
  typeable. Reset removes every hide-rule, panel, and style in one sweep.

## Feasibility matrix (approved mockups, revised)

| Mockup | Script-only? | Approach |
| --- | --- | --- |
| Design tokens + two-font system | **YES** (shipped) | `ns.ui.setTheme`/`setStyles` + injected CSS; IBM Plex Sans on chrome only. |
| 1A shell — icon rail | **YES (tier 2)** | CSS-hide the MUI drawer; render a custom 60px rail; navigation clicks the hidden drawer items; active page + badges scraped from the hidden drawer via MutationObserver. Falls back to unhidden drawer if selectors break. |
| 1A shell — top bar | **YES (constructed)** | Custom bar: page name from the nav observer, money/HP from `ns.getPlayer()`, ⌘K field. Not a restyle of an existing bar (there isn't one) — pure addition. |
| 1A shell — docked HUD | **YES** (shipped) | `ui/hud.js`; add current-action card via `singularity.getCurrentWork()`. |
| ⌘K palette | **YES (tier 2)** | Overlay + `document` keydown; navigation shares the same nav-driver module as the rail — one brittle surface, not two. |
| 1A Factions / 1B Augmentations | **YES (tier 1)** | Full replacement page in our shell: rep/favor/augment data and purchase/work actions all via `ns.singularity` (SF-4). Purchase queue = `purchaseAugmentation` (queues exactly like the UI). Stock page hidden only while our shell is active. |
| 1C Gang | **YES (tier 1)** | Full replacement: `ns.gang` covers the member table, task dropdowns, ascension, equipment — every mockup action is an API call. |
| 1F Active Scripts | **YES (tier 1)** | Pure `ns.ps`/`getRunningScript` fleet walk; network RAM stacked bar; kill/logs buttons via `ns.kill`/`ns.ui.openTail`. |
| 2A Terminal | **PARTIAL (tier 3)** | History panel (observe commands, pin to file, re-run via native-setter + Enter) and right target panel: solid. Command-block styling: CSS on the stable `#terminal` list gets most of the look. Full custom output renderer: experimental — stock terminal always remains reachable. |
| 2B Dashboard | **YES (tier 1)** | Widget grid page in our shell; layouts persisted to a file. |
| 2C Script editor | **PARTIAL** | If the game exposes `window.monaco` (verify at runtime): `defineTheme` + Monaco's built-in quick-open/command palette get the visual refresh. The full explorer/tab shell stays source-mod. You author in VS Code anyway. |
| 3A World / 3B City | **YES (tier 1)** | Replacement pages: city nodes/stations from known data only, travel via `travelToCity`, location entry via `goToLocation` (both SF-4). |
| 3D/4A Ops workspace | **PARTIAL↑** | Tiling of OUR replacement pages + tail windows (`ns.ui.moveTail/resizeTail`): yes. Tiling real game pages (two live game screens at once): still source-mod — the game renders one route. |

Still **source-mod only**: full terminal output renderer (2A core), Monaco explorer/tab
shell (2C), tiling of native game pages. Everything else is now reachable.

## What ships in which phase (revised)

1. **Foundation (shipped):** `lib/dom.ts`, `lib/theme.ts`, `apply.js`, `reset.js`, `hud.js`.
2. **Shell:** `lib/nav.ts` (hidden-drawer driver: find/click/observe — THE tier-2 module,
   one place to fix on game updates), `shell.js` (icon rail + top bar + page-overlay host
   with a page registry), ⌘K palette. Drawer hiding is flag-gated and self-healing.
3. **Replacement pages (tier 1, most robust):** `pages/active-scripts`, `pages/dashboard`,
   `pages/factions`, `pages/augments`, `pages/gang` — registered into the shell; each also
   runnable standalone as a floating panel. Singularity pages feature-detect SF-4 and note
   that their RAM cost scales with SF-4 level.
4. **World/City pages + workspace:** `pages/world`, `pages/city`; `tails.js` grid manager;
   workspace presets tiling our pages + tails.
5. **Terminal (tier 3, experimental, flag-gated):** history/pin panel, target panel,
   command-block CSS. Monaco theming if `window.monaco` is reachable.

## Risks / constraints

- **Injected CSS and any DOM selector is version-brittle.** All of it is isolated in
  `lib/dom.ts` + `lib/theme.ts`, tagged with `data-afaust-ui` ids, and removable.
- **Google Fonts need network access.** The CSS `@import` degrades silently to current
  fonts offline.
- `setStyles({fontFamily})` is global — the safe global face is the mono (JetBrains Mono);
  the proportional face is applied only to chrome selectors via CSS.
- `renderPage` content is discarded on navigation — used for nothing load-bearing.
- Resident panels must survive save/reload: they don't (scripts restart on load), so `apply`
  is safe to re-run any time; add it to your startup alias if wanted (bootstrap integration
  deliberately not included — UI is opt-in).

## Reset / unload contract (`ui/reset.js`)

1. Kill every running `ui/*` script (except itself).
2. Unmount all `data-afaust-ui` panels and remove all injected `<style>` tags.
3. Restore the theme + styles captured in `ui/theme-backup.txt` (the player's ACTUAL prior
   settings, not the game defaults); fall back to `ns.ui.resetTheme()`/`resetStyles()` if
   the backup is missing; delete the backup so the next apply re-captures fresh.
