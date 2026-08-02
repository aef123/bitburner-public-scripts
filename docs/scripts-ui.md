# In-game windows

Scripts that add real UI to the running game. Each mounts React components into Bitburner's own DOM,
styled from the current game theme.

For how they are built, and the two rules that kill a script when broken, see
[ui-toolkit.md](ui-toolkit.md).

**Every window is closed by killing its script.** Esc or ✕ kills the script; `ns.atExit` sweeps
the panel.

| Script | Needs SF-4 | |
|---|---|---|
| `ui/palette.js` | no | Ctrl+K page-jump palette |
| `factions.js` | yes | Faction requirements and live progress |
| `ui/augs.js` | yes | Augmentation marketplace |

---

## ui/palette.js: Ctrl+K to jump anywhere

```
run ui/palette.js
```

Run it and leave it running. **Ctrl+K** (⌘K on Mac) opens a fuzzy search over every game page;
Enter jumps there.

| Key | |
|---|---|
| Ctrl+K / ⌘K | Open |
| Esc | Close |
| ↑ ↓ | Select |
| Enter | Navigate |

The search covers pages inside **collapsed** sidebar sections, and unlockable mechanics such as Gang
and Corporation. Those navigate only once available. Navigation works by clicking the real sidebar
item, so the game's own router does all the work; none of the game's routing is reimplemented.

Nothing else is modified: no theme changes, no skinning, no custom pages. Styling is read fresh from
`ns.ui.getTheme()` each time it opens, so it follows the current theme.

It survives game reloads, since running scripts restart from the save.

Navigation is implemented in `ui/lib/nav.ts`. Sidebar items have no stable ids, classes, or aria
labels, so their visible text is the only handle, and items inside a collapsed accordion are
*unmounted* entirely while the drawer re-renders every game cycle. Nothing caches DOM nodes; every
call re-queries. See [ui-toolkit.md](ui-toolkit.md).

---

## factions.js: faction requirements at a glance

```
run factions.js
```

**Requires Singularity (SF-4).**

Lists every faction, its join requirements, current progress toward each, and a Join button when
the player is eligible.

Requirements are read **structurally** from the game
(`ns.singularity.getFactionInviteRequirements`) and evaluated against current player state, so the
list stays correct across game updates rather than encoding a snapshot of the rules that goes stale.

The Join button uses `ns.singularity.checkFactionInvitations()` as the authoritative eligibility
signal, not a re-evaluation of those requirements. The game accounts for enemy-faction conflicts and
other interactions that reading requirements alone gets wrong.

Each faction also has a collapsible augmentation list (owned and queued versus still available,
NeuroFlux excluded) with an "N augs left" hint in the header, which identifies the factions that
still have augmentations worth targeting.

Refreshes every 2s, so progress ticks live and the Join button appears the moment an invitation
lands. Esc or ✕ closes. Colors come from the current game theme.

---

## ui/augs.js: the augmentation marketplace

```
run ui/augs.js
```

**Requires Singularity (SF-4).** The window opens immediately.

One row per augmentation that is neither installed nor queued, sorted by **readiness**:

> buyable → reputation short (with ETA) → cash short → prerequisite missing → join required → locked

The readiness ordering answers which augmentations are purchasable now and which are close to being
purchasable. The game's own orderings, by price and by name, do not.

Best source resolves to the highest-reputation faction, so each row names one place to buy the
augmentation rather than every faction that sells it.

**NeuroFlux Governor always appears**, since it is repeatable. Its price and reputation are shown
for the *next* level.

Filter by faction scope, by effect chips, or to purchasable-now only. A group-by-faction toggle is
also available. **Queue** buys immediately (the game queues it for install); **Join** accepts an
invitation.

The data layer is `ui/lib/augs-data.ts`. It is separable, so other consumers can be built on the
same snapshot.

---

## Cleaning up

There is no `ui/reset.js` in this repo. When a UI script dies and leaves nodes on screen, call the
library function directly:

```ts
import { removeAllUi } from "ui/lib/dom";
removeAllUi();   // returns how many nodes it removed
```

It sweeps by attribute (`UI_TAG`), so it cleans up after scripts that never got to run their
`atExit` hook. Kill the `ui/*` scripts first. Scripts with a working `atExit` hook then clean up
after themselves, leaving this call only the stragglers.

## See also

- [ui-toolkit.md](ui-toolkit.md): the 25 GB `eval` dodge and the never-`ns.sleep` rule
- [scripts.md](scripts.md): everything that is not a window
