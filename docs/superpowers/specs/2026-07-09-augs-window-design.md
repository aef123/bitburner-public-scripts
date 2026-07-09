# Augmentation Purchasing Window (user-space) — Design

**Date:** 2026-07-09
**Mockup:** `Bitburner interface redesign/design_handoff_bitburner_ui/Augmentations.png` (badge 10a — filter bar + readiness-sorted table)

## Goal

A user-space script — `run ui/augs.js`, no game source changes — that pops an in-game
window listing every augmentation not yet installed or queued, one row per augment,
sorted by how close you are to buying it, with one-click purchasing.

## Decisions (locked with user)

- **Lifecycle:** window appears immediately on run; the close button, Esc, or killing
  the script removes it. No hotkey, not resident-hidden.
- **Styling:** colors come from the player's current game theme (`ns.ui.getTheme()`),
  not the mock's hardcoded palette. Theme roles map to the mock's semantic colors:
  interactive/rep → `info` (cyan-ish), money → `money`, success/ready → `success`,
  danger/short → `error`, headings → `primary`, captions → `secondary`/`secondarydark`.
  Mono font from `ns.ui.getStyles().fontFamily`.
- **Scope (all in v1):** faction-scope tabs, effect filter chips, purchasable-only
  toggle, rep ETA.
- **Buying:** immediate — Queue click calls `ns.singularity.purchaseAugmentation`
  right then (the game queues it for install). No local cart.

## Approach

Singularity polling in one script following the `ui/palette.ts` pattern:

- DOM/React access exclusively through `ui/lib/dom.ts` (`getDoc`, `h`, `renderPanel`,
  `unmountPanel`, `uiDelay`) — the eval RAM-dodge stays in that one file. Components
  are built with `h(...)`; no JSX (tsc-only pipeline).
- Data from `ns.singularity.*`. Requires SF-4, same probe-and-abort as `aug-grind.ts`
  (`try { ns.singularity.getOwnedAugmentations() } catch { error + return }`).
  Approx. base RAM: `getOwnedAugmentations` 5 + `getAugmentationsFromFaction` 5 +
  `getAugmentationPrice` 2.5 + `getAugmentationRepReq` 2.5 + `getAugmentationStats` 5 +
  `getAugmentationPrereq` 5 + `getFactionRep` 2.5 + `checkFactionInvitations` 5 +
  `joinFaction` 3 + `purchaseAugmentation` 5 ≈ 40.5 GB base, scaled by the SF-4 level
  multiplier (×1 at 4.3). Faction list enumerated from `ns.enums.FactionName` (0 GB).

Rejected alternatives: React-fiber scraping of the game's internal state (0 GB but
fragile and exploit-adjacent — the repo's eval dodge deliberately stops at
`window`/`document`); bundling static aug metadata (goes stale with game versions,
prices/rep must be polled anyway).

## Architecture

**File:** `src/ui/augs.ts`. Imports only `NetScriptDefinitions` and `ui/lib/dom`
(non-index paths, per build constraints).

**Main loop:** `while (true) { render(snapshot(ns)); await uiDelay(2000); }` — a plain
promise, never `ns.sleep`, so DOM click handlers can make synchronous ns calls without
tripping the game's no-concurrent-ns-calls rule (palette.ts precedent, documented in
`ui/lib/dom.ts`).

**Rendering:** every tick calls `renderPanel(PANEL_ID, h(AugsWindow, { snap, skin,
onQueue, onJoin, onClose }))`. Re-rendering the same component type preserves React
state, so filter/sort selections live in `useState` inside `AugsWindow` and survive
data refreshes.

**Cleanup:** `ns.atExit` unmounts the panel and removes the Esc key listener,
registered before anything is created. The panel container carries `UI_TAG`, so
`ui/reset.js` can sweep it.

### Snapshot (pure data, rebuilt each tick)

For every faction in `ns.enums.FactionName`, collect its augmentations; drop anything
in `getOwnedAugmentations(true)` (installed *and* queued) EXCEPT NeuroFlux Governor,
which is repeatable and therefore always listed (price/repReq already reflect the
next level). Per remaining aug:

