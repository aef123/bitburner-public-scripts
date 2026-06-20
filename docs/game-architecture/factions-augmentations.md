# Factions & Augmentations: Reputation, Buying, Install/Reset

Augmentations are permanent multiplier upgrades and the backbone of long-term progression. You
get them from factions, paid for with money **and** reputation, and they only take effect after a
soft reset (install).

## The loop

1. **Get invited to a faction** and join it. Each faction has its own join requirements (hacking
   level, money, location, karma, augment count, backdooring a specific server, etc.).
2. **Earn reputation** with the faction — by working for it (hacking/field/security contracts),
   donating money (once you have enough favor), or sharing compute (`ns.share`).
3. **Buy augmentations** you can afford and have the reputation for. Each aug has a money price
   and a reputation requirement.
4. **Install** the purchased augmentations → soft reset → multipliers now apply.

## Reputation, favor, and donation

- **Reputation** is per-faction and per-run; it unlocks and is spent (as a requirement, not
  consumed) on augmentations.
- On install, reputation converts to **favor**, which persists. Past a favor threshold
  (`ns.getFavorToDonate()`), you can **donate money for reputation** — the fast lategame way to
  hit aug rep requirements without grinding work.
- `ns.share()` (2.4 GB) boosts faction reputation gain while running, at the cost of RAM and
  threads; `ns.getSharePower()` reports the current bonus.

## Buying augmentations

- Each augmentation can be bought **once** (exception: **NeuroFlux Governor**, buyable infinitely
  at ever-rising cost/rep — a reliable money/rep sink).
- Buying multiple augs **before** installing makes each successive purchase ~**1.9× more
  expensive** (the multiplier resets after install). Reputation requirements don't inflate, only
  money cost.
- You don't benefit from any purchased aug until you install.

## Installing = soft reset (prestige)

Installing applies all purchased augs at once and resets the run. From `src/Prestige.ts` /
in-game docs:

**Lost:** money, stats/skills, scripts on all servers **except home**, purchased servers, hacknet
nodes, programs, faction/company reputation (→ converted to favor), faction memberships, jobs,
stocks, TOR router.

**Kept:** every installed augmentation, home scripts, home RAM/core upgrades, WSE account + TIX
API access.

Because home scripts survive, an auto-pilot script lives on `home` and re-bootstraps everything
after each install.

## Scripting it (Singularity)

Most faction/aug automation requires the **Singularity API** (`ns.singularity.*`), gated behind
**Source-File 4**. Without SF-4 these functions cost 16× RAM (then 4× at SF-4 level 2). Key calls:

| Function | Purpose |
| --- | --- |
| `ns.singularity.checkFactionInvitations()` / `joinFaction(f)` | Discover and accept invites |
| `ns.singularity.getFactionInviteRequirements(f)` | What a faction needs (this build) |
| `ns.singularity.workForFaction(f, type, focus)` | Grind reputation |
| `ns.singularity.getFactionRep(f)` / `getFactionFavor(f)` | Read rep/favor |
| `ns.singularity.donateToFaction(f, amount)` | Buy rep with money |
| `ns.singularity.getAugmentationsFromFaction(f)` | List a faction's augs |
| `ns.singularity.getAugmentationPrice/RepReq(aug)` | Cost & rep gate |
| `ns.singularity.getAugmentationPrereq(aug)` | Required prerequisite augs |
| `ns.singularity.purchaseAugmentation(f, aug)` | Buy |
| `ns.singularity.getOwnedAugmentations(includePurchased?)` | What you have / queued |
| `ns.singularity.installAugmentations(cbScript?)` | Install + reset (optionally auto-run a script after) |

A standard buy strategy: list affordable augs across joined factions, **sort by price
descending** and buy most-expensive-first (because each purchase inflates the next), always grab
prerequisites first, and top up with NeuroFlux Governor before installing.

> The Singularity system as a whole (work types, crime, company jobs, program creation) is a ⬜
> stub in [README.md](README.md). Generate a dedicated `singularity.md` when building a full
> auto-pilot.

## Non-Singularity reads

Even without SF-4, scripts can read some state: `ns.getPlayer().factions`,
`ns.getResetInfo()` (augs installed this reset, last reset time, current BitNode), and money via
`ns.getServerMoneyAvailable("home")` / `ns.getPlayer().money`.

## Source of truth

- `src/Augmentation/` — augmentation definitions, prices, the ~1.9× price multiplier.
- `src/Faction/` — faction definitions and join requirements.
- `src/Prestige.ts` — exactly what install clears vs. keeps.
- `src/NetscriptFunctions/Singularity.ts` — Singularity implementations & SF-4 gating.
- In-game docs: `src/Documentation/doc/en/basic/factions.md`, `augmentations.md`, `reputation.md`,
  and `advanced/faction_list.md` (faction requirements; contains spoilers).
