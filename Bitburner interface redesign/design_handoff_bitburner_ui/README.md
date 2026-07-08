# Handoff: Bitburner UI Modernization

## Overview

A visual + information-design refresh of Bitburner's interface. **This is a UI-only project.** It re-presents existing game data and existing game actions in a clearer, more modern shell. It must NOT:

- Change any gameplay, formulas, timing, or balance
- Add or remove any player capability
- Add, change, or remove anything in the Netscript (`ns`) API
- Surface information the player would not already have at that moment (e.g. server details the player hasn't discovered via `scan-analyze`/`analyze` stay hidden; discovery mechanics are sacred)

Everything below is a re-skin / re-layout of data and actions the current UI already exposes. Where a mock shows a derived number (e.g. "212k rep to QLink"), it is computed client-side from state the UI already has (faction rep + augmentation rep requirements). Where a mock shows a button (e.g. terminal "quick actions"), it merely executes the same command the player could type.

Target codebase: https://github.com/bitburner-official/bitburner-src — React + TypeScript + Material UI, with Monaco already embedded for the script editor. Implement using the codebase's existing patterns (MUI theming, existing routers/contexts). The game's theme system (Options → Theme) should drive the new palette so user themes keep working.

## About the Design Files

`design_reference/Bitburner Redesign.dc.html` is a **design reference created in HTML** (open it in a browser; keep `support.js` next to it; requires internet for Google Fonts). It is a pan/zoomable canvas of mockups, not production code. **Recreate the designs in the Bitburner codebase's React/MUI environment** — do not copy the HTML.

Each mockup has an ID badge. The player-approved set to implement is:
**1A, 1B, 1C, 1F, 2A, 2B, 2C, 3A, 3B, 3D, 4A.**
Ignore 1D, 1E (superseded by 2A / 3B), 3C (optional theme experiment), and **4C entirely** (it proposed new `ns` API — out of scope per the constraints).

## Fidelity

**High-fidelity.** Colors, typography, spacing, and component treatments in the mocks are intentional. Match them closely, but express them as MUI theme tokens so they respect the game's user-configurable theme system.

## The Synthesized Vision

One cohesive shell, five principles:

1. **Two-font system.** A proportional UI face (IBM Plex Sans) for labels, buttons, prose; monospace (JetBrains Mono) reserved for numbers, code, server names, and terminal content. This single change does most of the "modern" work while keeping the hacker DNA.
2. **Color = meaning, never decoration.** Money is always gold, rep/interactive is cyan, gains/success green, danger/cost red, gang/crime violet, charisma pink. Neutral text in slate tones. No gradients except tiny functional ones on progress bars.
3. **Goals, not counters.** Every raw number gains context: rep renders as a progress bar toward the *next affordable augmentation*; money shows rate; RAM shows used/total bars. If the player can ask "how close am I?", the UI answers inline.
4. **Chrome shrinks, content breathes.** The tall sidebar becomes a 60px icon rail. A ⌘K command palette (pure navigation — jumps to existing pages) replaces hunting through the nav. The Overview widget becomes a structured, docked HUD column.
5. **Screens compose.** A tiling "ops workspace" lets players place *existing* screens side-by-side (terminal + active scripts + gang). This is a layout container around existing React page components — no new functionality.

### Application shell (from 1A)

- **Icon rail**, 60px wide, `#0c1016`, right border `#1a232e`. Grouped by hairline dividers (Hacking / Character / World / misc), matching the current nav's grouping. Active item: 36px rounded square, bg `#152430`, icon `#4cc9e8`, 2px inset left indicator. Badges (e.g. "2" on Create Program) as 14px red (`#ee7272`) dots. Tooltip flyout labels on hover. Keep the existing pages/routes exactly.
- **Top bar**, 52px, bg `#0b0f15`, bottom border `#1a232e`: breadcrumb (`Character / Factions` — 12.5px, section in `#7d8fa1`, page in `#dbe7f0` semibold), centered ⌘K search field (340px, bg `#0e141b`, border `#22303e`, radius 8px, placeholder "Jump to anything…", kbd chip "⌘K"), right-aligned money (`JetBrains Mono` 13px, `#e6c069`) and HP pill (green `#59e0a5` on `#10231b`, border `#1c3a2c`, radius 20px).
- **⌘K palette**: fuzzy-search over page names and (on the terminal) commands/servers already known. Selecting navigates. Nothing else.
- **Docked HUD** (right column, 272px, bg `#0c1118`, left border `#1a232e`) replacing the floating Overview: money with sparkline + $/s; skill rows (label, mono value, 4px progress bar of current level's exp — data the game already tracks); charisma bar pink `#f2a3c0`; current action card (border `#1f4451`) with conic-gradient progress ring, action name, location + time left, "Focus →" link; Save / Soft reset buttons pinned to bottom. Collapsible to keep the current floating-widget option for small windows.

### Screens

#### Factions (1A)
- **Your Gang hero card**: gradient `linear-gradient(135deg,#101823,#0d131b)`, border `#223140`, radius 12px, padding 18/20. Contents: "YOUR GANG" eyebrow (9.5px mono, violet `#9d8cff`, letter-spacing .14em), gang name 19px/700, member + augment count subline, vertical divider, Income ($/s in gold), Respect (+/s in green), Territory bar (6px, violet→cyan fill), "Manage gang" primary button (cyan bg `#4cc9e8`, dark text `#06131a`, radius 8px, height 34px).
- **Faction rows**: cards bg `#0e141b`, border `#22303e`, radius 10px, padding 13/16, 8px gap. Row = name + category tag chip (HACK cyan / CORP gold / ENDGAME red — 8.5px mono, letter-spacing .1em, bordered) + current work subline; center: rep progress bar (5px, cyan) labeled `<current rep>` left and `<delta> to <next augmentation name>` right (computed from existing rep requirements); right: favor (mono, with "favor" subcaption); "N augment(s)" pill (green when purchasable augments remain, muted "none left" otherwise); chevron to details.
- Sort chips: Closest to unlock / Reputation / Favor. Toggle: "Can buy augments". These sort/filter the existing list only.

#### Faction Augmentations (1B)
- **Context strip**: faction name 20px/700 + stat cluster card (Reputation cyan, Favor, Price multiplier green when ×1.00, red-shifted as it climbs).
- **Tabs**: Purchasable / Locked / Owned with count badges. Owned is collapsed to a chip cloud ("+ 18 more") — the current giant wall of "Owned" rows disappears.
- **Purchasable cards** (2-col grid): name, status tag (READY green / CAN'T AFFORD red — same border/bg treatment as faction tags), one-line effect summary in `#7d8fa1`, then requirement row: ✓/✗ price (gold) and ✓/✗ rep, each colored green/red by whether it's met; "Queue" button (green when buyable, ghost otherwise).
- **Locked section**: dimmed cards (opacity .8) with lock glyph, effect line, and an "Unlocks at N rep" progress bar.
- **Install queue sidebar** (312px): explains the price multiplier; each queued item shows its multiplier chip (×1.00 → ×1.90 gold → ×3.61 red) and its escalated price with the base price struck through; Total row; "Install N augmentations ▸ reset run" primary button. *This visualizes the existing purchase-queue mechanic only.*

#### Gang (1C)
- **Aggregate strip** (4 cards): Income $/s + sparkline; Respect + rate; Wanted level + trend ("▾ falling · 0% penalty", green when safe); Territory as a stacked segment bar of all gangs (own gang violet) with a mini legend.
- **Members table** replaces the 2-column card blob. Columns: checkbox · name · task (inline dropdown, styled as bordered chip) · hack/str/def/dex/agi (right-aligned mono, compact "32.6k") · money/s (gold) · respect/s · ascension chip (`× 1.42 ▲` — solid green when it crosses the player's benefit threshold, ghost otherwise).
- **Expandable row**: exp progress bars per stat, equipment chips, "Ascend" + "Buy equipment" buttons.
- **Bulk toolbar** appears with selection (bg `#152430`, border `#1f4451`): "N selected · Assign task ▾ · Ascend all ready". Bulk-assign loops the existing per-member action. "Ascendable only" filter toggle; name filter.
- Keep the Management/Equipment/Territory/Faction subviews as a segmented control, top right.

#### Active Scripts (1F)
- **Global header card**: "Network RAM" stacked bar (segments per server group: home cyan `#4cc9e8`, purchased servers `#3aa3c4`, rooted network `#2b7f9e`, hacknet `#226779`, free `#161e28`; 14px tall, 2px gaps, 7px radius) with used/total, total income/s, total exp/s in the header row.
- **Server groups**, collapsible: header row = chevron, server name (mono, cyan for home), inline RAM bar (180px) + used/total, script count and group income when collapsed.
- **Script rows** (grid): name (mono) · args (muted) · threads · RAM · income/s (gold) · exp/s (cyan) · `logs` and `kill` ghost buttons (kill in red border `#4a2530`).
- "Kill all scripts" as a red ghost button top-right.

#### Terminal (2A) — the big one
- **No network tree.** Discovery must stay earned through `scan-analyze`. The left panel is **command history**: search field; PINNED section (★ commands with one-click re-run ↻); THIS SESSION list (command + timestamp, current command highlighted); older sessions grouped ("YESTERDAY", dimmed). Footer hint: "Click to re-run · ⇧click to paste into input · ★ to pin". History is already stored by the game; pinning is a UI preference.
- **Command blocks**: each command + its output renders as a card (bg `#0c1117`, border `#1a232e`, radius 10px): header row `❯ command` + timestamp + collapse chevron; body is formatted output. `scan-analyze` output keeps its tree shape but server names become clickable chips (chip = existing "click server name to connect" affordance, styled). Long-running commands (hack/backdoor) get a RUNNING tag, progress bar with ETA. `ls` output renders files as chips color-coded by type (.js cyan, .cct gold, .txt slate).
- **Input line**: bordered field, `user@server $` prompt in green, block cursor; ghost-text inline autocomplete; typing recalls matching history in a popover above (↑/⌃R). Hint row beneath: `↹ complete · ↑↓ history · ⌃R search history · ⌘K palette`.
- **Right target panel** (280px): "CONNECTED TO" + server name, **explicitly stamped with its data source**: "as of analyze · 14:02 — run again to refresh". Shows only stats the player has revealed on this server: money bar (gold), security bar (red) vs min, RAM, ports. An "UNDISCOVERED" card states what isn't known and which command reveals it. Optional quick-action buttons (hack/weaken/grow/backdoor) simply submit those terminal commands — include only if trivially wired; they add no capability.

#### Script Editor (2C)
- Bitburner already ships Monaco — extend toward a fuller VS Code-like shell using Monaco's built-in features wherever possible (breadcrumbs, quick-open, outline via the existing language service):
  - **Activity bar** (46px) + **explorer** (218px): files on the current server, grouped folders; an "OTHER SERVERS" section listing servers the player has file access to (collapsed, file counts); OUTLINE panel (functions/consts of active file, from Monaco symbols).
  - **Tab strip** with dirty dots; **split editor** (⫿⫿ button); breadcrumb per pane (`home › bootstrap.js › main()`).
  - **⌘P quick-open across all servers** (results show server badge); ⌘⇧O symbols; ⌘⇧F full-text search across the player's files.
  - **NS API hover cards**: signature, one-line doc, RAM cost, link to docs — this data already backs the current "Netscript API" search box.
  - **Bottom panel** tabs: Logs (tail any running script), Problems, NS API search, Terminal (embeds the same terminal component).
  - **Status bar**: problems status, **live RAM cost** ("RAM 55.80 GB — fits home (128 GB)": gold, red when it doesn't fit — the RAM calc already exists), file/lang, Ln/Col, "Run ▸ server".
- Full VS Code embed (code-server) is expressly out of scope — Monaco-with-shell achieves the visual/UX goal without core changes.

#### Dashboard (2B)
A new **read-only overview page** (plus the same grid powering workspace panes). All widgets render existing state; interactive elements only deep-link to existing screens.
- 4-column CSS grid, 150px row height, 12px gaps. Widgets span 1×1 / 2×1 / 2×2.
- Stock widgets: Money (value, rate, sparkline); Next goal (nearest augment: name, faction, rep progress); Gang (income, territory bar, wanted trend); Active scripts (process count, income, network RAM stacked bar); Hacknet (production, node count, cheapest upgrade deep-link); Stocks (portfolio value, top positions ±%); Skills (six mini bars); Faction rep goals; Script log tail; Sleeves (if unlocked); Karma/kills.
- **Edit mode**: drag handles (⠿), drop slots (dashed cyan `#2a4152` border, `rgba(76,201,232,.04)` fill), dragged widget lifts (rotate −1.2°, big shadow, cyan border); right panel = widget library with descriptions. "Done" button exits.
- Layouts persist in save data as UI preferences, keyed per BitNode. Widgets for locked mechanics don't appear in the library.

#### World / Travel (3A)
- Replaces the ASCII world map **as the default**; keep ASCII available via the existing "Disable ASCII art" style options (inverted: honor whatever the player set).
- Dark radial canvas with faint graticule ellipses; soft blurred landmass suggestions; **city nodes** as glowing circles: current city larger with bright ring + "◄ you" label; cyan nodes = "has something for you now" (joinable faction, backdoor in reach, better gym/university than current city — all computable from known state); slate = nothing new. Dashed flight arcs from current city.
- **City popover** on hover/select: city name + ticket cost, one-line character, list of what's there *that the player knows about* (factions with current rep, faction servers with backdoor status), "No university · no gym" honesty line, "Fly to X" primary button (existing travel action + confirmation per game option).
- **Right index column** (330px): one card per city — "why go" summary; current city card highlighted cyan. Legend bottom-left.

#### City (3B)
- The city as a **transit map**: three category-colored 5px rounded lines — Commerce gold (corps/jobs), Training green (gym/university), Street violet (crime/factions) — with locations as stations (8px circle, 3px category stroke on dark fill) and **interchanges** (12px, white stroke) where a location spans categories.
- Station labels in mono 11px; notable stations glow (`text-shadow`) — best gym gets a ★, faction HQs get ⚑.
- **Station card** (right-top, 262px) on hover/select: name, line membership, contextual content (for the Slums: crime list with success % + payout — data the game already shows inside), "Enter" button colored by category.
- Legend pinned bottom-left. Every station is a real click target navigating to the existing location screen. Same ASCII-art fallback rule as 3A.

#### Ops Workspace (3D + 4A)
A **layout container** rendering existing screens side-by-side. No screen gains or loses anything by being in a pane.
- **Workspace bar** (34px): numbered workspaces ("1:hacking", "2:gang-war", "3:endgame") + "+ workspace"; right side shows compact global stats (money · hack level · process count) and a "layout: X ▾" preset dropdown with "save layout".
- **Panes**: 6px-radius bordered tiles; focused pane border `#2a4152` with `◉` in its title bar, others `#161e28`/`○`. Title bar: pane index, view name, contextual stat, zoom hint. Content = the existing React component for that screen (terminal, active scripts, log tail, gang, dashboard widgets, mini city map…).
- **Pane picker** (⌃B c or button): searchable list of all game views with their nav-section as a badge; ↵ adds to focused split, ⇧↵ new column.
- **Interactions**: drag dividers to resize (visible grip handle); keyboard splits (⌃B % / ⌃B "), cycle (⌃B o), zoom-to-fullscreen toggle (⌃B z). Bottom keybind bar lists these.
- Presets ship for common activities; user layouts persist as UI preferences. The classic single-page mode remains the default — the workspace is opt-in (a rail icon).

## Interactions & Behavior (global)

- Hover on cards/rows: border lightens one step (`#22303e` → `#2a4152`), 120ms ease-out; no transform.
- Primary buttons: cyan `#4cc9e8` bg, `#06131a` text; hover brightens ~6%; active compresses padding 1px. Success-buttons green `#59e0a5`; destructive = red border ghost.
- Progress bars animate width 300ms ease; sparklines redraw on the game's existing UI tick.
- Collapsible sections (server groups, command blocks, HUD) animate height 160ms.
- All numbers use the game's existing formatter settings; show exact values in a tooltip on hover.
- Keyboard: ⌘K palette everywhere; terminal keys as specced; workspace keys only inside the workspace.
- Respect existing accessibility/game options (disable ASCII art, styles editor, themes).

## State Management

No new game state. New **UI-preference state only** (persisted alongside existing settings/save): pinned terminal commands, dashboard layouts (per BitNode), workspace layouts + presets, HUD collapsed state, chosen sort/filter defaults. All derived numbers (rep-to-next-augment, "something for you" city flags, ascension-ready) are computed in selectors from existing state.

## Design Tokens

Fonts: **IBM Plex Sans** (400/500/600/700) for UI; **JetBrains Mono** (400–700) for numbers/code/servers/terminal. Both on Google Fonts; bundle locally like the game's current fonts. Map to the theme system rather than hardcoding.

Colors (dark theme reference — wire through MUI theme):

| Token | Hex | Use |
|---|---|---|
| bg/app | `#0a0d12` | page background |
| bg/rail | `#0c1016` | icon rail, status bars |
| bg/panel | `#0e141b` | cards, rows |
| bg/panel-deep | `#0c1117` | table headers, code blocks |
| bg/sidebar | `#0c1118` | HUD, sidebars |
| bg/active | `#152430` | selected/active items |
| border/default | `#1a232e` | hairlines, dividers |
| border/card | `#22303e` | card borders |
| border/focus | `#2a4152` | focused pane/input |
| border/accent | `#1f4451` | highlighted cards |
| text/primary | `#f0f6fb` | headings |
| text/body | `#dbe7f0` | body |
| text/secondary | `#7d8fa1` | captions |
| text/tertiary | `#55677a` | hints |
| text/faint | `#3d4d5e` | timestamps, kbd |
| accent/cyan | `#4cc9e8` | interactive, rep, hack |
| accent/green | `#59e0a5` | success, gains, HP |
| accent/gold | `#e6c069` | money (dim `#8a7a4d`) |
| accent/red | `#ee7272` | danger (border `#4a2530`, bg `#231114`) |
| accent/violet | `#9d8cff` | gang, crime, backdoor |
| accent/pink | `#f2a3c0` | charisma |
| track | `#1a232e` | empty progress bars |

Scale: radius 4/6/8 (chips/buttons/inputs), 10–12 (cards); spacing base 4px — common paddings 13×16 (rows), 14×16 (widgets), 24×26 (page); progress bars 4–7px tall; type: 20px/700 page titles, 13–14px/600 card titles, 11–12px body, 9.5–10.5px mono eyebrows with .14em letter-spacing; sparklines are 1.5px polylines.

## Assets

None. No images or icon fonts in the mocks — glyphs are placeholder unicode. Use the game's existing MUI icon set for the rail and buttons.

## Files

- `design_reference/Bitburner Redesign.dc.html` — the full mockup canvas (open in a browser with `support.js` alongside). Option IDs: turn 1 (1a shell+factions, 1b augmentations, 1c gang, 1f active scripts), turn 2 (2a terminal, 2b dashboard, 2c editor), turn 3 (3a world, 3b city, 3d tiling experiment), turn 4 (4a ops center). Ignore 1d, 1e, 3c, 4b, 4c.
- `design_reference/support.js` — runtime for the reference file only; irrelevant to implementation.

## Suggested implementation order

1. Theme tokens + two-font system (instant win, low risk)
2. Shell: icon rail, top bar, docked HUD, ⌘K palette
3. Factions + Augmentations (pure re-layouts)
4. Active Scripts + Gang tables
5. Terminal (command blocks, history panel, target panel)
6. Dashboard widgets
7. World + City maps (honor ASCII-art option)
8. Script editor shell
9. Ops workspace (reuses everything above)

Each step ships independently; nothing blocks on a later step.