- `name`, `price` (current, post-inflation), `repReq`, `stats` summary line generated
  from `getAugmentationStats` (only multipliers ≠ 1, formatted "+40% hack exp · +25%
  hack money").
- `categories` for the chips: +HACK (hack skill/speed/chance/grow/money mults),
  +HACK XP, +STR/DEF, +DEX/AGI, +COMBAT XP, +CHA (skill or exp), FACTION REP,
  COMPANY REP (work money counts here), HACKNET, CRIME, UTILITY (no multiplier ≠ 1 —
  e.g. CashRoot Starter Kit). An aug can carry several categories.
- `sources`: selling factions partitioned into joined (`ns.getPlayer().factions`),
  invited (`checkFactionInvitations`), locked (the rest). `bestSource` = joined
  faction with highest `getFactionRep`, else any invited faction, else locked.
- `prereqOk`: every `getAugmentationPrereq` entry present in owned-or-queued.
- `status` (order is also the sort order):
  1. `ready` — joined source with rep ≥ repReq, cash ≥ price, prereqs met
  2. `rep-short` — joined source, rep < repReq (tie-break: highest rep/repReq fraction)
  3. `cash-short` — rep met but money < price (tie-break: smallest shortfall)
  4. `prereq` — rep+cash fine but prerequisite aug not owned/queued
  5. `join-first` — best source is only invited
  6. `locked` — no joined or invited source (row dimmed)

Snapshot also carries: total count, faction count, ready count, player money, and
per-faction rep-rate for ETA.

### Rep ETA

Module-level history: last ~5 ticks of `(timestamp, rep)` per joined faction.
Rate = smoothed Δrep/Δt. A rep-short row whose best source has rate > 0 shows
"12.3k short · ~22m"; rate ≤ 0 shows just the shortfall. History keyed by faction
name; cleared entries expire naturally as factions stop appearing.

## UI

Fixed overlay: 92% width, max 1280px, max-height 88vh, centered, z-index 1290 (below
game dialogs at 1300), backdrop `rgba(0,0,0,0.5)`. Backdrop clicks do nothing
(mis-click safety); Esc and the ✕ button set a close flag that the main loop checks
each tick and exits on (cleanup then runs via `ns.atExit`).

Top to bottom, matching the mock:

1. **Header:** "Augmentations — not yet installed" · "N across M factions" ·
   "K ready to buy" (success color) · "cash $X" (money color, live).
2. **Filter bar:** tabs [All factions | Joined + Invited | Joined only] (default
   Joined + Invited) · "Purchasable now only" toggle · "Group by faction" toggle
   (groups visible rows under their best-source faction, groups ranked by their
   closest-to-ready row) · sort dropdown right-aligned
   (closest to ready [default] / price / rep required / name).
3. **Effect chips:** one per category with the count of *currently visible* augs in
   it; multi-select OR filter; "clear ×" appears when any are active.
4. **Table** (CSS grid, 5 columns): AUGMENTATION (name + muted effects line) ·
   BEST SOURCE (faction name, "· also N others" muted, INVITED/LOCKED tag when
   applicable) · REPUTATION (current/required mono + 5px progress bar; ✓ when met;
   shortfall + ETA when not; "no invitation yet" for locked) · PRICE (money color) ·
   STATUS (Queue button when ready; "rep short" / "$X short" / "needs <aug>" /
   Join button / "locked" otherwise).
5. **Footer:** one muted line explaining the sort order.

Empty state: "Nothing matches these filters." row. All numbers via `ns.format.number`
/ `ns.format.percent`.

## Actions

- **Queue:** `purchaseAugmentation(bestSource, name)` in the click handler, then an
  immediate re-snapshot + render (shows the ×1.9 price inflation on remaining rows;
  the bought aug disappears since owned(true) includes queued). On `false` return,
  the row shows an inline error-colored note ("purchase failed") until the next tick.
- **Join:** `joinFaction(faction)` for invited sources, immediate re-snapshot; the
  row's status recomputes (usually to rep-short with a fresh 0-rep bar).

## Error handling

- No SF-4 → single ERROR print and exit before any UI mounts.
- A Singularity call throwing mid-loop (edge: aug/faction renamed by game update) →
  catch per-aug, skip that aug, `console.warn`.
- Game dialogs stay usable (z-index) and the game keeps running behind the overlay.

## Testing

`npm run build` (tsc) must pass. Behavior verification is manual in-game: open,
filter, sort, queue a cheap aug, join an invited faction, Esc-close, `ui/reset.js`
sweep. No automated harness exists for in-game DOM scripts in this repo.

## Out of scope

Dragging/resizing the window, hotkey toggle, install-queue cart with multiplier
preview (mock 1B), persistence of filter choices across runs. (NeuroFlux Governor
and group-by-faction were originally out of scope; added 2026-07-09 by request.)
