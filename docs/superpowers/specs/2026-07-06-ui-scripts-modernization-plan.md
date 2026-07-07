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

## SCOPE DECISION (2026-07-06, after field use)

The replacement-page layer was scaled back to the **sweet spot**: cosmetics +
additive dashboards only. Stock sidebar navigation is never intercepted; the
custom pages (Dashboard, Active Scripts, Factions) are auxiliary dashboards
opened via rail icons or UI-tagged Ctrl+K entries. Rationale: the game's
single router doesn't know about overlays, so every game↔overlay interaction
(focus screens, drawer geometry, event ordering) needed a bespoke patch — a
divergent maintenance treadmill, on top of feature-parity gaps against years
of stock-page functionality (e.g. faction work assignment). A genuinely
integrated overhaul belongs in a source fork (the handoff's original target).
The shadow-UI analysis below is retained for reference.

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
- **Self-healing:** any script that hides something registers the `ns.atExit` un-hide
  BEFORE injecting the hide rule (atExit only fires on kill paths — an exception between
  inject and register would strand a hidden drawer); if a nav driver can't find its
  targets after a game update, it refuses to hide and logs. Refuse-to-hide is the PRIMARY
  path, not a safety net.
- **The terminal is never hidden or proxied away** — `run ui/reset.js` must always be
  typeable. Reset removes every hide-rule, panel, and style in one sweep.
- **Never inject nodes INSIDE React-controlled containers** (e.g. the GameRoot flex row) —
  React reconciliation can throw or misplace children it didn't create. Custom UI mounts
  on `document.body` as `position:fixed` overlays only, which means it OCCLUDES rather
  than reflows: overlays must either be transient (pages open/close) or narrow (HUD).
- **z-index discipline:** game dialogs sit at ~1300, snackbars 1400, tooltips 1500, some
  popovers 20000+. Persistent panels use **1290** (above content/drawer at 1200, below
  dialogs) so a HUD can never cover a confirmation modal.

## Skeptic-review outcomes (2026-07-06, verified against the game source)

An adversarial review checked every assumption against `c:\git\bitburner` (React 17.0.2,
MUI 5). Confirmed: the `eval("document")` RAM dodge (the analyzer only visits identifier
AST nodes — `RamCalculations.ts:185-192,407-411`), React/ReactDOM globals + legacy
`ReactDOM.render` (game calls it itself, `index.tsx:15-17`), hook state persisting across
external re-renders, MUI utility classes stable in production, `rep` is a real theme key,
no CSP blocks Google Fonts, `purchaseAugmentation` queues exactly like the UI, and hidden
drawer items still navigate via programmatic `.click()`. Corrections folded into this plan:

1. **No resident shell — ever.** Singularity RAM is ×16 at SF4 level 1, ×4 at level 2
   (`RamCostGenerator.ts:82-94`); `goToLocation` alone is 80 GB at L1. Replacement pages
   are ON-DEMAND scripts that render, interact, and `ns.exit` on close — never one
   always-on script importing every singularity function while competing with the batcher
   fleet for home RAM.
2. **World/City demoted from tier 1.** `ns.singularity.goToLocation` navigates the REAL
   game route (`Singularity.ts:226-231`) — using it from a custom page yanks the player to
   the stock Location screen. Custom world/city pages are read-only + travel; "enter
   location" hands off to the stock page by design.
3. **Icon rail, revised approach:** the game's sidebar ALREADY collapses to icon-only via
   its built-in toggle. Primary plan is now **collapse + CSS reskin** (stable
   `.MuiDrawer-paper` / `.MuiListItem-root` selectors) — native navigation, no hiding, no
   click-driving. Hide-and-rebuild is the fallback, not the default.
4. **Nav driver reality (for ⌘K):** there are no stable ids/aria labels on nav items —
   matching is by inner text (`SidebarItem.tsx:44`), items inside a collapsed accordion
   section are UNMOUNTED (`Collapse unmountOnExit`, `SidebarAccordion.tsx:81`), and the
   drawer re-renders every game cycle (`useCycleRerender`) so observers must debounce and
   never cache nodes.
5. **Terminal history is not readable** — it lives in the Terminal singleton with no `ns`
   accessor. The history panel builds its own record by observing `#terminal` output.
6. **Reload asymmetry, documented loudly:** theme + fontFamily persist in the save;
   injected CSS, fonts, and panels do NOT. After any reload the UI is visibly
   half-applied until `ui/apply.js` is re-run. Mitigation: keep `apply` idempotent (it
   is), surface the state (HUD absence = needs re-apply), consider an alias.
7. **React 19 is on the maintainers' roadmap** (`index.tsx:24` TODO) — `ReactDOM.render`
   will break. `lib/dom.ts` feature-detects `createRoot` now so migration is one file.
8. **Tier-1 grading corrected:** "rebuild on the API" is the most STABLE option only for
   screens the API fully covers (gang, active scripts, factions/augments minus
   navigation); it is not universally cheaper (SF4 RAM) nor sufficient (route-coupled
   actions).

## Feasibility matrix (approved mockups, revised)

| Mockup | Script-only? | Approach |
| --- | --- | --- |
| Design tokens + two-font system | **YES** (shipped) | `ns.ui.setTheme`/`setStyles` + injected CSS; IBM Plex Sans on chrome only. |
| 1A shell — icon rail | **YES (collapse + reskin)** | Use the sidebar's BUILT-IN icon-only collapse, then reskin it via stable MUI classes (`.MuiDrawer-paper`, `.MuiListItem-root`): native navigation, nothing hidden, no click-driving. Hide-and-rebuild (tier 2) is the fallback only. |
| 1A shell — top bar | **YES (constructed)** | Custom bar: page name from the nav observer, money/HP from `ns.getPlayer()`, ⌘K field. Not a restyle of an existing bar (there isn't one) — pure addition. |
| 1A shell — docked HUD | **YES** (shipped) | `ui/hud.js`; add current-action card via `singularity.getCurrentWork()`. |
| ⌘K palette | **YES (tier 2, brittle)** | Overlay + `document` keydown; navigation clicks nav items matched by INNER TEXT (no stable ids exist), tolerating unmounted accordion sections and per-cycle re-renders. All in one `lib/nav.ts`. |
| 1A Factions / 1B Augmentations | **YES (tier 1)** | Full replacement page in our shell: rep/favor/augment data and purchase/work actions all via `ns.singularity` (SF-4). Purchase queue = `purchaseAugmentation` (queues exactly like the UI). Stock page hidden only while our shell is active. |
| 1C Gang | **YES (tier 1)** | Full replacement: `ns.gang` covers the member table, task dropdowns, ascension, equipment — every mockup action is an API call. |
| 1F Active Scripts | **YES (tier 1)** | Pure `ns.ps`/`getRunningScript` fleet walk; network RAM stacked bar; kill/logs buttons via `ns.kill`/`ns.ui.openTail`. |
| 2A Terminal | **PARTIAL (tier 3)** | History panel builds its OWN history by observing `#terminal` (game history is not script-readable); re-run via native-setter + dispatched Enter on `#terminal-input` (verified controlled input). Command-block styling: CSS on `#terminal`. Full custom output renderer: experimental — stock terminal always remains reachable. |
| 2B Dashboard | **YES (tier 1)** | Widget grid page in our shell; layouts persisted to a file. |
| 2C Script editor | **PARTIAL** | If the game exposes `window.monaco` (verify at runtime): `defineTheme` + Monaco's built-in quick-open/command palette get the visual refresh. The full explorer/tab shell stays source-mod. You author in VS Code anyway. |
| 3A World / 3B City | **PARTIAL (demoted)** | Replacement pages: city nodes/stations from known data only, travel via `travelToCity`. "Enter location" hands off to the STOCK page — `goToLocation` navigates the real game route, so a fully-custom location flow is impossible script-side. |
| 3D/4A Ops workspace | **PARTIAL↑** | Tiling of OUR replacement pages + tail windows (`ns.ui.moveTail/resizeTail`): yes. Tiling real game pages (two live game screens at once): still source-mod — the game renders one route. |

Still **source-mod only**: full terminal output renderer (2A core), Monaco explorer/tab
shell (2C), tiling of native game pages. Everything else is now reachable.

## What ships in which phase (revised after review)

1. **Foundation (SHIPPED):** `lib/dom.ts`, `lib/theme.ts`, `apply.js`, `reset.js`, `hud.js`.
2. **Rail + palette (SHIPPED):** rail = CSS reskin of the real drawer into a 64px icon rail
   (`railCss`, flag `--rail`, navigation untouched); `lib/nav.ts` text-matching click
   driver + `palette.js` (Ctrl+K/⌘K, resident but zero-singularity so RAM-cheap). Top bar
   folded into the HUD rather than a separate overlay band (fixed overlays don't reflow
   the game — keep them narrow).
3. **Replacement pages as ON-DEMAND scripts (SHIPPED: active-scripts, dashboard,
   factions+augments):** run → render overlay → interact → ✕ exits the script.
   `pages/active-scripts.js` and `pages/dashboard.js` are singularity-free (cheap to keep
   open); `pages/factions.js` (combines mockups 1A+1B: rep bars toward next unlock, favor,
   purchasable pills, per-augment ✓/✗ price+rep with Queue = `purchaseAugmentation`) is
   SF-4-gated and pays the ×16/×4/×1 singularity RAM only while open. REMAINING:
   `pages/gang.js`.
4. **World/City pages + workspace:** `tails.js` grid manager SHIPPED (grids tails of named
   or all non-worker home scripts via the 0 GB ns.ui window API). REMAINING:
   `pages/world.js`, `pages/city.js` (travel via API, location entry hands off to stock
   page), workspace presets.
5. **Terminal (tier 3, experimental, flag-gated) — REMAINING:** observed history/pin panel,
   target panel, command-block CSS. Monaco theming if `window.monaco` is reachable (verify
   at runtime).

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
