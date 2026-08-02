# Gang management

Two bulk-operation scripts. Both need a gang (`ns.gang.*`, which means karma low enough to have
formed one — see `list-crime-ev.js --byKarma` in
[scripts-progression.md](scripts-progression.md)).

Neither needs Singularity.

## gang-task.js — assign everyone at once

```
run gang-task.js train combat        everyone → "Train Combat"
run gang-task.js train hacking       everyone → "Train Hacking"
run gang-task.js train charisma      everyone → "Train Charisma"
run gang-task.js war                 everyone → "Territory Warfare"
run gang-task.js Cyberterrorism      any exact task name
run gang-task.js "Money Laundering"  quote names containing spaces
run gang-task.js                     list valid tasks and current assignments
```

Built for the two bulk moves you actually make — mass training and flipping the whole gang to
territory warfare — with short aliases for both, but any valid task name passes straight through.

| Alias | Resolves to |
|---|---|
| `war`, `warfare`, `territory` | Territory Warfare |
| `train combat` (also `str`) | Train Combat |
| `train hacking` (also `hack`) | Train Hacking |
| `train charisma` (also `cha`) | Train Charisma |
| `train` on its own | Train Combat |

**The task is validated against `ns.gang.getTaskNames()` before anything is assigned.** That matters
more than it sounds: an unrecognised task name silently un-assigns a member, so without the check a
typo would idle your entire gang. Instead you get the list of valid tasks and nothing changes.

Running it with no arguments is the safe way to see both the valid names and what everyone is
currently doing.

## gang-equip.js — kit everyone out

```
run gang-equip.js                     one pass, buy everything affordable, exit
run gang-equip.js --loop              keep running, re-buying every 10s
run gang-equip.js --loop --interval 30000
run gang-equip.js --reserve 1e9       always keep at least $1b unspent
run gang-equip.js --dry               show what it would buy, buy nothing
```

Buys all gang equipment — weapons, armor, vehicles, rootkits, and augmentations — for every member,
as money allows.

**Purchases go cheapest-first, and each item is bought for every member before moving to the next
pricier one.** That is the whole design decision. The obvious implementation walks member by member
and fully kits the first one while the rest go naked; a gang's output depends on everyone's stats,
so spreading a tight budget evenly is strictly better.

**Augmentations survive ascension; regular equipment does not.** So after ascending a member, run
it again — or leave `--loop` going and it re-buys automatically as members ascend and new ones are
recruited.

`--reserve` is worth setting if anything else is spending money. Without it this will happily drain
your balance while `aug-grind.js` is waiting to buy something far more valuable.

Use `--dry` first when you are unsure what a pass will cost.

## Metrics

`metric-scraper.js` emits gang metrics — respect, wanted level and penalty, territory, power, gain
rates, member count, and per-member stats and earned respect. See [otel.md](otel.md). Gang metrics
are skipped automatically when you are not in a gang.

## See also

- [scripts-progression.md](scripts-progression.md) — karma grinding via `list-crime-ev.js --byKarma`
- [coordination.md](coordination.md) — `GANG_EQUIP_DISABLED` and `GANG_AUG_DISABLED` flags
