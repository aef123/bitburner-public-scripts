# Bitburner Game Architecture Docs

These documents explain how Bitburner's game systems work **and** which NetScript (`ns`)
API functions control them, so that scripts can be written against accurate mechanics
instead of guesses. They are written for an automation author (human or AI), not players.

Read [`../../agents.md`](../../agents.md) first — it covers the dev workflow, where the
authoritative API lives, and the conventions for this repo.

## How each doc is structured

Every topic doc follows the same shape:

1. **How the mechanic works** — formulas, costs, progression, the numbers that matter.
2. **The NS API that controls it** — key functions, their RAM cost, and gotchas.
3. **Patterns** — the canonical way to script the system.
4. **Source of truth** — exact files in `c:\git\bitburner` to read when a detail is missing.

## Source-of-truth ranking

When a doc and reality disagree, trust sources in this order:

1. **`NetScriptDefinitions.d.ts`** (repo root, auto-synced from the running game) — the real,
   current API surface and signatures for *this* game build.
2. **`c:\git\bitburner` source** — the implementation: formulas, constants, mechanics. Note
   this tree can drift from the synced game (it is a development checkout), so verify API
   *shape* against the `.d.ts` above.
3. **These docs** — a curated summary. Helpful, but the two sources above win.

## Coverage tracker

Core systems (most-scripted) are documented now. Advanced systems are stubs — see the
"on-demand documentation" rule in [`agents.md`](../../agents.md): before writing a script for
a ⬜ system, offer to generate its doc first, then flip its row to ✅ here.

| System | Status | Doc |
| --- | --- | --- |
| Game overview & progression | ✅ | [overview.md](overview.md) |
| Scripting model (RAM, threads, async, ports, args) | ✅ | [scripting-model.md](scripting-model.md) |
| Hacking (hack/grow/weaken, security, money, HGW loop) | ✅ | [hacking.md](hacking.md) |
| Servers & network (topology, rooting, purchased servers) | ✅ | [servers-and-network.md](servers-and-network.md) |
| Factions & augmentations (reputation, install/reset) | ✅ | [factions-augmentations.md](factions-augmentations.md) |
| Hacknet (nodes & servers, hashes) | ✅ | [hacknet.md](hacknet.md) |
| Stock market (TIX/4S, positions, forecast) | ✅ | [stock-market.md](stock-market.md) |
| Singularity (automate factions/augs/work/crime via `ns.singularity`) | ⬜ | _not yet_ |
| Coding contracts | ✅ | [coding-contracts.md](coding-contracts.md) |
| Crimes (`ns.singularity` crime info & EV) | ✅ | [crimes.md](crimes.md) |
| Work (company/faction/class via `ns.singularity`) | ⬜ | _not yet_ |
| Programs & the darkweb/TOR | ⬜ | _not yet_ |
| Darknet (`ns.dnet.*`, fork-specific) | ✅ | [darknet.md](darknet.md) |
| Sleeves | ⬜ | _not yet_ |
| Grafting | ⬜ | _not yet_ |
| Gangs | ⬜ | _not yet_ |
| Corporations | ⬜ | _not yet_ |
| Bladeburner | ⬜ | _not yet_ |
| Stanek's Gift | ⬜ | _not yet_ |
| IPvGO (the "Go" minigame) | ⬜ | _not yet_ |
| Infiltration | ⬜ | _not yet_ |
| BitNodes & Source-Files (multipliers, unlocks) | ⬜ | _not yet_ |
| Intelligence stat | ⬜ | _not yet_ |
| Formulas API (`ns.formulas.*`) | ⬜ | _not yet_ |

When you complete a stub, change its ⬜ to ✅ and replace `_not yet_` with the doc link.
