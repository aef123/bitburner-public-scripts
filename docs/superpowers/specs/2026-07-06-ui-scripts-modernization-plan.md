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

## Feasibility matrix (approved mockups)

| Mockup | Script-only? | Approach / Alternative |
| --- | --- | --- |
| Design tokens + two-font system | **YES** | `ns.ui.setTheme` (41 keys) + `setStyles` (global mono font) + injected CSS: Google-Fonts import, IBM Plex Sans on buttons/tabs/chrome only (a global proportional font would deface the terminal). |
| 1A shell — icon rail | **PARTIAL** | No API to replace the nav. CSS can slim the drawer and the game already has a collapse option. Full icon rail = source mod. Alternative: collapsed drawer + ⌘K palette (below) covers the same "chrome shrinks" goal. |
| 1A shell — top bar | **NO** (as specced) | Breadcrumb/topbar is internal layout. Alternative: HUD panel carries money/HP; skip breadcrumbs. |
| 1A shell — docked HUD | **YES** | Custom fixed-position React panel (`hud.js`), polls `ns.getPlayer()`; money rate from samples; optional CSS hide of the stock overview. |
| ⌘K palette | **PARTIAL (brittle)** | Custom overlay + `document` keydown listener is easy; *navigation* requires clicking the game's nav DOM nodes (no `ns` API for page routing) — selector-based, breaks on game updates. Ship as best-effort, feature-flagged. |
| 1A Factions / 1B Augmentations | **PARTIAL** | Can't restyle the real pages surgically. Alternative: read-only faction/augment dashboards in custom panels using `ns.singularity` data (SF-4 present); real pages get token-level restyle only. |
| 1C Gang | **PARTIAL** | Same story: custom gang dashboard panel from `ns.gang` data; real page keeps stock layout. |
| 1F Active Scripts | **YES** | Fully rebuildable as a custom panel from `ns.ps`/`getRunningScript` across the fleet — network RAM stacked bar, per-server groups, income/s. |
| 2A Terminal | **NO** (core) | Command blocks/history panel mean rewriting terminal internals — DOM surgery would fight the game's renderer on every keystroke. Alternatives: CSS polish (fonts, spacing); `ns.ui.clearTerminal`/aliases; right-side "target panel" as a custom panel showing the connected server's known stats. Full version = source mod. |
| 2B Dashboard | **YES** | Custom full-viewport panel (or `renderPage`) with widget grid from `ns` data. Layout persisted to a text file. `renderPage` is wiped on any navigation, so a floating panel/tail is the durable form. |
| 2C Script editor | **NO** | Monaco instance/config is internal; no API surface. Alternative: none worth shipping script-side; author in VS Code (this repo already does). |
| 3A World / 3B City | **PARTIAL** | Can't replace the real pages, but a custom "world panel" with city cards, known-faction info, and `ns.singularity.travelToCity` buttons reproduces the function. Honors the no-undiscovered-info rule by only rendering data `ns` exposes. |
| 3D/4A Ops workspace | **PARTIAL** | True tiling of game pages = source mod. Alternative that lands most of the value: a **tail-window manager** (`tails.js`) that grids/snaps script tail windows via `ns.ui.moveTail/resizeTail` — presets like "hacking" (batch-manager tail + HUD + active-scripts panel). |

## What ships in which phase

1. **Foundation (this change):** `lib/dom.ts`, `lib/theme.ts`, `apply.js`, `reset.js`,
   `hud.js`. Tokens, fonts, CSS polish, HUD, full unload path.
2. **Panels:** `active-scripts.js` (1F), `dashboard.js` (2B), `tails.js` (workspace-lite).
3. **Singularity panels:** factions/augments and gang dashboards; world/travel panel.
4. **Best-effort extras (feature-flagged):** ⌘K palette with DOM-click navigation; terminal
   target panel.

Flagged as **source-mod only** (not attempted script-side): terminal command blocks (2A
core), editor shell (2C), real icon rail / top bar, true page tiling. If those become
must-haves, the alternative is reviving a game fork — the handoff doc as written targets
that route.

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
