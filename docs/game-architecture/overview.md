# Game Overview & Progression

Bitburner is an incremental hacking game. You write real JavaScript that the game executes to
automate every mechanic. The core gameplay loop is: **earn money and hacking XP → buy upgrades
and augmentations → reset to install them and grow your multipliers → push into harder content.**

## The progression spine

1. **Hacking for money.** Gain root access to servers, then run `hack`/`grow`/`weaken` against
   them to steal money and earn hacking experience. This funds everything early. See
   [hacking.md](hacking.md) and [servers-and-network.md](servers-and-network.md).
2. **Scale RAM.** Money buys home RAM upgrades and purchased servers, which run more script
   threads, which steal more money. RAM is the central constraint — see
   [scripting-model.md](scripting-model.md).
3. **Factions & augmentations.** Money and reputation buy augmentations: permanent multiplier
   upgrades. See [factions-augmentations.md](factions-augmentations.md).
4. **Install augmentations (soft reset / "prestige").** Installing wipes most progress (money,
   skills, non-home scripts, servers) but keeps the augmentations and home upgrades. Each cycle
   you come back stronger and reach the same point faster.
5. **Destroy the BitNode.** Each BitNode is a self-contained run of the game with different rules
   and multipliers. Completing one (by hacking the `w0r1dD43m0n` server after reaching hacking
   level 3000) grants a **Source-File** — a permanent cross-BitNode bonus — and opens the next
   BitNode.

## Two reset tiers

| Reset | Trigger | You lose | You keep |
| --- | --- | --- | --- |
| **Soft reset** (install augmentations) | Voluntary, via Augmentations menu / `ns.singularity.installAugmentations` | Money, stats/skills, non-home scripts, purchased servers, hacknet, programs, faction rep (→ converted to favor), stocks | Installed augmentations, home RAM/cores, home scripts, WSE/TIX account |
| **BitNode reset** (destroy w0r1dD43m0n) | Beat the BitNode | Almost everything in the BitNode | A new Source-File (or +1 level on one you own) plus all Source-File bonuses |

A script that drives the whole game ("auto-pilot") is the endgame of automation: it hacks,
manages money, joins factions, buys augs, and installs them in a loop. Most of that requires the
**Singularity API** (`ns.singularity.*`), which is gated behind Source-File 4.

## BitNodes & Source-Files (brief)

- The game starts in **BitNode 1**. Each BitNode applies a set of **BitNode multipliers** that
  scale costs and yields (e.g. hacking money, faction rep, crime success). Some BitNodes disable
  whole mechanics (no stock market, no corporations, etc.).
- **Source-Files** are earned by completing BitNodes and give permanent bonuses that apply in
  every future BitNode (up to level 3). SF-4 unlocks the Singularity API; SF-1 boosts all
  multipliers; others unlock gangs, corporations, bladeburner, etc.
- Scripts can read the active multipliers with `ns.getBitNodeMultipliers()` (requires SF-5 or
  being in BN-5) and reset/Source-File state with `ns.getResetInfo()`.

This system is a ⬜ stub — see the coverage tracker in [README.md](README.md). Generate a full
`bitnodes.md` when a script needs to reason about per-BitNode multipliers in detail.

## Where automation money comes from (rough order)

1. **Scripted HGW hacking** — the main engine all game long.
2. **Hacknet** — passive, low early income; later **Hacknet Servers** produce "hashes" you spend
   on upgrades. See [hacknet.md](hacknet.md).
3. **Stock market** — strong mid/late income once you have 4S data. See
   [stock-market.md](stock-market.md).
4. **Advanced systems** — gangs, corporations, bladeburner: very high income but each is its own
   large subsystem (⬜ stubs).

## Source of truth

- `c:\git\bitburner\src\BitNode\` — BitNode definitions and multipliers.
- `c:\git\bitburner\src\Prestige.ts` — exactly what each reset clears.
- `c:\git\bitburner\src\SourceFile\` and `src\Exploits\` — Source-File effects.
- In-game docs: `c:\git\bitburner\src\Documentation\doc\en\advanced\bitnodes.md` and
  `sourcefiles.md`.
