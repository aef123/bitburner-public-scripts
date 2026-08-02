# In-game windows

Scripts that add real UI to the running game — React components mounted into Bitburner's own DOM,
styled from your current game theme.

For how they are built, and the two rules that will kill your script if you break them, see
[ui-toolkit.md](ui-toolkit.md).

**Every window is closed by killing its script.** Esc or ✕ does that for you; `ns.atExit` sweeps
the panel.

| Script | Needs SF-4 | |
|---|---|---|
| `ui/palette.js` | no | Ctrl+K page-jump palette |
| `factions.js` | yes | Faction requirements and live progress |
| `ui/augs.js` | yes | Augmentation marketplace |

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
Corporation — those navigate only once available. Navigation works by clicking the real sidebar
item, so the game's own router does all the work; none of the game's routing is reimplemented.

Nothing else is modified: no theme changes, no skinning, no custom pages. Styling is read fresh from
`ns.ui.getTheme()` each time it opens, so it follows your theme.

It survives game reloads, since running scripts restart from the save.

The interesting engineering is in `ui/lib/nav.ts`. Sidebar items have no stable ids, classes, or
aria labels — their visible text is the only handle — and items inside a collapsed accordion are
*unmounted* entirely while the drawer re-renders every game cycle. So nothing caches DOM nodes;
every call re-queries. See [ui-toolkit.md](ui-toolkit.md).

---

## factions.js — faction requirements at a glance

```
run factions.js
```

**Requires Singularity (SF-4).**

Lists every faction, its join requirements, your progress toward each, and a Join button when you
are eligible.

Requirements are read **structurally** from the game
(`ns.singularity.getFactionInviteRequirements`) and evaluated against your current state, so the
list stays correct across game updates rather than encoding a snapshot of the rules that quietly
rots.

The Join button uses `ns.singularity.checkFactionInvitations()` as the authoritative eligibility
signal, not a re-evaluation of those requirements. That distinction matters — the game accounts for
enemy-faction conflicts and other interactions that reading requirements alone gets wrong.

Each faction also has a collapsible augmentation list — owned and queued versus still available,
NeuroFlux excluded — with an "N augs left" hint in the header, so you can see at a glance which
factions still have anything worth targeting.

Refreshes every 2s, so progress ticks live and the Join button appears the moment an invitation
lands. Esc or ✕ closes. Colors come from your current game theme.

---

## ui/augs.js — the augmentation marketplace

```
run ui/augs.js
```

**Requires Singularity (SF-4).** Pops immediately.

One row per augmentation you have not installed or queued, sorted by **readiness**:

> buyable → reputation short (with ETA) → cash short → prerequisite missing → join required → locked

Sorting by readiness rather than by price or name is the whole point. The question you actually have
is "what can I get right now, and what is nearly in reach", and neither of the game's own orderings
answers it.

Best source is resolved to your highest-reputation faction, so each row tells you where to actually
buy the thing instead of listing every faction that sells it.

**NeuroFlux Governor always appears**, since it is repeatable — its price and reputation are shown
for the *next* level.

Filter by faction scope, by effect chips, or to purchasable-now only; group by faction if you
prefer. **Queue** buys immediately (the game queues it for install); **Join** accepts an invitation.

The data layer is `ui/lib/augs-data.ts`, which is separable if you want to build something else on
the same snapshot.

---

## Cleaning up

There is no `ui/reset.js` in this repo. If a UI script dies badly and leaves something on screen,
the library function it used to call is still there:

```ts
import { removeAllUi } from "ui/lib/dom";
removeAllUi();   // returns how many nodes it removed
```

It sweeps by attribute (`UI_TAG`), so it cleans up after scripts that never got to run their
`atExit` hook. Kill the `ui/*` scripts first — the well-behaved ones then clean up after
themselves and this only has to catch the stragglers.

## See also

- [ui-toolkit.md](ui-toolkit.md) — the 25 GB `eval` dodge and the never-`ns.sleep` rule
- [scripts.md](scripts.md) — everything that isn't a window
