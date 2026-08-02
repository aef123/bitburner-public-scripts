# Factions, augmentations, and progression

Scripts that move you through the game rather than make money. Most need **Singularity
(Source-File 4)** — each entry says so.

## The action slot

The game gives you **one** action slot. Working for a company, working for a faction, training,
studying, and committing a crime all use it, and starting one cancels another.

Three scripts here re-assert their action every pass, which means **they own the slot while
running**. Anything you start by hand gets overridden on their next pass. To take it back, kill the
script.

Those three are `aug-grind.js`, `company-factions.js`, and `bootstrap.js` (while training). Do not
run two of them at once.

---

## factions.js — the faction window

```
run factions.js
```

**Requires SF-4.**

An in-game window listing every faction, its join requirements, your progress toward each, and a
Join button when you are eligible.

Requirements are read **structurally** from the game
(`ns.singularity.getFactionInviteRequirements`) and evaluated against your current state, so the
list stays correct across game updates rather than encoding a snapshot of the rules. The Join
button uses `ns.singularity.checkFactionInvitations()` as the authoritative signal — it accounts
for enemy-faction conflicts and other things a naive re-evaluation gets wrong.

Each faction has a collapsible augmentation list (owned/queued versus still available, NeuroFlux
excluded) with an "N augs left" hint in the header, so you can see at a glance which factions still
have anything worth targeting.

Refreshes every 2s, so progress ticks live and the Join button appears the moment an invitation
lands. Esc or ✕ closes. Colors come from your current game theme.

See [ui-toolkit.md](ui-toolkit.md) for how the window is built, and [scripts-ui.md](scripts-ui.md)
for the other windows.

---

## company-factions.js — grind the megacorps

```
run company-factions.js
```

**Requires SF-4. Owns the action slot.**

Works through every megacorp one at a time: apply for a job, work it, **re-apply every pass** so
promotions are taken as soon as they are earned, and when the faction invitation arrives (400k
company reputation while still employed) join it and move on.

Bachman & Associates is first and Fulcrum Technologies last; the middle order is arbitrary.
Companies whose faction you already belong to are skipped, so re-running after a restart resumes
where it left off.

Fulcrum's faction additionally requires a backdoor on `fulcrumassets`. This script installs it
automatically once the server is rooted and your hacking level is high enough — `batch-manager.js`
handles the rooting.

---

## aug-grind.js — one full augmentation run

```
run aug-grind.js
```

**Requires SF-4. Owns the action slot.** Requires membership in Bachman & Associates, Aevum, and
Tetrads **up front** — it aborts immediately if any is missing.

End to end:

1. Hacking work for **Bachman & Associates** until reputation covers every B&A augmentation except
   NeuroFlux, then buy them all.
2. The same for **Aevum** (hacking work).
3. The same for **Tetrads** (**field** work).
4. Buy NeuroFlux Governor levels from B&A until money or reputation runs out.
5. Upgrade home RAM until money runs out.
6. Install everything, with `launcher.js` as the post-reset script.

Purchases go **most expensive first**, because each purchase inflates the price of every remaining
augmentation by 1.9×. Buying cheap-first costs dramatically more for the same set. It waits for
money as needed; the batcher keeps earning meanwhile.

The membership check is up front by design — everything is bought before the install, so nothing
depends on faction membership afterward.

---

## list-crime-ev.js — the crime planner

```
run list-crime-ev.js
run list-crime-ev.js --byKarma
run list-crime-ev.js --bnMult 1
```

**No SF-4, no Formulas.exe, ~2.1 GB.**

One table ranking crimes by expected value — money per second discounted by success chance — and,
in the same row, the weighted-sum "level" you need for each success target so you can plan
training.

Each cell is `EV/s (weighted-sum level)`:

- **Cur** — current EV and your current weighted sum
- **25 / 50 / 75 / 100** — EV at that success rate, and the weighted sum needed to reach it

Success is one pooled weighted sum, `Σ(weight × skill)`. Raise it however you like — a higher
weight means more points per level in that skill. `--byKarma` ranks by karma lost per second
instead, which is what you want when grinding toward a gang.

Crime data is static, from the game source, and the chance formula is the game's own.

---

## darknet-commands.js — manual darknet runner

```
run darknet-commands.js                          list all commands
run darknet-commands.js probe                    list connected darknet servers
run darknet-commands.js openCache foo.cache
run darknet-commands.js authenticate darkweb hunter2 500
run darknet-commands.js -t 50 heartbleed darkweb
```

A manual runner for `ns.dnet.*`. Results, including async ones, print to the terminal.

Thread-scaling commands (`authenticate`, `heartbleed`, `memoryReallocation`,
`induceServerMigration`, `promoteStock`, `phishingAttack`) use the script's thread count, so run
them with `-t N`.

**This costs ~26 GB static RAM** because it references every `dnet` function — `setStasisLink`
alone is 12 GB. Trim the `COMMANDS` map if you need it lighter.

Note that darknet servers do not appear in a normal `ns.scan` walk; see
[servers-and-batching.md](servers-and-batching.md).

## See also

- [scripts-hacking.md](scripts-hacking.md) — `bootstrap.js` and `launcher.js` also train and buy
- [scripts-ui.md](scripts-ui.md) — `ui/augs.js` is the augmentation-buying window
- [scripts-gang.md](scripts-gang.md)
