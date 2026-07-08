# Handoff: Bitburner as a VS Code Extension

## Overview

Build **a VS Code extension that lets you play Bitburner entirely inside VS Code**, mapping every game system onto a native VS Code primitive. The guiding rule: *nothing about the window should look like a game until you read it.* Trees, diffs, tasks, quick picks, notifications, CodeLens, virtual documents — the game is expressed through the editor's own vocabulary.

Target game: https://github.com/bitburner-official/bitburner-src (React + TypeScript; scripts are real JS; the game already exposes a **Remote File API** over WebSocket for external editors, and has an Electron build).

This is a design + product handoff. Architecture decisions (see "Architecture" below) are yours to refine, but the UX contract in this document is the spec.

### Non-negotiable game-design constraints

1. **Discovery stays earned.** The network tree shows ONLY servers revealed by `scan`/`scan-analyze`. Undiscovered depth renders as nothing (or a hint), never as data. Server stats show what the player has learned, stamped with their source ("as of analyze · 14:02").
2. **No new player capability.** Every button, tree action, quick pick, and CodeLens command executes something the player could already do in the game (a terminal command, a page action). The extension re-presents; it never adds mechanics, automation, or information.
3. **Scripts and the `ns` API are untouched.** Player scripts run in the game engine exactly as today. (A debug adapter may *observe/pause* script execution — see 5b — but adds no `ns` functions.)
4. **The game must remain playable without the extension.** This is an alternative frontend, not a replacement.

## About the Design Files

`design_reference/Bitburner Redesign.dc.html` is a **design reference in HTML** — open it in a browser (keep `support.js` beside it; needs internet for Google Fonts). It's a pan/zoom canvas of mockup turns. **The VS Code track is turns 5, 6, 7, and 9** (badges on each mock):

- **7a — THE canonical mock.** A full VS Code window mid-session: activity bar, Bitburner sidebar, two editor groups (script with CodeLens + city document), game terminal in the panel, status bar vitals, notification. Everything else zooms into details of this window.
- **5a** — shell concept: sidebar tree views, game screens as editor tabs, terminal panel, status bar, notifications.
- **5b** — the debugger: breakpoints in player scripts, call stack, Watch with live `ns.*` expressions, conditional breakpoints on game state, debug console evaluating against the live game. Game time keeps running; only the paused script waits.
- **6a** — Gang: roster tree with inline/multi-select actions; **ascension as a diff view** you approve (pattern generalizes to every irreversible choice).
- **6b** — Corporation: divisions/products/warehouses as a tree; product development and research as **tasks with progress**; the division **quarterly report as a read-only virtual document** with action links; warnings like lint.
- **6c** — Stocks: positions/watchlist tree with unicode sparklines (▂▃▅▇); trades via command → quick pick → input box with live cost/max/forecast; 4S forecast signals as notifications. Forecast data renders ONLY if the player owns 4S access.
- **9a** — Factions & Augmentations as the **Extensions marketplace**: augment cards with Queue buttons; install queue with price-multiplier escalation; faction page like an extension page (rep bar + ETA, rep-tier "changelog"); **"Restart & install" banner = the soft reset**.
- **9b** — Hacknet as a build farm: node list with below-average producers flagged; "Best buy" list ranked by payback time (math the game already surfaces).
- **9c** — Sleeves as a worker pool: task/shock/sync per sleeve; cascading quick-pick assignment; batch-assign; notification when shock recovery completes.
- **9d** — IPvGo as a playable **board document**: unicode stones, hover ✛ move preview, click to play; side panel = board control bar, captures, stakes-up-front, move log.
- **9e** — Bladeburner as the **Testing panel**: contracts/operations/black-ops as runnable suites with live success %, ▷ run, auto-repeat, pass/fail result log; stamina + chaos gauges.
- Turns 1–4 (the web-app redesign) are **relevant as visual language** — any screen too rich for native primitives (e.g. a dashboard webview, city/world maps) should follow that styling. 2A's terminal command-blocks and history panel inform the terminal experience where feasible.

Ignore turn 8 (graphical game track) and 4c (proposed new `ns` API).

## The Mapping Table (spec)

