# In-game windows

Scripts that add real UI to the running game — React components mounted into Bitburner's own DOM,
styled from your current game theme.

For how they are built (and the two rules that will kill your script if you break them), see
[ui-toolkit.md](ui-toolkit.md).

**Every window here is closed by killing its script.** Esc or ✕ does that for you; `ns.atExit`
sweeps the panel.

| Script | Needs SF-4 | |
|---|---|---|
| `ui/palette.js` | no | Ctrl+K page-jump palette |
| `factions.js` | yes | Faction requirements and progress |
| `ui/augs.js` | yes | Augmentation purchasing |
| `ui/reset.js` | no | Unload everything the UI scripts did |

---

## ui/palette.js — Ctrl+K to jump anywhere

```
run ui/palette.js
```

Run it and leave it. **Ctrl+K** (⌘K on Mac) opens a fuzzy search over every game page; Enter jumps
there.

| Key | |
|---|---|
| Ctrl+K / ⌘K | Open |
| Esc | Close |
| ↑ ↓ | Select |
| Enter | Navigate |

It searches pages inside **collapsed** sidebar sections too, and unlockable mechanics like Gang and
Corporation (those navigate only once available). Navigation works by clicking the real sidebar
item, so the game's own router does all the work — nothing about the game's routing is
reimplemented.

Nothing else is modified: no theme changes, no skinning, no custom pages. Styling is read fresh
from `ns.ui.getTheme()` each time it opens, so it follows your theme.

It survives game reloads, since running scripts restart from the save.

The interesting engineering is in `ui/lib/nav.ts` — sidebar items have no stable ids or classes,
and items in collapsed sections are unmounted entirely. See [ui-toolkit.md](ui-toolkit.md).

---

## factions.js — faction requirements at a glance

```
run factions.js
```

**Requires SF-4.** Covered in full in
[scripts-progression.md](scripts-progression.md#factionsjs--the-faction-window) — every faction,
its join requirements read structurally from the game, your live progress, a Join button when
you're eligible, and a collapsible per-faction augmentation list.

Refreshes every 2s.

---

## ui/augs.js — the augmentation marketplace

```
run ui/augs.js
```

**Requires SF-4.** Pops immediately.

One row per augmentation you have not installed or queued, sorted by **readiness**:

> buyable → reputation short (with ETA) → cash short → prerequisite missing → join required → locked

Best source is resolved to your highest-reputation faction, so the row tells you where to actually
buy it rather than listing every faction that sells it.

**NeuroFlux Governor always appears**, since it is repeatable — its price and reputation are shown
for the *next* level.

Filter by faction scope, by effect chips, or to purchasable-now only; group by faction if you
prefer. **Queue** buys immediately (the game queues it for install), **Join** accepts an invitation.

Sorting by readiness rather than price or name is the point of the window: the question you
actually have is "what can I get right now, and what is nearly in reach", and neither of the game's
own orderings answers it.

The data layer is `ui/lib/augs-data.ts`, which is separable if you want to build something else on
the same snapshot.

---

## ui/reset.js — the undo button

```
run ui/reset.js
```

1. Kills every running `ui/*` script except itself, letting their `atExit` hooks clean up.
2. Sweeps the DOM for anything tagged by `ui/lib/dom` and removes it.
3. Restores a theme backup from the retired skinning era if one exists.

This is the recovery path when a UI script dies badly and leaves something on screen. The DOM sweep
works by attribute (`UI_TAG`), so it cleans up after scripts that never got to run their `atExit`.

---

## The arcade

`src/arcade/` is a self-contained Infocom Z-machine — Zork I, II and III playable in-game, with no
CDN or `wget`. It builds and syncs like everything else.

It has its own documentation: [`src/arcade/README.md`](../src/arcade/README.md).

## See also

- [ui-toolkit.md](ui-toolkit.md) — the 25 GB `eval` dodge and the never-`ns.sleep` rule
- [scripts-progression.md](scripts-progression.md)