| Game concept | VS Code primitive |
|---|---|
| Network (as scanned) | Sidebar tree view; server context menus (connect, backdoor…) |
| Files on servers | `FileSystemProvider` (`bitburner://server/path`); quick-open across servers |
| Terminal | Terminal profile ("bitburner: root@server"); clickable server/file names via link provider |
| Running scripts | Tree view (with $/s, threads) + **CodeLens on source** ("▷ 3 instances · $1.12b/s — logs · restart · kill all"; live "◔ weakening phantasy — ETA 38s" above the executing line) |
| Run script | Run configurations (launch.json-style: script, server, threads, args) + F5; RAM check before launch |
| Script debugging | Debug adapter: breakpoints, step, call stack, variables, Watch on `ns.*` expressions, conditional breakpoints on game state |
| Script logs | Output channels per script; "Logs" panel tab |
| Factions + Augmentations | **Extensions-marketplace-style view**; queue = pending installs; soft reset = "Restart & install" banner |
| Irreversible choices (ascend, install augments, prestige) | **Diff view** (current vs after) with Accept/Cancel |
| Gang | Tree view roster (ascend-ready ▲, inline actions, multi-select batch assign); territory mini-bar |
| Corporation | Tree (divisions→products/warehouses/offices); dev/research = **tasks with progress**; reports = virtual documents; warnings = problems/lint style |
| Stocks | Tree with unicode sparklines; trade = command → quick pick → input box; 4S alerts = notifications |
| Hacknet | Tree of nodes + "best buy" ROI-ranked list document |
| Sleeves | Tree of agents (task/shock/sync); quick-pick task assignment |
| IPvGo | Interactive **text document** board (unicode stones, DocumentLinks per intersection) |
| Bladeburner | Testing-panel-style view: actions as runnable items with success %, result log |
| City / World | Virtual text documents with ASCII layout + DocumentLinks + hover cards (see 6d in the reference; also mocked in 7a's right editor group) |
| Global vitals | Status bar: `⬢ BITBURNER` badge, money + rate, hack level, procs, gang %, current action; RAM-fit indicator for the active editor file |
| Game events (aug affordable, clash won, shock recovered, 4S flip) | Native notifications with action buttons; per-category mute |
| All game actions | Command palette: `Bitburner: Buy augmentation…`, `Bitburner: Travel to city…`, etc., with cascading quick picks and input boxes showing live math (cost, max, after-state) |
| Numbers-only tuning (prices, hires, budgets) | Input boxes in quick-pick flows — no custom forms |

Screens that genuinely need richer layout (dashboard, world map with arcs) may be webview panels styled per turns 1–4, but native primitives are always the first choice.

## Architecture (recommended, not mandated)

Two viable shapes — pick after a spike:

1. **Extension ⇄ running game (recommended start).** The game (Electron or browser) runs as today; the extension connects over an extended Remote API WebSocket. Today that API handles file push/pull; it needs additional message types for game state (subscriptions/polling) and for invoking existing game actions. This means **game-side PRs to bitburner-src** to widen the Remote API — additive, opt-in, no gameplay changes. Latency-tolerant: trees refresh on events/interval; terminal proxies the game terminal.
2. **Engine embedded in the extension host.** Import the game's TS engine and run it headless inside the extension, with VS Code as the only UI. Deeper rework of bitburner-src (separating engine from React UI), much bigger prize (single window, true offline). Treat as phase 2.

Debugger (5b): implement as a Debug Adapter that drives instrumentation added to the game's script execution layer (scripts are async JS the engine already schedules; pausing one script must not pause game time). This is the hardest piece — ship it last, behind a flag.

Suggested repo layout: a `bitburner-vscode` extension package (TypeScript, `vscode` API, esbuild), plus a branch of bitburner-src carrying the Remote API extensions.

## Fidelity & Theming

- **Match VS Code first.** Use native components with their default behaviors; the game should feel like a well-made extension, not a themed app. Respect the user's VS Code theme for chrome.
- Game-semantic colors ride on top and are constant across themes: money gold `#e6c069`, interactive/rep cyan `#4cc9e8`, success green `#59e0a5`, danger red `#ee7272`, gang/crime/backdoor violet `#9d8cff`. Tree/status-bar text uses these for values only.
- Unicode glyph vocabulary from the mocks: `●` rooted, `○` locked, `◆` backdoor, `⚑` faction, `▲` recommended/rising, `◔` in progress, `▷` runnable, `⬢` brand/node, sparklines `▂▃▄▅▆▇`.
- The webview-based screens (if any) follow the token table in the sibling web-app handoff (`design_handoff_bitburner_ui/README.md`) — IBM Plex Sans + JetBrains Mono, panel `#0e141b`, borders `#22303e`, etc.

## Key interaction contracts

- **Every action echoes its command.** When a tree/CodeLens/palette action fires, the equivalent terminal command appears in the Bitburner terminal (as in mock 8a's console note and 5a). This keeps the terminal the source of truth and teaches scripting.
- **Diff-before-destroy.** Ascension, augment installation, prestige: always a diff editor (red/green, current vs after) with explicit Accept. Mock 6a is the template.
- **Progress = tasks.** Anything with an ETA (product dev, research, program creation, university course) appears in a unified progress UI with % and ETA; completion fires a notification.
- **Notifications are actionable and mutable.** Each has 1–2 action buttons ("Queue purchase", "Buy…") and a per-category mute. Default conservative — the game generates many events.
- **Status bar is the HUD.** Left: brand badge + money/rate + hack + procs + gang% + current action. Right: RAM-fit for active file, then standard editor items. Clicking an item opens its view.
- **Quick picks show the math.** Buy/sell/hire flows display cost, commission, max-affordable, and after-state inline before confirm (mock 6c).

## Files

- `design_reference/Bitburner Redesign.dc.html` — full mockup canvas. VS Code track: **7a** (canonical window), 5a, 5b, 6a–6d, 9a–9e. Visual language: turns 1–4. Ignore: turn 8, 4c.
- `design_reference/support.js` — runtime for the reference file only.

## Suggested implementation order

1. **Spike**: connect to the Remote File API; mount `home` via FileSystemProvider; NS API typings + completions (community precedent exists for both).
2. Sidebar v1: network-as-scanned tree + active scripts tree; status bar vitals; terminal profile proxying the game terminal.
3. Run configurations + script logs as output channels; CodeLens (instances, $/s, kill/restart; line-level progress if the engine exposes it).
4. Command palette actions + quick-pick flows (travel, buy program, buy server…); notifications with mutes.
5. Factions/Augmentations marketplace view + install queue + restart banner; diff-before-destroy for installs.
6. Gang, Stocks, Hacknet, Sleeves trees + their flows; corp tree/tasks/report documents.
7. City/world virtual documents with links + hovers; IPvGo board document; Bladeburner testing panel.
8. Debug adapter (breakpoints/step/watch) — last, behind a setting.

Each step is independently shippable; 1–4 alone is already a compelling extension.
